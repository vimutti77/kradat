/** Reads JPEG 2000 files: what the numbers of the image mean (annex I). */

import { PdfError } from "kradat";

import { ByteReader, isCodestream, readCodestream } from "./codestream";
import { damaged } from "./errors";
import { Budget } from "./packets";
import { createPlane, decodeTile, type Plane } from "./tile";

export type Space = "gray" | "rgb" | "ycc" | "cmyk";

/** How many numbers a color has */
export const COLOR_COUNTS: Record<Space, number> = { gray: 1, rgb: 3, ycc: 3, cmyk: 4 };

/** Colors that a file can name by a number (table I.10, and those of ISO 15444-2) */
const SPACES: Record<number, Space | undefined> = {
  1: "ycc",
  3: "ycc",
  4: "ycc",
  12: "cmyk",
  16: "rgb",
  17: "gray",
  18: "ycc",
};

/** What a file says about its image */
interface Header {
  space?: Space;
  /** The colors that the numbers of the first component stand for */
  palette?: { bits: number[]; entries: number[][] };
  /** Which component each channel has, and which column of the palette, if it is not the number */
  mapping?: Array<{ component: number; column: number | undefined }>;
  /** What the channels are */
  definitions: Array<{ channel: number; kind: number; color: number }>;
}

/** An image as it is in the file */
export interface Picture {
  width: number;
  height: number;
  /** Where it begins on the grid that all components share */
  left: number;
  top: number;
  planes: Plane[];
  /** Whether the first three components were red, green and blue before they were coded */
  isMixed: boolean;
  header: Header;
}

/** Its colors, and what can be seen of it */
export interface Channels {
  /** In their order. There can be more than the space has */
  colors: Plane[];
  opacity: Plane | undefined;
  /** Whether the colors are already mixed with black by their opacity */
  isMultiplied: boolean;
  space: Space;
}

const SIGNATURE = [0, 0, 0, 12, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a];

export const isJpeg2000 = (file: Uint8Array): boolean =>
  isCodestream(file) || SIGNATURE.every((byte, i) => file[i] === byte);

export function readPicture(file: Uint8Array): Picture {
  const header: Header = { definitions: [] };
  const { size, tiles } = readCodestream(findCodestream(file, header));
  const planes = size.components.map(component => createPlane(component, size));
  const budget = new Budget();
  const failures: PdfError[] = [];

  for (const tile of tiles) {
    try {
      decodeTile(tile, size, planes, budget);
    } catch (error) {
      if (!(error instanceof PdfError)) {
        throw error;
      }

      failures.push(error);
    }
  }

  // If only some of them are damaged, the others are still good
  if (failures.length === tiles.length) {
    throw failures[0];
  }

  const { left, top, right, bottom } = size;

  return {
    width: right - left,
    height: bottom - top,
    left,
    top,
    planes,
    isMixed: tiles[0].tile.isMixed,
    header,
  };
}

/** The part of a file with the coded image. What the others say goes into the header. */
function findCodestream(file: Uint8Array, header: Header): Uint8Array {
  if (isCodestream(file)) {
    return file;
  }

  let codestream: Uint8Array | undefined;

  try {
    codestream = readBoxes(new ByteReader(file), header);
  } catch (error) {
    if (!(error instanceof PdfError)) {
      throw error;
    }
  }

  // If a box has a wrong length, those behind it are not found
  const start = codestream ? 0 : file.findIndex((_, i) => isCodestream(file.subarray(i, i + 4)));

  if (start < 0) {
    throw damaged("it has no pixels");
  }

  return codestream ?? file.subarray(start);
}

