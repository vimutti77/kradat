/** Reads PNG files (https://www.w3.org/TR/png/). */

import { ByteBuffer } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { undoPngPredictor } from "../syntax/filters";
import { deflate, inflate } from "../syntax/flate";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import type { ImageData } from "./image";

const ColorType = {
  Gray: 0,
  Color: 2,
  Palette: 3,
  GrayAlpha: 4,
  ColorAlpha: 6,
};

/** Samples of a pixel by color type */
const SAMPLES: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const BIT_DEPTHS: Record<number, number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};

/** First column and row, and the distance to the next ones, for each pass of an interlaced file */
const PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

interface Header {
  width: number;
  height: number;
  bits: number;
  type: number;
  interlaced: boolean;
}

const damaged = (what: string): PdfError =>
  new PdfError("invalid-file", `The PNG file is damaged: ${what}`);

export function readPng(file: Uint8Array): ImageData {
  const { header, data, palette, transparency, profile } = readChunks(file);
  const { width, height, bits, type, interlaced } = header;
  const hasAlpha = type === ColorType.GrayAlpha || type === ColorType.ColorAlpha;
  const isGray = type === ColorType.Gray || type === ColorType.GrayAlpha;
  const colors = isGray || type === ColorType.Palette ? 1 : 3;
  const dict = new PdfDict({
    ColorSpace: palette
      ? [
          PdfName.of("Indexed"),
          PdfName.of("DeviceRGB"),
          palette.length / 3 - 1,
          new PdfString(palette, true),
        ]
      : PdfName.of(isGray ? "DeviceGray" : "DeviceRGB"),
    BitsPerComponent: bits,
    Filter: PdfName.of("FlateDecode"),
    DecodeParms: new PdfDict({
      Predictor: 15,
      Colors: colors,
      BitsPerComponent: bits,
      Columns: width,
    }),
    // One color that is invisible: the same range of one value for each component
    Mask:
      transparency && !palette
        ? Array.from({ length: colors }, (_, i) => {
            const value = ((transparency[i * 2] ?? 0) << 8) | (transparency[i * 2 + 1] ?? 0);

            return [value, value];
          }).flat()
        : undefined,
  });

  // PDF has the same compression and the same predictors
  if (!interlaced && !hasAlpha && !(palette && transparency)) {
    return { width, height, dict, data, profile };
  }

  const pixels = readPixels(data, header);

  if (hasAlpha) {
    const parts = splitAlpha(pixels, header);

    return {
      width,
      height,
      dict,
      data: compress(parts.colors, width, height, colors * bits),
      mask: parts.mask && { bits: 8, data: parts.mask },
      profile,
    };
  }

  return {
    width,
    height,
    dict,
    data: compress(pixels, width, height, colors * bits),
    mask:
      palette && transparency
        ? { bits: 8, data: paletteAlpha(pixels, header, transparency) }
        : undefined,
    profile,
  };
}

interface Chunks {
  header: Header;
  data: Uint8Array;
  palette?: Uint8Array;
  transparency?: Uint8Array;
  /** An ICC profile */
  profile?: Uint8Array;
}

function readChunks(file: Uint8Array): Chunks {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const data = new ByteBuffer(file.length);
  let header: Header | undefined;
  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  let profile: Uint8Array | undefined;

  for (let at = 8; at + 8 <= file.length;) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
    const chunk = file.subarray(at + 8, at + 8 + size);

    if (type === "IHDR" && size >= 13) {
      header = {
        width: view.getUint32(at + 8),
        height: view.getUint32(at + 12),
        bits: chunk[8],
        type: chunk[9],
        interlaced: chunk[12] === 1,
      };
    } else if (type === "PLTE") {
      palette = chunk;
    } else if (type === "tRNS") {
      transparency = chunk;
    } else if (type === "iCCP") {
      // Behind its name and the number of the compression, which is always the same
      profile = inflate(chunk.subarray(chunk.indexOf(0) + 2), 1 << 24);
    } else if (type === "IDAT") {
      data.append(chunk);
    } else if (type === "IEND") {
      break;
    }

    at += 12 + size;
  }

  if (!header || header.width === 0 || header.height === 0) {
    throw damaged("it does not tell its size");
  }

  if (!BIT_DEPTHS[header.type]?.includes(header.bits)) {
    throw damaged(`there is no color type ${header.type} with ${header.bits} bits`);
  }

  if (data.length === 0) {
    throw damaged("it has no pixels");
  }

  if (header.type !== ColorType.Palette) {
    // It can be there as a hint for old screens
    palette = undefined;
  } else if (!palette || palette.length < 3) {
    throw damaged("it has no palette");
  }

  return { header, data: data.finish(), palette, transparency, profile };
}

const rowSize = (width: number, bitsPerPixel: number): number =>
  Math.ceil((width * bitsPerPixel) / 8);

