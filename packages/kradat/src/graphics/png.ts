/** Reads PNG files (https://www.w3.org/TR/png/). */

import { ByteBuffer } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { undoPngPredictor } from "../syntax/filters";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import { inflate } from "../syntax/zlib";
import { compressPixels, predictorParameters, rowSize } from "./compress-pixels";
import { dpiOf, type ImageData } from "./image";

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
  const { header, data, palette, transparency, profile, dpi, isCut } = readChunks(file);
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
    DecodeParms: predictorParameters(width, colors, bits),
    // One color that is invisible: the same range of one value for each component
    Mask:
      transparency && !palette
        ? Array.from({ length: colors }, (_, i) => {
            const value = ((transparency[i * 2] ?? 0) << 8) | (transparency[i * 2 + 1] ?? 0);

            return [value, value];
          }).flat()
        : undefined,
  });

  // PDF has the same compression and the same predictors. But there, the data of a file that was cut off would be damaged
  if (!isCut && !interlaced && !hasAlpha && !(palette && transparency)) {
    return { width, height, dict, data, profile, dpi };
  }

  const { pixels, isWhole } = readPixels(data, header);
  const missing = isWhole ? undefined : isCut ? "cut" : "damaged";

  if (hasAlpha) {
    const parts = splitAlpha(pixels, header);

    return {
      width,
      height,
      dict,
      data: compressPixels(parts.colors, width, height, colors * bits),
      mask: parts.mask && { bits: 8, data: parts.mask },
      profile,
      dpi,
      missing,
    };
  }

  return {
    width,
    height,
    dict,
    data: compressPixels(pixels, width, height, colors * bits),
    mask:
      palette && transparency
        ? { bits: 8, data: paletteAlpha(pixels, header, transparency) }
        : undefined,
    profile,
    dpi,
    missing,
  };
}

interface Chunks {
  header: Header;
  data: Uint8Array;
  palette?: Uint8Array;
  transparency?: Uint8Array;
  /** An ICC profile */
  profile?: Uint8Array;
  /** Pixels per inch */
  dpi?: number;
  /** Whether the file ends before its last chunk */
  isCut: boolean;
}

function readChunks(file: Uint8Array): Chunks {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const data = new ByteBuffer(file.length);
  let header: Header | undefined;
  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  let profile: Uint8Array | undefined;
  let dpi: number | undefined;
  let isCut = true;

  for (let at = 8; at + 8 <= file.length;) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...file.subarray(at + 4, at + 8));
    const chunk = file.subarray(at + 8, at + 8 + size);

    if (type === "IHDR" && chunk.length >= 13) {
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
    } else if (type === "pHYs" && chunk.length >= 9 && chunk[8] === 1) {
      // For a meter. With another unit, it only tells the proportions of a pixel (11.3.4.3)
      dpi = dpiOf(view.getUint32(at + 8), view.getUint32(at + 12), 0.0254);
    } else if (type === "IDAT") {
      data.append(chunk);
    } else if (type === "IEND") {
      isCut = false;
      break;
    }

    at += 12 + size;
  }

  if (!header || header.width === 0 || header.height === 0) {
    throw damaged("its size is missing");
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

  return { header, data: data.finish(), palette, transparency, profile, dpi, isCut };
}

/** Deflate cannot make data smaller than by this factor */
const MAX_COMPRESSION = 1032;

/** All pixels, row by row, without predictors and interlacing. Those that the file does not have are 0. */
function readPixels(
  data: Uint8Array,
  { width, height, bits, type, interlaced }: Header,
): { pixels: Uint8Array; isWhole: boolean } {
  const bitsPerPixel = SAMPLES[type] * bits;
  const pixelSize = Math.max(1, bitsPerPixel >> 3);
  const size = rowSize(width, bitsPerPixel);

  // A small file must not take all memory because it says that it is a large picture
  if (size * height > data.length * MAX_COMPRESSION) {
    throw damaged("it has fewer pixels than it says");
  }

  // One more byte for each row says which predictor it has
  const raw = inflate(data, (size + 8) * (height + 8) * 2);

  if (!interlaced) {
    const rows = undoPngPredictor(raw.subarray(0, (size + 1) * height), size, pixelSize);

    if (rows.length === size * height) {
      return { pixels: rows, isWhole: true };
    }

    const pixels = new Uint8Array(size * height);

    pixels.set(rows);

    return { pixels, isWhole: false };
  }

  const pixels = new Uint8Array(size * height);
  let at = 0;

  for (const [firstX, firstY, stepX, stepY] of PASSES) {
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

  return { pixels, isWhole: raw.length >= at };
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