/** @returns The coded image */
function readBoxes(reader: ByteReader, header: Header): Uint8Array | undefined {
  let codestream: Uint8Array | undefined;

  while (reader.left >= 8) {
    let length = reader.long() - 8;
    const kind = String.fromCharCode(reader.byte(), reader.byte(), reader.byte(), reader.byte());

    if (length === -7) {
      // The length has 64 bits
      length = reader.long() * 2 ** 32 + reader.long() - 16;
    } else if (length === -8) {
      length = reader.left;
    }

    const box = reader.part(length);

    switch (kind) {
      case "jp2h":
        readBoxes(box, header);
        break;
      case "colr":
        readSpace(box, header);
        break;
      case "pclr":
        header.palette = readPalette(box);
        break;
      case "cmap":
        header.mapping = [];

        while (box.left >= 4) {
          const component = box.short();
          const isPalette = box.byte() === 1;
          const column = box.byte();

          header.mapping.push({ component, column: isPalette ? column : undefined });
        }

        break;
      case "cdef":
        box.short();

        while (box.left >= 6) {
          header.definitions.push({ channel: box.short(), kind: box.short(), color: box.short() });
        }

        break;
      case "jp2c":
        codestream ??= box.rest();
        break;
      default:
        break;
    }
  }

  return codestream;
}

function readSpace(box: ByteReader, header: Header): void {
  const method = box.byte();

  box.short();

  // Files can say it in more than one way. The first one that is known counts
  if (method === 1) {
    header.space ??= SPACES[box.long()];
  }
}

function readPalette(box: ByteReader): Header["palette"] {
  const count = box.short();
  const bits = Array.from({ length: box.byte() }, () => (box.byte() & 0x7f) + 1);
  const entries = Array.from({ length: count }, () =>
    bits.map(size => {
      let value = 0;

      for (let i = 0; i < Math.ceil(size / 8); i++) {
        value = value * 256 + box.byte();
      }

      return value;
    }),
  );
  // Some files tell the bits of the numbers here, and not those of the colors
  const isWrong = entries.some(entry => entry.some((value, i) => value >= 2 ** bits[i]));

  return { bits: isWrong ? bits.map(size => Math.ceil(size / 8) * 8) : bits, entries };
}

/** What the numbers of an image are, by what the file says about them. */
export function readChannels(picture: Picture): Channels {
  const { planes, header } = picture;
  const { definitions } = header;
  const all = applyPalette(planes, header);
  const isColor = (channel: number): boolean => {
    const definition = definitions.find(other => other.channel === channel);

    return !definition || definition.kind === 0;
  };
  const colorOf = (channel: number): number =>
    definitions.find(other => other.channel === channel)?.color ?? channel + 1;
  const colors = all
    .map((plane, channel) => ({ plane, channel }))
    .filter(({ channel }) => isColor(channel))
    .sort((a, b) => colorOf(a.channel) - colorOf(b.channel))
    .map(({ plane }) => plane);
  const space = spaceOf(colors, picture);
  const opacity = definitions.find(
    ({ kind, channel }) => (kind === 1 || kind === 2) && all[channel],
  );
  // Many programs write it without saying so, and read it like that
  const last =
    definitions.length === 0 && colors.length === COLOR_COUNTS[space] + 1
      ? colors.at(-1)
      : undefined;

  return {
    colors,
    opacity: opacity ? all[opacity.channel] : last,
    isMultiplied: opacity?.kind === 2,
    space,
  };
}

function spaceOf(colors: readonly Plane[], { header, isMixed }: Picture): Space {
  if (header.space && colors.length >= COLOR_COUNTS[header.space]) {
    return header.space;
  }

  if (colors.length < 3) {
    return "gray";
  }

  // Only colors of this kind have fewer pixels than the brightness
  if (isLarge(colors[0]) && !isLarge(colors[1]) && !isLarge(colors[2])) {
    return "ycc";
  }

  return colors.length === 3 || isMixed ? "rgb" : "cmyk";
}

const isLarge = ({ across, down }: Plane): boolean => across === 1 && down === 1;

function applyPalette(planes: readonly Plane[], { palette, mapping }: Header): readonly Plane[] {
  if (!palette) {
    return planes;
  }

  const channels = mapping ?? palette.bits.map((_, column) => ({ component: 0, column }));

  return channels.flatMap(({ component, column }) => {
    const plane = planes[component];

    if (!plane || column === undefined || palette.bits[column] === undefined) {
      return plane ?? [];
    }

    const values = palette.entries.map(entry => entry[column]);
    const bits = Math.min(palette.bits[column], 16);

    const samples = new (bits > 8 ? Uint16Array : Uint8Array)(plane.samples.length);

    for (let i = 0; i < samples.length; i++) {
      samples[i] = values[Math.min(plane.samples[i], values.length - 1)];
    }

    return { ...plane, bits, samples };
  });
}
