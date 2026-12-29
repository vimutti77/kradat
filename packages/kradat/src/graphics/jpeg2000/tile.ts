/** Makes the numbers of a tile from its packets (annexes B, E and G). */

import { PdfError } from "../../syntax/errors";
import { type BandKind, decodeBlock } from "./code-block";
import type { Component, ComponentStyle, ImageSize, TileData } from "./codestream";
import { countTiles } from "./codestream";
import { damaged } from "./errors";
import { type Budget, type Precinct, readPackets } from "./packets";
import { type Area, joinWavelet, type Numbers } from "./wavelet";

/** What says how a tile is different from one of half its size, in one direction or both */
export interface Band extends Area {
  kind: BandKind;
  /** How many bits the numbers of its blocks have at most */
  planes: number;
  /** What its numbers are multiplied with */
  step: number;
}

/** A tile in one of its sizes */
export interface Level extends Area {
  bands: Band[];
  precincts: Precincts;
}

/** Which parts of a level have packets of their own: its precincts (B.6) */
export interface Precincts {
  columns: Division;
  rows: Division;
  /** The size in a band, as the exponent of 2 */
  bandWidth: number;
  bandHeight: number;
  /** Those that had a packet, by their number */
  found: Map<number, Precinct>;
}

/** How one direction of a level is divided into precincts */
export interface Division {
  /** The number of the first one from the beginning of the image */
  first: number;
  count: number;
  /** From one to the next, on the grid of the image */
  step: number;
  /** Which one has its packets at a place on that grid */
  numberAt: (place: number) => number | undefined;
}

export interface TileComponent extends Area {
  style: ComponentStyle;
  /** From the smallest one */
  levels: Level[];
}

/** All numbers of one component, row by row from the top. They begin with 0 */
export interface Plane {
  width: number;
  height: number;
  /** Of each number: at most 16 */
  bits: number;
  /** One number is for so many pixels */
  across: number;
  down: number;
  samples: Uint8Array | Uint16Array;
}

const MAX_BITS = 16;

export function createPlane({ bits, across, down }: Component, size: ImageSize): Plane {
  const width = Math.ceil(size.right / across) - Math.ceil(size.left / across);
  const height = Math.ceil(size.bottom / down) - Math.ceil(size.top / down);
  const List = bits > 8 ? Uint16Array : Uint8Array;

  return {
    width,
    height,
    bits: Math.min(bits, MAX_BITS),
    across,
    down,
    samples: new List(width * height),
  };
}

/**
 * Decode a tile, and put its numbers into those of the image.
 *
 * @returns What is wrong with it, if a part of it is not there
 */
export function decodeTile(
  tile: TileData,
  size: ImageSize,
  planes: readonly Plane[],
  budget: Budget,
): PdfError | undefined {
  let problem: PdfError | undefined;
  const area = tileArea(tile.index, size);
  const components = size.components.map((component, i) =>
    createComponent(tile, i, component, area),
  );

  const hasData = (): boolean =>
    components.some(({ levels }) => levels.some(({ precincts }) => precincts.found.size > 0));

  try {
    if (!readPackets(tile, area, components, budget)) {
      problem = damaged("it ends too early");
    }
  } catch (error) {
    // All that was read before is still good
    if (!(error instanceof PdfError) || !hasData()) {
      throw error;
    }

    problem = error;
  }

  if (!hasData()) {
    throw damaged("a tile of it has no data");
  }

  const finish = (numbers: Numbers, i: number): void =>
    store(numbers, components[i], size.components[i], size, planes[i]);
  const mixed = tile.tile.isMixed && components.length >= 3 ? 3 : 0;

  if (mixed > 0) {
    const colors = components.slice(0, mixed).map((part, i) => joinLevels(part, tile.shift(i)));

    unmix(colors);
    colors.forEach(finish);
  }

  // One after the other, because the numbers of large images take much memory
  for (let i = mixed; i < components.length; i++) {
    finish(joinLevels(components[i], tile.shift(i)), i);
  }

  return problem;
}

