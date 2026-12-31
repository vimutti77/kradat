/**
 * Our own reader for WebP pictures (RFC 9649), and a writer for JPEG files, for WebAssembly. This is AssemblyScript,
 * which looks like TypeScript, but has types such as `i32` and reads and writes memory: https://www.assemblyscript.org
 *
 * The plugin takes the file apart, and calls this for the data of the picture. `scripts/wasm/build.ts` compiles it.
 */

import { addOpacity, makePixels } from "./colors.as";
import { jpegSize, writeJpeg } from "./jpeg.as";
import { losslessHeight, losslessWidth, readLossless, reorder } from "./lossless.as";
import { height, readLossy, width } from "./lossy.as";
import { allocate, DAMAGED, freeAll, TOO_LARGE } from "./memory.as";
import { readOpacity } from "./opacity.as";

/** Zeros behind the data, so that several bytes can be read at once, also at its end */
const PADDING: usize = 16;

let input: usize = 0;
let pixels: usize = 0;
let opacity: usize = 0;
let jpeg: usize = 0;
let columns: i32 = 0;
let rows: i32 = 0;

/** Gives the address for so many bytes of data, or 0. What was there before is free again. */
export function place(size: usize): usize {
  freeAll();
  input = allocate(<u64>size + PADDING);

  if (input !== 0) {
    memory.fill(input + size, 0, PADDING);
  }

  return input;
}

/** Read a picture that loses nothing. Gives 0, or what went wrong. */
export function decodeLossless(size: usize): i32 {
  pixels = readLossless(input, size);

  if (isProblem(pixels)) {
    return <i32>pixels;
  }

  columns = losslessWidth;
  rows = losslessHeight;
  reorder(pixels, columns * rows);

  return 0;
}

/**
 * Read a picture that lost something already. Gives 0, or what went wrong.
 *
 * @param size The bytes of the picture
 * @param opacitySize The bytes of its transparency, which come after it, or 0
 * @param quality How good the JPEG file is that it becomes, from 1 to 100. Its transparency is apart then. With 0, it
 *   becomes pixels with their transparency
 */
export function decodeLossy(size: usize, opacitySize: usize, quality: i32): i32 {
  const result = readLossy(input, size);

  if (result !== 0) {
    return result;
  }

  columns = width;
  rows = height;
  opacity = opacitySize > 0 ? readOpacity(input + size, opacitySize, columns, rows) : 0;

  if (isProblem(opacity)) {
    return <i32>opacity;
  }

  if (quality > 0) {
    jpeg = writeJpeg(quality);

    return jpeg === 0 ? TOO_LARGE : 0;
  }

  pixels = makePixels();

  if (isProblem(pixels)) {
    return <i32>pixels;
  }

  if (opacity !== 0) {
    addOpacity(pixels, opacity);
  }

  return 0;
}

function isProblem(address: usize): bool {
  return <i32>address === DAMAGED || <i32>address === TOO_LARGE;
}

export function getWidth(): i32 {
  return columns;
}

export function getHeight(): i32 {
  return rows;
}

export function getPixels(): usize {
  return pixels;
}

export function getJpeg(): usize {
  return jpeg;
}

export function getJpegSize(): i32 {
  return jpegSize;
}

/** Where a byte for each pixel says how much of it can be seen, or 0 if there is no transparency */
export function getOpacity(): usize {
  return opacity;
}
