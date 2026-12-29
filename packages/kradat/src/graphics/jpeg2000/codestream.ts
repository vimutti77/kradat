/** Reads how an image is coded, and finds the data of its tiles (annex A). */

import { PdfError } from "../../syntax/errors";
import { damaged, tooLarge, unsupported } from "./errors";

/** What every number of one color is */
export interface Component {
  bits: number;
  /** One number is for so many pixels, across and down */
  across: number;
  down: number;
}

/** The sizes of an image and its tiles, on a grid that all components share (A.5.1) */
export interface ImageSize {
  left: number;
  top: number;
  right: number;
  bottom: number;
  tileWidth: number;
  tileHeight: number;
  tilesLeft: number;
  tilesTop: number;
  components: Component[];
}

/** How the numbers of a component are coded (tables A.20 and A.21) */
export interface ComponentStyle {
  /** How many times the image was made half as large */
  levels: number;
  /** The sizes of parts, all as the exponent of 2 */
  blockWidth: number;
  blockHeight: number;
  /** See `STYLE` */
  blockStyle: number;
  isReversible: boolean;
  /** For each size of the image, the smallest one first. The last one is for all further ones */
  precincts: Array<{ width: number; height: number }>;
}

/** What is the same for all components of a tile */
export interface TileStyle {
  order: number;
  layers: number;
  /** Whether the first three components are not red, green and blue, but can become them */
  isMixed: boolean;
}

/** How many bits numbers have, and what they are multiplied with (A.6.4) */
export interface Quantization {
  kind: "none" | "derived" | "each";
  guardBits: number;
  steps: Array<{ exponent: number; mantissa: number }>;
}

/** An order of packets, and for which of them it is (A.6.6) */
export interface Progression {
  order: number;
  firstLevel: number;
  /** The ends are not part of it */
  endLevel: number;
  firstComponent: number;
  endComponent: number;
  endLayer: number;
}

/** What headers can say, for all tiles or for one of them */
class Settings {
  tile?: TileStyle;
  style?: ComponentStyle;
  quantization?: Quantization;
  readonly styles = new Map<number, ComponentStyle>();
  readonly quantizations = new Map<number, Quantization>();
  readonly shifts = new Map<number, number>();
  progressions: Progression[] = [];
}

export interface TileData {
  index: number;
  tile: TileStyle;
  progressions: Progression[];
  /** All its packets */
  data: Uint8Array;
  /** The headers of the packets, if they are not in the data */
  headers: Uint8Array | undefined;
  style(component: number): ComponentStyle;
  quantization(component: number): Quantization;
  /** By how many bits the most important part of the image is larger */
  shift(component: number): number;
}

export interface Codestream {
  size: ImageSize;
  tiles: TileData[];
  /** What is wrong, if a part of the file is not there */
  problem: PdfError | undefined;
}

const MARKER = {
  start: 0xff4f,
  tilePart: 0xff90,
  data: 0xff93,
  end: 0xffd9,
  size: 0xff51,
  coding: 0xff52,
  componentCoding: 0xff53,
  region: 0xff5e,
  quantization: 0xff5c,
  componentQuantization: 0xff5d,
  order: 0xff5f,
  packedHeaders: 0xff60,
  tilePackedHeaders: 0xff61,
} as const;

/** Images with more of them have two bytes for the number of each. No printer has so many inks */
const MAX_COMPONENTS = 256;
/** All numbers of an image together, if the caller says nothing else. They take 1 GB of memory */
const MAX_NUMBERS = 2 ** 28;
/** PNG files and some browsers cannot have more */
const MAX_POSSIBLE_NUMBERS = 2_000_000_000;
const MAX_TILES = 65535;

export class ByteReader {
  constructor(
    readonly data: Uint8Array,
    public at = 0,
    readonly end = data.length,
  ) {}

  get left(): number {
    return this.end - this.at;
  }

  byte(): number {
    if (this.at >= this.end) {
      throw damaged("it ends too early");
    }

    return this.data[this.at++];
  }

  short(): number {
    return this.byte() * 256 + this.byte();
  }

  long(): number {
    return this.short() * 65536 + this.short();
  }

  /** The next bytes, or those that are there. */
  part(length: number): ByteReader {
    const start = this.at;

    this.at = Math.min(start + Math.max(length, 0), this.end);

    return new ByteReader(this.data, start, this.at);
  }

  rest(): Uint8Array {
    return this.data.subarray(this.at, this.end);
  }
}

export function joinBytes(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1) {
    return parts[0];
  }

  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;

  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }

  return all;
}

export const isCodestream = (file: Uint8Array): boolean =>
  file[0] === 0xff && file[1] === 0x4f && file[2] === 0xff && file[3] === 0x51;

/** What is known about a tile while its parts are read */
interface OpenTile {
  settings: Settings;
  data: Uint8Array[];
  /** With their places, because they can be in any order */
  headers: Array<{ place: number; data: Uint8Array }>;
}