function tileArea(index: number, size: ImageSize): Area {
  const { across } = countTiles(size);
  const left = size.tilesLeft + (index % across) * size.tileWidth;
  const top = size.tilesTop + Math.floor(index / across) * size.tileHeight;

  return {
    left: Math.max(left, size.left),
    top: Math.max(top, size.top),
    right: Math.min(left + size.tileWidth, size.right),
    bottom: Math.min(top + size.tileHeight, size.bottom),
  };
}

function scaleArea(area: Area, across: number, down: number): Area {
  return {
    left: Math.ceil(area.left / across),
    top: Math.ceil(area.top / down),
    right: Math.ceil(area.right / across),
    bottom: Math.ceil(area.bottom / down),
  };
}

function createComponent(
  tile: TileData,
  index: number,
  { bits, across, down }: Component,
  tileArea: Area,
): TileComponent {
  const style = tile.style(index);
  const quantization = tile.quantization(index);
  const area = scaleArea(tileArea, across, down);
  const { levels: count, isReversible, precincts } = style;

  /** @param halvings How many times the image was made half as large for it */
  const createBand = (kind: BandKind, halvings: number, number: number): Band => {
    const [right, bottom] = [kind === "HL" || kind === "HH", kind === "LH" || kind === "HH"];
    const scale = 2 ** halvings;
    const place = (at: number, isOther: boolean): number =>
      Math.ceil((at - (isOther ? scale / 2 : 0)) / scale);
    const { kind: steps, guardBits } = quantization;
    const isDerived = steps === "derived";
    const { mantissa, ...found } =
      quantization.steps[isDerived ? 0 : number] ?? quantization.steps.at(-1)!;
    const exponent = found.exponent - (isDerived ? count - halvings : 0);

    return {
      kind,
      left: place(area.left, right),
      top: place(area.top, bottom),
      right: place(area.right, right),
      bottom: place(area.bottom, bottom),
      planes: guardBits + exponent - 1,
      // Each direction of what is different can have one bit more (table E.1)
      step: isReversible
        ? 1
        : 2 ** (bits + Number(right) + Number(bottom) - exponent) * (1 + mantissa / 2048),
    };
  };

  const levels = Array.from({ length: count + 1 }, (_, level): Level => {
    const scale = 2 ** (count - level);
    const levelArea = scaleArea(area, scale, scale);
    const { width, height } = precincts[level] ?? precincts.at(-1)!;

    return {
      ...levelArea,
      bands:
        level === 0
          ? [createBand("LL", count, 0)]
          : (["HL", "LH", "HH"] as const).map((kind, i) =>
              createBand(kind, count - level + 1, level * 3 - 2 + i),
            ),
      precincts: {
        columns: divide(levelArea.left, levelArea.right, width, across * scale, tileArea.left),
        rows: divide(levelArea.top, levelArea.bottom, height, down * scale, tileArea.top),
        bandWidth: level === 0 ? width : width - 1,
        bandHeight: level === 0 ? height : height - 1,
        found: new Map(),
      },
    };
  });

  return { ...area, style, levels };
}

/**
 * Divide one direction of a level into precincts.
 *
 * @param exponent Of their size
 * @param scale How much larger the grid of the image is
 * @param tileStart Where the tile begins on that grid
 */
function divide(
  start: number,
  end: number,
  exponent: number,
  scale: number,
  tileStart: number,
): Division {
  const size = 2 ** exponent;
  const first = Math.floor(start / size);
  const count = end > start ? Math.ceil(end / size) - first : 0;
  const step = size * scale;

  return {
    first,
    count,
    step,
    numberAt: at => {
      // The first one can begin before the tile
      const isStart = at % step === 0 || (at === tileStart && start % size !== 0);
      const number = Math.floor(Math.ceil(at / scale) / size) - first;

      return isStart && number >= 0 && number < count ? number : undefined;
    },
  };
}

