/** Compresses the pixels of images, with the predictors of PNG files (ISO 32000-1, 7.4.4.4). */

import { ByteBuffer } from "../syntax/bytes";
import { deflate } from "../syntax/flate";
import { PdfDict } from "../syntax/values";

export const rowSize = (width: number, bitsPerPixel: number): number =>
  Math.ceil((width * bitsPerPixel) / 8);

/** The `/DecodeParms` of what `compressPixels` gives, and of the data in PNG files. */
export const predictorParameters = (width: number, colors: number, bits: number): PdfDict =>
  new PdfDict({ Predictor: 15, Colors: colors, BitsPerComponent: bits, Columns: width });

/** Rows that are compressed in both ways to find out which one is better: so many, in so many places */
const SAMPLE_ROWS = 16;
const SAMPLE_PLACES = 8;

/**
 * Compress pixels, with predictors or without them.
 *
 * With them, photos get about half as large. But screenshots get up to half as large again: the
 * same letter is no longer the same bytes everywhere, so it is not found again.
 */
export function compressPixels(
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