export function readCodestream(file: Uint8Array, maxPixels?: number): Codestream {
  const reader = new ByteReader(file);
  const main = new Settings();
  const packed: OpenTile["headers"] = [];

  if (reader.short() !== MARKER.start || reader.short() !== MARKER.size) {
    throw damaged("it does not begin with its size");
  }

  const size = readSize(segment(reader), maxPixels);
  const tiles = new Map<number, OpenTile>();
  let problem: PdfError | undefined;
  let next = readHeader(reader, main, packed);
  const headers = packed.length > 0 ? new ByteReader(joinInOrder(packed)) : undefined;

  while (next === MARKER.tilePart) {
    try {
      next = readTilePart(reader, size, tiles, headers);
    } catch (error) {
      // A file that ends here still has the tiles before
      if (!(error instanceof PdfError) || tiles.size === 0) {
        throw error;
      }

      problem = error;
      break;
    }
  }

  if (tiles.size === 0) {
    throw damaged("it has no tiles");
  }

  if (tiles.size < countTiles(size).all) {
    problem ??= damaged("some of its tiles are missing");
  }

  return {
    size,
    problem,
    tiles: Array.from(tiles, ([index, tile]) => closeTile(index, tile, main, size)),
  };
}

/**
 * Read one part of a tile, behind its marker (A.4.2).
 *
 * @param packed The headers of all packets, if the image has them together
 * @returns The marker behind it
 */
function readTilePart(
  reader: ByteReader,
  size: ImageSize,
  tiles: Map<number, OpenTile>,
  packed: ByteReader | undefined,
): number {
  const start = reader.at - 2;
  const part = segment(reader);
  const index = part.short();
  const length = part.long();
  const number = part.byte();
  const tile = tiles.get(index) ?? { settings: new Settings(), data: [], headers: [] };
  const headers: OpenTile["headers"] = [];

  if (index >= countTiles(size).all) {
    throw damaged(`it has no tile ${index}`);
  }

  if (readHeader(reader, tile.settings, headers) !== MARKER.data) {
    throw damaged("a tile has no data");
  }

  if (packed && packed.left > 0) {
    headers.push({ place: 0, data: packed.part(packed.long()).rest() });
  }

  for (const { place, data } of headers) {
    tile.headers.push({ place: number * 256 + place, data });
  }

  // The last one can go on up to the end. A wrong length would lose everything behind it
  const end = length === 0 ? reader.end : Math.max(start + length, reader.at);

  tile.data.push(reader.part(end - reader.at).rest());
  tiles.set(index, tile);

  return reader.left >= 2 ? reader.short() : MARKER.end;
}

const joinInOrder = (parts: OpenTile["headers"]): Uint8Array =>
  joinBytes([...parts].sort((a, b) => a.place - b.place).map(({ data }) => data));

/** What a marker is followed by: a length that counts itself, and so many bytes. */
const segment = (reader: ByteReader): ByteReader => reader.part(reader.short() - 2);

/** The settings of a tile, or those of the whole image. */
function closeTile(index: number, open: OpenTile, main: Settings, size: ImageSize): TileData {
  const { settings } = open;
  const tile = settings.tile ?? main.tile;
  const progressions = settings.progressions.length > 0 ? settings.progressions : main.progressions;

  if (!tile) {
    throw damaged("it does not tell how it is coded");
  }

  const need = <T>(value: T | undefined): T => {
    if (value === undefined) {
      throw damaged("it does not tell how it is coded");
    }

    return value;
  };

  return {
    index,
    tile,
    progressions:
      progressions.length > 0
        ? progressions
        : [
            {
              order: tile.order,
              firstLevel: 0,
              endLevel: 33,
              firstComponent: 0,
              endComponent: size.components.length,
              endLayer: tile.layers,
            },
          ],
    data: joinBytes(open.data),
    headers: open.headers.length > 0 ? joinInOrder(open.headers) : undefined,
    style: i => need(settings.styles.get(i) ?? settings.style ?? main.styles.get(i) ?? main.style),
    quantization: i =>
      need(
        settings.quantizations.get(i) ??
          settings.quantization ??
          main.quantizations.get(i) ??
          main.quantization,
      ),
    shift: i => settings.shifts.get(i) ?? main.shifts.get(i) ?? 0,
  };
}

function readSize(reader: ByteReader, maxPixels: number | undefined): ImageSize {
  reader.short();

  const [right, bottom, left, top] = [reader.long(), reader.long(), reader.long(), reader.long()];
  const [tileWidth, tileHeight] = [reader.long(), reader.long()];
  const [tilesLeft, tilesTop] = [reader.long(), reader.long()];
  const count = reader.short();

  if (count > MAX_COMPONENTS) {
    throw unsupported(`${count} components`);
  }

  const components = Array.from({ length: count }, () => ({
    // The highest bit says that numbers can be below 0. They are used from the smallest one on
    bits: (reader.byte() & 0x7f) + 1,
    across: reader.byte(),
    down: reader.byte(),
  }));
  const size = {
    left,
    top,
    right,
    bottom,
    tileWidth,
    tileHeight,
    tilesLeft,
    tilesTop,
    components,
  };

  if (
    count === 0 ||
    right <= left ||
    bottom <= top ||
    tileWidth === 0 ||
    tileHeight === 0 ||
    tilesLeft > left ||
    tilesTop > top ||
    tilesLeft + tileWidth <= left ||
    tilesTop + tileHeight <= top ||
    components.some(({ bits, across, down }) => across === 0 || down === 0 || bits > 38)
  ) {
    throw damaged("its size is not possible");
  }

  const [width, height] = [right - left, bottom - top];
  const numbers = width * height * count;

  if (numbers > MAX_POSSIBLE_NUMBERS || width * height > (maxPixels ?? MAX_NUMBERS / count)) {
    throw tooLarge(width, height, numbers <= MAX_POSSIBLE_NUMBERS);
  }

  if (countTiles(size).all > MAX_TILES) {
    throw unsupported(`${countTiles(size).all} tiles`);
  }

  return size;
}