/** Put the levels of a component together, from the smallest one on. */
function joinLevels({ levels, style }: TileComponent, shift: number): Numbers {
  const { isReversible, blockStyle } = style;
  let smaller: Numbers | undefined;

  for (const [i, level] of levels.entries()) {
    const [width, height] = [level.right - level.left, level.bottom - level.top];
    const size = Math.max(width, 0) * Math.max(height, 0);
    const numbers = isReversible ? new Int32Array(size) : new Float32Array(size);
    const previous = levels[i - 1];

    if (smaller && previous) {
      spread(smaller, previous, numbers, level);
    }

    for (const { fields } of level.precincts.found.values()) {
      for (const { band, blocks } of fields) {
        for (const block of blocks) {
          if (!block || block.passes === 0) {
            continue;
          }

          const planes = block.planes + shift;

          // Numbers have 32 bits: one for the sign, and one for the half
          if (planes > 30) {
            throw damaged("a part of it has too many bits");
          }

          const found = decodeBlock({ ...block, planes }, band.kind, blockStyle);

          if (shift > 0) {
            shiftBack(found, shift);
          }

          const isRight = band.kind === "HL" || band.kind === "HH" ? 1 : 0;
          const isBelow = band.kind === "LH" || band.kind === "HH" ? 1 : 0;
          const every = i === 0 ? 1 : 2;
          const half = band.step / 2;
          let from = 0;

          for (let y = 0; y < block.height; y++) {
            const row = ((block.top + y) * every + isBelow - level.top) * width;
            let to = row + block.left * every + isRight - level.left;

            for (let x = 0; x < block.width; x++) {
              const number = found[from++];

              // Without its lowest bit, which is only there for numbers that are not exact
              numbers[to] = isReversible ? (number / 2) | 0 : number * half;
              to += every;
            }
          }
        }
      }
    }

    if (i > 0 && size > 0) {
      joinWavelet(numbers, level, isReversible);
    }

    smaller = numbers;
  }

  return smaller!;
}

/** Put the numbers of the smaller size to every second place. */
function spread(from: Numbers, { left, top, right, bottom }: Area, to: Numbers, area: Area): void {
  const width = area.right - area.left;
  let at = 0;

  for (let y = top; y < bottom; y++) {
    let place = (y * 2 - area.top) * width + left * 2 - area.left;

    for (let x = left; x < right; x++) {
      to[place] = from[at++];
      place += 2;
    }
  }
}

/** The important part of an image was made larger than all other numbers (annex H). */
function shiftBack(numbers: Int32Array, shift: number): void {
  const limit = 2 ** (shift + 1);

  for (let i = 0; i < numbers.length; i++) {
    if (Math.abs(numbers[i]) >= limit) {
      numbers[i] = numbers[i] < 0 ? -(-numbers[i] >> shift) : numbers[i] >> shift;
    }
  }
}

/** Make red, green and blue of the brightness and how two colors are different from it (annex G). */
function unmix([first, second, third]: Numbers[]): void {
  if (first.length !== second.length || first.length !== third.length) {
    return;
  }

  if (first instanceof Int32Array) {
    for (let i = 0; i < first.length; i++) {
      const [blue, red] = [second[i], third[i]];
      const green = first[i] - ((blue + red) >> 2);

      first[i] = red + green;
      second[i] = green;
      third[i] = blue + green;
    }

    return;
  }

  for (let i = 0; i < first.length; i++) {
    const [light, blue, red] = [first[i], second[i], third[i]];

    first[i] = light + 1.402 * red;
    second[i] = light - 0.344136 * blue - 0.714136 * red;
    third[i] = light + 1.772 * blue;
  }
}

function store(
  numbers: Numbers,
  { left, top, right, bottom }: Area,
  { bits, across, down }: Component,
  size: ImageSize,
  { samples, width }: Plane,
): void {
  const middle = 2 ** (bits - 1);
  const last = 2 ** bits - 1;
  const scale = 2 ** Math.max(bits - MAX_BITS, 0);
  const [startX, startY] = [Math.ceil(size.left / across), Math.ceil(size.top / down)];
  // Most images have 8 bits, for which this list rounds and stops at the ends itself, but faster
  const bytes =
    bits === 8
      ? new Uint8ClampedArray(samples.buffer, samples.byteOffset, samples.length)
      : undefined;
  let from = 0;

  for (let y = top; y < bottom; y++) {
    let to = (y - startY) * width + left - startX;

    if (bytes) {
      for (let x = left; x < right; x++) {
        bytes[to++] = numbers[from++] + middle;
      }

      continue;
    }

    for (let x = left; x < right; x++) {
      const value = Math.min(Math.max(Math.round(numbers[from++] + middle), 0), last);

      samples[to++] = scale === 1 ? value : Math.floor(value / scale);
    }
  }
}
