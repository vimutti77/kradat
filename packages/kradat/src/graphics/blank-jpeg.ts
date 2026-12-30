/**
 * Takes parts out of a JPEG file. The rest of the picture is not made anew, so it stays as sharp as it
 * is: only the codes for its blocks are written again.
 */

import {
  BLOCK,
  type Component,
  type Frame,
  readBlocks,
  WAVES,
  writeBlocks,
  ZIGZAG,
} from "./jpeg-blocks";
import type { Rows } from "./region";

export function blankJpeg(file: Uint8Array, rows: Rows): Uint8Array {
  const { frame, tables, kept } = readBlocks(file);

  for (const component of frame.components) {
    blankComponent(component, frame, tables[component.table], rows);
  }

  return writeBlocks({ frame, tables, kept });
}

/** Make the parts gray. */
function blankComponent(
  { across, down, stride, numbers }: Component,
  { width, height, maxAcross, maxDown }: Frame,
  table: Uint16Array = new Uint16Array(BLOCK).fill(1),
  rows: Rows,
): void {
  // How many samples the whole picture would have
  const [wide, high] = [(width * across) / maxAcross, (height * down) / maxDown];
  const count = numbers.length / BLOCK / stride;

  for (let row = 0; row < count; row++) {
    const lines = Array.from({ length: 8 }, (_, i) => {
      // Behind its right and lower side, the picture has copies of the last samples
      const top = Math.min(row * 8 + i, Math.ceil(high) - 1);

      return rows(top / high, (top + 1) / high).map(([from, to]) => [
        Math.max(Math.floor(from * wide), 0),
        to * wide > Math.ceil(wide) - 1 ? stride * 8 : Math.ceil(to * wide),
      ]);
    });
    const spans = lines.flat();
    const from = Math.min(...spans.map(([start]) => start)) >> 3;
    const to = Math.max(0, ...spans.map(([, end]) => end));

    for (let column = from; column * 8 < to; column++) {
      const at = (row * stride + column) * BLOCK;
      const isGone = (x: number, y: number) =>
        lines[y].some(([start, end]) => column * 8 + x >= start && column * 8 + x < end);

      blankBlock(numbers.subarray(at, at + BLOCK), table, isGone);
    }
  }
}

function blankBlock(
  numbers: Int16Array,
  table: Uint16Array,
  isGone: (x: number, y: number) => boolean,
): void {
  // Large pictures have thousands of blocks, and most of them stay or go as a whole
  const gone = new Uint8Array(BLOCK);
  let count = 0;

  for (let i = 0; i < BLOCK; i++) {
    if (isGone(i & 7, i >> 3)) {
      gone[i] = 1;
      count++;
    }
  }

  if (count === BLOCK) {
    numbers.fill(0);
  }

  if (count === 0 || count === BLOCK) {
    return;
  }

  const waves = new Float64Array(BLOCK);

  ZIGZAG.forEach((place, i) => (waves[place] = numbers[i] * table[i]));

  // Black and white are the ends of what a sample can be, and rounding can go further
  const samples = turn(turn(waves, false), false).map((value, i) =>
    gone[i] ? 0 : Math.min(Math.max(value, -128), 127),
  );
  const changed = turn(turn(samples, true), true);

  ZIGZAG.forEach((place, i) => (numbers[i] = Math.round(changed[place] / table[i])));
}

/** Go from waves to samples along the rows, or back, and exchange rows and columns. */
function turn(from: Float64Array, isBack: boolean): Float64Array {
  const to = new Float64Array(BLOCK);

  for (let row = 0; row < 8; row++) {
    for (let i = 0; i < 8; i++) {
      let sum = 0;

      for (let j = 0; j < 8; j++) {
        sum += from[row * 8 + j] * WAVES[isBack ? i * 8 + j : j * 8 + i];
      }

      to[i * 8 + row] = sum;
    }
  }

  return to;
}