export function countTiles(size: ImageSize): { across: number; all: number } {
  const across = Math.ceil((size.right - size.tilesLeft) / size.tileWidth);
  const down = Math.ceil((size.bottom - size.tilesTop) / size.tileHeight);

  return { across, all: across * down };
}

/**
 * Read the header of the image or of a part of a tile.
 *
 * @returns The marker behind it
 */
function readHeader(reader: ByteReader, settings: Settings, headers: OpenTile["headers"]): number {
  while (true) {
    const marker = reader.short();

    if (marker === MARKER.tilePart || marker === MARKER.data || marker === MARKER.end) {
      return marker;
    }

    if (marker < 0xff00) {
      throw damaged("a header has something else than markers");
    }

    const part = segment(reader);

    switch (marker) {
      case MARKER.coding: {
        const flags = part.byte();

        settings.tile = {
          order: part.byte(),
          layers: part.short(),
          isMixed: part.byte() !== 0,
        };
        settings.style = readStyle(part, (flags & 1) !== 0);
        break;
      }
      case MARKER.componentCoding: {
        const component = part.byte();

        settings.styles.set(component, readStyle(part, (part.byte() & 1) !== 0));
        break;
      }
      case MARKER.quantization:
        settings.quantization = readQuantization(part);
        break;
      case MARKER.componentQuantization:
        settings.quantizations.set(part.byte(), readQuantization(part));
        break;
      case MARKER.region: {
        const component = part.byte();

        // There is only one kind, which is 0
        part.byte();
        settings.shifts.set(component, part.byte());
        break;
      }
      case MARKER.order:
        while (part.left >= 7) {
          settings.progressions.push(readProgression(part));
        }

        break;
      case MARKER.packedHeaders:
      case MARKER.tilePackedHeaders:
        headers.push({ place: part.byte(), data: part.rest() });
        break;
      default:
        // Comments, and lengths that are only there to find something faster
        break;
    }
  }
}

function readProgression(part: ByteReader): Progression {
  const firstLevel = part.byte();
  const firstComponent = part.byte();
  const endLayer = part.short();
  const endLevel = part.byte();
  // 0 is 256, for which there is no place in a byte
  const endComponent = part.byte() || MAX_COMPONENTS;

  return { order: part.byte(), firstLevel, endLevel, firstComponent, endComponent, endLayer };
}

function readStyle(part: ByteReader, hasPrecincts: boolean): ComponentStyle {
  const style: ComponentStyle = {
    levels: part.byte(),
    blockWidth: (part.byte() & 15) + 2,
    blockHeight: (part.byte() & 15) + 2,
    blockStyle: part.byte(),
    isReversible: part.byte() === 1,
    precincts: [],
  };

  if (style.levels > 32 || style.blockWidth + style.blockHeight > 12) {
    throw damaged("its parts have a size that is not possible");
  }

  // The other kind of coding is in part 15 of the standard
  if (style.blockStyle & 0x40) {
    throw unsupported("the coding for a high throughput");
  }

  if (hasPrecincts) {
    for (let level = 0; level <= style.levels && part.left > 0; level++) {
      const sizes = part.byte();

      style.precincts.push({ width: sizes & 15, height: sizes >> 4 });
    }
  }

  if (style.precincts.length === 0) {
    style.precincts.push({ width: 15, height: 15 });
  }

  // All but the smallest size have parts of half the size
  if (style.precincts.some(({ width, height }, i) => i > 0 && (width === 0 || height === 0))) {
    throw damaged("its parts have a size that is not possible");
  }

  return style;
}

function readQuantization(part: ByteReader): Quantization {
  const flags = part.byte();
  const kind = (["none", "derived", "each"] as const)[flags & 31];
  const steps: Quantization["steps"] = [];

  if (!kind) {
    throw damaged("it does not tell how exact its numbers are");
  }

  while (part.left >= (kind === "none" ? 1 : 2)) {
    if (kind === "none") {
      steps.push({ exponent: part.byte() >> 3, mantissa: 0 });
    } else {
      const step = part.short();

      steps.push({ exponent: step >> 11, mantissa: step & 0x7ff });
    }
  }

  if (steps.length === 0) {
    throw damaged("it does not tell how exact its numbers are");
  }

  return { kind, guardBits: flags >> 5, steps };
}
