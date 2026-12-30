/** Makes pixels of JPEG files, and negatives, for those that cannot stay as they are (ITU-T T.81). */

import {
  BLOCK,
  type Component,
  type Frame,
  readBlocks,
  WAVES,
  writeBlocks,
  ZIGZAG,
} from "./jpeg-blocks";

/** The samples of a JPEG file, with a byte for each, as PDF files count them */
export interface JpegPixels {
  data: Uint8Array;
  /** Whether nothing of the picture is missing */
  isWhole: boolean;
}

/** The samples of a component, with those behind the right and the lower side that fill up its blocks */
interface Plane {
  samples: Uint8ClampedArray;
  stride: number;
  /** How many of them belong to the picture */
  wide: number;
  high: number;
  /** How large they are, in pixels */
  across: number;
  down: number;
}

/**
 * Read all pixels.
 *
 * @param isLight Whether the first component is how bright a pixel is, and the next two are its color
 */
export function decodeJpeg(file: Uint8Array, isLight: boolean): JpegPixels {
  const { frame, tables, isWhole } = readBlocks(file);
  const { width, height, components } = frame;
  const count = components.length;
  const data = new Uint8Array(width * height * count);
  const planes = components.map(component => planeOf(component, frame, tables[component.table]));
  const readers = planes.map(plane => rowReader(plane, width));
  const rows = planes.map(() => new Float32Array(width));
  // It rounds, and keeps numbers from 0 to 255
  const out = new Uint8ClampedArray(data.buffer);

  for (let y = 0; y < height; y++) {
    const start = y * width * count;

    readers.forEach((read, i) => read(y, rows[i]));

    if (isLight && count >= 3) {
      writeColors(rows, out, start, count);
    } else {
      for (const [i, row] of rows.entries()) {
        for (let x = 0; x < width; x++) {
          out[start + x * count + i] = row[x];
        }
      }
    }
  }

  return { data, isWhole };
}

/** Red, green and blue (ITU-T T.871, 7), or the inks that are left without them, and black as it is */
function writeColors(
  [lights, blues, reds, blacks]: readonly Float32Array[],
  out: Uint8ClampedArray,
  start: number,
  count: number,
): void {
  for (let x = 0, at = start; x < lights.length; x++, at += count) {
    const light = lights[x];
    const blue = blues[x] - 128;
    const red = reds[x] - 128;

    out[at] = light + 1.402 * red;
    out[at + 1] = light - 0.344136 * blue - 0.714136 * red;
    out[at + 2] = light + 1.772 * blue;

    if (count === 4) {
      out[at] = 255 - out[at];
      out[at + 1] = 255 - out[at + 1];
      out[at + 2] = 255 - out[at + 2];
      out[at + 3] = blacks[x];
    }
  }
}

function planeOf(
  { across, down, stride, numbers }: Component,
  { width, height, maxAcross, maxDown }: Frame,
  table: Uint16Array = new Uint16Array(BLOCK).fill(1),
): Plane {
  const wide = stride * 8;
  const samples = new Uint8ClampedArray(numbers.length);
  const waves = new Float64Array(BLOCK);
  const half = new Float64Array(BLOCK);

  for (let at = 0; at < numbers.length; at += BLOCK) {
    const block = at / BLOCK;
    const start = Math.floor(block / stride) * 8 * wide + (block % stride) * 8;
    let last = 0;

    for (let i = 0; i < BLOCK; i++) {
      const number = numbers[at + i];

      waves[ZIGZAG[i]] = number * table[i];

      if (number !== 0) {
        last = i;
      }
    }

    if (last === 0) {
      // Large parts of most pictures have one color
      for (let y = 0; y < 8; y++) {
        samples.fill(waves[0] / 8 + 128, start + y * wide, start + y * wide + 8);
      }
    } else {
      addWaves(waves, half);
      addWaves(half, waves);

      for (let i = 0; i < BLOCK; i++) {
        samples[start + (i >> 3) * wide + (i & 7)] = waves[i] + 128;
      }
    }
  }

  return {
    samples,
    stride: wide,
    wide: Math.ceil((width * across) / maxAcross),
    high: Math.ceil((height * down) / maxDown),
    across: maxAcross / across,
    down: maxDown / down,
  };
}

/** Go from waves to samples along the rows (A.3.3), and exchange rows and columns. */
function addWaves(from: Float64Array, to: Float64Array): void {
  for (let row = 0; row < 8; row++) {
    const at = row * 8;
    // Most of the fine waves are 0
    let count = 8;

    while (count > 0 && from[at + count - 1] === 0) {
      count--;
    }

    for (let i = 0; i < 8; i++) {
      let sum = 0;

      for (let wave = 0; wave < count; wave++) {
        sum += from[at + wave] * WAVES[wave * 8 + i];
      }

      to[i * 8 + row] = sum;
    }
  }
}

/** Where a pixel is between two samples */
interface Between {
  first: number;
  second: number;
  /** How much of the second one it has */
  share: number;
}

/** Samples can be larger than pixels. Their colors are those in the middle, and go over into each other */
function between(pixel: number, size: number, count: number): Between {
  const at = Math.min(Math.max((pixel + 0.5) / size - 0.5, 0), count - 1);
  const first = Math.floor(at);

  return { first, second: Math.min(first + 1, count - 1), share: at - first };
}

/** Gives the samples for a row of pixels. */
function rowReader(
  { samples, stride, wide, high, across, down }: Plane,
  width: number,
): (y: number, out: Float32Array) => void {
  if (across === 1 && down === 1) {
    return (y, out) => out.set(samples.subarray(y * stride, y * stride + width));
  }

  const row = new Float32Array(wide);
  const firsts = new Uint32Array(width);
  const seconds = new Uint32Array(width);
  const shares = new Float32Array(width);

  for (let x = 0; x < width; x++) {
    const { first, second, share } = between(x, across, wide);

    firsts[x] = first;
    seconds[x] = second;
    shares[x] = share;
  }

  return (y, out) => {
    const { first, second, share } = between(y, down, high);
    const [upper, lower] = [first * stride, second * stride];

    for (let x = 0; x < wide; x++) {
      const value = samples[upper + x];

      row[x] = value + (samples[lower + x] - value) * share;
    }

    for (let x = 0; x < width; x++) {
      const value = row[firsts[x]];

      out[x] = value + (row[seconds[x]] - value) * shares[x];
    }
  };
}

/**
 * The same picture the other way round. Each block has only the other sign, so nothing gets less sharp,
 * and no sample is off by more than 1 of 255.
 */
export function negativeJpeg(file: Uint8Array): JpegPixels {
  const { frame, tables, kept, isWhole } = readBlocks(file, true);

  for (const { numbers } of frame.components) {
    for (let i = 0; i < numbers.length; i++) {
      numbers[i] = -numbers[i];
    }
  }

  return { data: writeBlocks({ frame, tables, kept }), isWhole };
}