/** All pixels, row by row, without predictors and interlacing */
function readPixels(
  data: Uint8Array,
  { width, height, bits, type, interlaced }: Header,
): Uint8Array {
  const bitsPerPixel = SAMPLES[type] * bits;
  const pixelSize = Math.max(1, bitsPerPixel >> 3);
  const size = rowSize(width, bitsPerPixel);
  const pixels = new Uint8Array(size * height);
  const passes = interlaced ? PASSES : [[0, 0, 1, 1]];
  // One more byte for each row says which predictor it has
  const raw = inflate(data, (size + 8) * (height + 8) * 2);
  let at = 0;

  for (const [firstX, firstY, stepX, stepY] of passes) {
    const columns = Math.ceil((width - firstX) / stepX);
    const rows = Math.ceil((height - firstY) / stepY);

    if (columns <= 0 || rows <= 0) {
      continue;
    }

    const passSize = rowSize(columns, bitsPerPixel);
    const pass = undoPngPredictor(
      raw.subarray(at, at + (passSize + 1) * rows),
      passSize,
      pixelSize,
    );

    at += (passSize + 1) * rows;

    if (!interlaced) {
      pixels.set(pass.subarray(0, pixels.length));
      break;
    }

    for (let row = 0; row < rows; row++) {
      const target = (firstY + row * stepY) * size;

      for (let column = 0; column < columns; column++) {
        const x = firstX + column * stepX;

        if (bitsPerPixel >= 8) {
          const from = row * passSize + column * pixelSize;

          for (let i = 0; i < pixelSize; i++) {
            pixels[target + x * pixelSize + i] = pass[from + i];
          }
        } else {
          const value = sample(pass, row * passSize, column, bits);

          pixels[target + ((x * bits) >> 3)] |= value << (8 - bits - ((x * bits) & 7));
        }
      }
    }
  }

  return pixels;
}

/** A sample of less than 8 bits */
const sample = (data: Uint8Array, row: number, column: number, bits: number): number =>
  (data[row + ((column * bits) >> 3)] >> (8 - bits - ((column * bits) & 7))) & ((1 << bits) - 1);

function splitAlpha(
  pixels: Uint8Array,
  { width, height, bits, type }: Header,
): { colors: Uint8Array; mask: Uint8Array | undefined } {
  const sampleSize = bits >> 3;
  const colorSize = (SAMPLES[type] - 1) * sampleSize;
  const count = width * height;
  const colors = new Uint8Array(count * colorSize);
  const mask = new Uint8Array(count);
  let isOpaque = true;

  for (let i = 0, at = 0, to = 0; i < count; i++) {
    for (let j = 0; j < colorSize; j++) {
      colors[to++] = pixels[at++];
    }

    // The first byte of 16 bits is enough for the opacity
    mask[i] = pixels[at];
    isOpaque &&= mask[i] === 255;
    at += sampleSize;
  }

  return { colors, mask: isOpaque ? undefined : mask };
}

function paletteAlpha(
  pixels: Uint8Array,
  { width, height, bits }: Header,
  alpha: Uint8Array,
): Uint8Array {
  const mask = new Uint8Array(width * height);
  const size = rowSize(width, bits);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      mask[y * width + x] = alpha[sample(pixels, y * size, x, bits)] ?? 255;
    }
  }

  return mask;
}

/** Rows that are compressed in both ways to find out which one is better: so many, in so many places */
const SAMPLE_ROWS = 16;
const SAMPLE_PLACES = 8;

/**
 * Compress pixels, with predictors or without them.
 *
 * With them, photos get about half as large. But screenshots get up to half as large again: the
 * same letter is no longer the same bytes everywhere, so it is not found again.
 */
function compress(
  pixels: Uint8Array,
  width: number,
  height: number,
  bitsPerPixel: number,
): Uint8Array {
  const size = rowSize(width, bitsPerPixel);
  const pixelSize = bitsPerPixel >> 3;
  const every = height / SAMPLE_PLACES;
  // Small images are tried as a whole
  const places =
    every <= SAMPLE_ROWS
      ? [[0, height]]
      : Array.from({ length: SAMPLE_PLACES }, (_, i) => {
          const start = Math.floor(i * every);

          return [start, start + SAMPLE_ROWS];
        });
  const compressRows = (rows: number[][], predict: boolean): Uint8Array => {
    const out = new ByteBuffer(rows.reduce((sum, [from, to]) => sum + (to - from) * (size + 1), 0));

    for (const [from, to] of rows) {
      (predict ? predictRows : copyRows)(out, pixels, size, pixelSize, from, to);
    }

    return deflate(out.finish());
  };
  const plain = compressRows(places, false);
  // Less than a byte for a pixel are colors of a palette or a few grays, where differences say nothing
  const predicted = pixelSize > 0 ? compressRows(places, true) : plain;
  const isBetter = predicted.length < plain.length;

  if (places.length === 1) {
    return isBetter ? predicted : plain;
  }

  return compressRows([[0, height]], isBetter);
}

/** Append rows as they are, each behind the number that says so. */
function copyRows(
  out: ByteBuffer,
  pixels: Uint8Array,
  size: number,
  _pixelSize: number,
  from: number,
  to: number,
): void {
  for (let y = from; y < to; y++) {
    out.push(0);
    out.append(pixels.subarray(y * size, (y + 1) * size));
  }
}

/**
 * Append rows with the predictor for each that leaves the smallest numbers. The first one does not
 * look at the row above it. In a sample, only the way with predictors would know that row.
 */
function predictRows(
  out: ByteBuffer,
  pixels: Uint8Array,
  size: number,
  pixelSize: number,
  from: number,
  to: number,
): void {
  const tries = [0, 1, 2].map(() => new Uint8Array(size));

  for (let y = from; y < to; y++) {
    const row = y * size;
    const sums = [0, 0, 0];

    for (let i = 0; i < size; i++) {
      const value = pixels[row + i];
      const left = i >= pixelSize ? pixels[row + i - pixelSize] : 0;
      const above = y > from ? pixels[row + i - size] : 0;

      tries[0][i] = value;
      tries[1][i] = value - left;
      tries[2][i] = value - above;

      // Numbers near 0 and near 256 are both small, because they wrap around
      for (let type = 0; type < 3; type++) {
        const difference = tries[type][i];

        sums[type] += difference < 128 ? difference : 256 - difference;
      }
    }

    const best = sums.indexOf(Math.min(...sums));

    out.push(best);
    out.append(tries[best]);
  }
}
