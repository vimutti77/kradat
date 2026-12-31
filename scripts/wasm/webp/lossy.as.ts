/**
 * Reads pictures in the format VP8 (RFC 6386), which is what WebP has for photos. A picture is a key frame, so nothing
 * of the parts for videos is here.
 *
 * The numbers in brackets are the sections of RFC 6386.
 */

import { allocate, allocateZeros, DAMAGED, TOO_LARGE } from "./memory.as";
import { blockModes, firstSteps, firstTokens, otherSteps, tokenChanges } from "./tables.as";

// How a macroblock is predicted (8.2), and a block of 4 × 4 pixels, in the order of their numbers in the tables
const DC = 0;
const VERTICAL = 1;
const HORIZONTAL = 2;
const TRUE_MOTION = 3;
/** Each of its 16 blocks has a mode of its own */
const BLOCKS = 4;

const B_DC = 0;
const B_TRUE_MOTION = 1;
const B_VERTICAL = 2;
const B_HORIZONTAL = 3;
const B_LEFT_DOWN = 4;
const B_RIGHT_DOWN = 5;
const B_VERTICAL_RIGHT = 6;
const B_VERTICAL_LEFT = 7;
const B_HORIZONTAL_DOWN = 8;
const B_HORIZONTAL_UP = 9;

// What is known about a macroblock, in this many bytes
const RECORD = 20;
const MODE = 0;
const COLOR_MODE = 1;
const SEGMENT = 2;
/** Whether it has no coefficients */
const EMPTY = 3;
const BLOCK_MODES = 4;

/** Beside each plane, for pixels to the left and above on the right that are not there */
const BORDER = 8;

const zigzag = memory.data<u8>([0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15]);
/** For each place of a coefficient, and one more behind the last */
const bands = memory.data<u8>([0, 1, 2, 3, 6, 4, 5, 6, 6, 6, 6, 6, 6, 6, 6, 7, 0]);
/** The probabilities of the bits of large values, for each of the last four kinds. Each ends with 0 (13.2) */
const largeBits = memory.data<u8>([
  173, 148, 140, 0, 0, 0, 0, 0, 0, 0, 0, 0, 176, 155, 140, 135, 0, 0, 0, 0, 0, 0, 0, 0, 180, 157,
  141, 134, 130, 0, 0, 0, 0, 0, 0, 0, 254, 254, 243, 230, 196, 177, 153, 140, 133, 130, 129, 0,
]);

const tokens = memory.data(1056);
/** For each segment, the six steps: Y, Y2 and colors, the first coefficient and the others */
const steps = memory.data(4 * 6 * 2, 2);
const segmentSteps = memory.data(4);
const segmentFilters = memory.data(4);
const segmentTree = memory.data(3);
/** The pixels around a block, from the lower left over the corner to the upper right */
const edge = memory.data(16);
const coefficients = memory.data(25 * 16 * 2, 2);
/** Whether the block to the left has coefficients: 4 of Y, 2 of U, 2 of V, and Y2 */
const leftFilled = memory.data(9);
const leftModes = memory.data(4);
/** For each of up to 8 partitions: value, range, count, and where it is and ends */
const PARTITION = 32;
const partitions = memory.data(8 * PARTITION, 8);

export let width: i32 = 0;
export let height: i32 = 0;
/** The first pixel of each plane. The planes have whole macroblocks, also at the right and at the bottom */
export let planeY: usize = 0;
export let planeU: usize = 0;
export let planeV: usize = 0;
export let strideY: i32 = 0;
export let strideColor: i32 = 0;
export let columns: i32 = 0;
export let rows: i32 = 0;

// ─── Bits with a probability (7) ─────────────────────────────────────────────

/** The bits that are read next, `count` + 8 of them */
let value: u64 = 0;
let range: u32 = 0;
let count: i32 = 0;
let position: usize = 0;
let limit: usize = 0;

function startBits(from: usize, to: usize): void {
  value = 0;
  range = 255;
  count = -8;
  position = from;
  limit = to;
}

function fill(): void {
  if (position + 4 <= limit) {
    value = (value << 32) | bswap(load<u32>(position));
    position += 4;
    count += 32;
  } else {
    value <<= 8;
    count += 8;

    // Behind the end there are zeros. They add nothing, so if a file is cut off, the colors just go on
    if (position < limit) {
      value |= load<u8>(position++);
    }

    if (count < 0) {
      fill();
    }
  }
}

/** Read a bit that is 0 with a probability of `chance` / 256. */
function bit(chance: u32): bool {
  if (count < 0) {
    fill();
  }

  const split = 1 + (((range - 1) * chance) >> 8);
  const border = (<u64>split) << count;
  const isOne = value >= border;

  if (isOne) {
    value -= border;
    range -= split;
  } else {
    range = split;
  }

  const shift = clz(range) - 24;

  range <<= shift;
  count -= shift;

  return isOne;
}

function flag(): bool {
  return bit(128);
}

function number(size: i32): i32 {
  let result = 0;

  for (let i = 0; i < size; i++) {
    result = (result << 1) | (<i32>flag());
  }

  return result;
}

/** A number that is only there if a flag says so, with its sign behind it. */
function change(size: i32): i32 {
  if (!flag()) {
    return 0;
  }

  const amount = number(size);

  return flag() ? -amount : amount;
}

function keepPartition(at: usize): void {
  store<u64>(at, value);
  store<u32>(at + 8, range);
  store<i32>(at + 12, count);
  store<usize>(at + 16, position);
  store<usize>(at + 20, limit);
}

function usePartition(at: usize): void {
  value = load<u64>(at);
  range = load<u32>(at + 8);
  count = load<i32>(at + 12);
  position = load<usize>(at + 16);
  limit = load<usize>(at + 20);
}

// ─── The header (9, 19.2) ────────────────────────────────────────────────────

let filterLevel: i32 = 0;
let sharpness: i32 = 0;
let isSimpleFilter: bool = false;
let hasSegmentMap: bool = false;
/** Whether segments replace the values of the picture, and do not only change them */
let areSegmentsAbsolute: bool = false;
/** How much stronger the filter is for all pictures, and for macroblocks with a mode for each block */
let filterChange: i32 = 0;
let filterChangeForBlocks: i32 = 0;
/** The probability that a macroblock has coefficients, or 0 if all say so themselves */
let filledChance: i32 = 0;

function step(table: usize, index: i32): i32 {
  return load<u16>(table + (max(0, min(127, index)) << 1));
}

function readHeader(): void {
  // The kind of colors, and whether values can be too large. They are always made fit
  number(2);

  const hasSegments = flag();

  hasSegmentMap = false;
  areSegmentsAbsolute = false;
  memory.fill(segmentSteps, 0, 4);
  memory.fill(segmentFilters, 0, 4);

  if (hasSegments) {
    hasSegmentMap = flag();
    // Without values, all of them are 0. The standard adds that to those of the picture, but browsers replace them
    areSegmentsAbsolute = true;

    if (flag()) {
      areSegmentsAbsolute = flag();

      for (let i = 0; i < 4; i++) {
        store<i8>(segmentSteps + i, <i8>change(7));
      }

      for (let i = 0; i < 4; i++) {
        store<i8>(segmentFilters + i, <i8>change(6));
      }
    }

    if (hasSegmentMap) {
      for (let i = 0; i < 3; i++) {
        store<u8>(segmentTree + i, <u8>(flag() ? number(8) : 255));
      }
    }
  }

  isSimpleFilter = flag();
  filterLevel = number(6);
  sharpness = number(3);
  filterChange = 0;
  filterChangeForBlocks = 0;

  if (flag() && flag()) {
    filterChange = change(6);
    // For the three kinds of other frames in videos
    change(6);
    change(6);
    change(6);
    filterChangeForBlocks = change(6);
    change(6);
    change(6);
    change(6);
  }
}

/** The steps between values, and how strong the filter is, for each segment (9.3, 9.6, 14.1) */
function readSteps(): void {
  const base = number(7);
  const firstY = change(4);
  const firstY2 = change(4);
  const otherY2 = change(4);
  const firstColor = change(4);
  const otherColor = change(4);

  for (let i = 0; i < 4; i++) {
    const own = <i32>load<i8>(segmentSteps + i);
    const index = areSegmentsAbsolute ? own : base + own;
    const at = steps + i * 12;

    store<u16>(at, <u16>step(firstSteps, index + firstY));
    store<u16>(at + 2, <u16>step(otherSteps, index));
    store<u16>(at + 4, <u16>(step(firstSteps, index + firstY2) * 2));
    store<u16>(at + 6, <u16>max(8, (step(otherSteps, index + otherY2) * 155) / 100));
    store<u16>(at + 8, <u16>min(132, step(firstSteps, index + firstColor)));
    store<u16>(at + 10, <u16>step(otherSteps, index + otherColor));
  }
}

/** The probabilities of the tokens, and of macroblocks without any (9.9 to 9.11) */
function readChances(): void {
  // Whether they are also for the next picture of a video
  flag();

  for (let i = 0; i < 1056; i++) {
    const changed = bit(load<u8>(tokenChanges + i));

    store<u8>(tokens + i, changed ? <u8>number(8) : load<u8>(firstTokens + i));
  }

  filledChance = flag() ? number(8) : -1;
}

// ─── How each macroblock is predicted (11, 19.3) ─────────────────────────────

let records: usize = 0;

function readBlockMode(above: i32, left: i32): i32 {
  const chances = blockModes + (above * 10 + left) * 9;

  if (!bit(load<u8>(chances))) {
    return B_DC;
  }

  if (!bit(load<u8>(chances + 1))) {
    return B_TRUE_MOTION;
  }

  if (!bit(load<u8>(chances + 2))) {
    return B_VERTICAL;
  }

  if (!bit(load<u8>(chances + 3))) {
    if (!bit(load<u8>(chances + 4))) {
      return B_HORIZONTAL;
    }

    return bit(load<u8>(chances + 5)) ? B_VERTICAL_RIGHT : B_RIGHT_DOWN;
  }

  if (!bit(load<u8>(chances + 6))) {
    return B_LEFT_DOWN;
  }

  if (!bit(load<u8>(chances + 7))) {
    return B_VERTICAL_LEFT;
  }

  return bit(load<u8>(chances + 8)) ? B_HORIZONTAL_UP : B_HORIZONTAL_DOWN;
}

/** The mode that blocks beside a macroblock with one mode take for granted */
function blockModeOf(mode: i32): i32 {
  return mode === DC
    ? B_DC
    : mode === VERTICAL
      ? B_VERTICAL
      : mode === HORIZONTAL
        ? B_HORIZONTAL
        : B_TRUE_MOTION;
}

function readMode(): i32 {
  if (!bit(145)) {
    return BLOCKS;
  }

  if (!bit(156)) {
    return bit(163) ? VERTICAL : DC;
  }

  return bit(128) ? TRUE_MOTION : HORIZONTAL;
}

function readColorMode(): i32 {
  if (!bit(142)) {
    return DC;
  }

  if (!bit(114)) {
    return VERTICAL;
  }

  return bit(183) ? TRUE_MOTION : HORIZONTAL;
}

function readSegment(): i32 {
  return bit(load<u8>(segmentTree))
    ? 2 + <i32>bit(load<u8>(segmentTree + 2))
    : <i32>bit(load<u8>(segmentTree + 1));
}

function readRecords(): void {
  for (let row = 0; row < rows; row++) {
    store<u32>(leftModes, 0);

    for (let column = 0; column < columns; column++) {
      const record = records + (row * columns + column) * RECORD;

      store<u8>(record + SEGMENT, <u8>(hasSegmentMap ? readSegment() : 0));
      store<u8>(record + EMPTY, <u8>(filledChance >= 0 && bit(filledChance)));

      const mode = readMode();
      const modes = record + BLOCK_MODES;

      store<u8>(record + MODE, <u8>mode);

      if (mode === BLOCKS) {
        for (let i = 0; i < 16; i++) {
          // Above the picture, all blocks have the mode 0
          const above =
            i >= 4
              ? load<u8>(modes + i - 4)
              : row > 0
                ? load<u8>(modes - columns * RECORD + i + 12)
                : B_DC;
          const left = leftModes + (i >> 2);
          const found = <u8>readBlockMode(above, load<u8>(left));

          store<u8>(modes + i, found);
          store<u8>(left, found);
        }
      } else {
        const same = <u8>blockModeOf(mode);

        memory.fill(modes, same, 16);
        memory.fill(leftModes, same, 4);
      }

      store<u8>(record + COLOR_MODE, <u8>readColorMode());
    }
  }
}

// ─── Coefficients (13) ───────────────────────────────────────────────────────

/** Read the rest of a value that is at least 2. */
function readLarge(chances: usize): i32 {
  if (!bit(load<u8>(chances + 3))) {
    if (!bit(load<u8>(chances + 4))) {
      return 2;
    }

    return 3 + <i32>bit(load<u8>(chances + 5));
  }

  if (!bit(load<u8>(chances + 6))) {
    if (!bit(load<u8>(chances + 7))) {
      return 5 + <i32>bit(159);
    }

    const high = <i32>bit(165);

    return 7 + high * 2 + <i32>bit(145);
  }

  const high = <i32>bit(load<u8>(chances + 8));
  const kind = high * 2 + <i32>bit(load<u8>(chances + 9 + high));
  let extra = 0;

  for (let at = largeBits + kind * 12; load<u8>(at) !== 0; at++) {
    extra = (extra << 1) | (<i32>bit(load<u8>(at)));
  }

  return 3 + (8 << kind) + extra;
}

/**
 * Read the coefficients of a block. Gives how many places it has, up to the last one that is there.
 *
 * @param kind 0 for Y without the first one, 1 for Y2, 2 for colors, 3 for Y with all of them
 * @param context How many of the blocks above and to the left have coefficients
 */
function readBlock(kind: i32, context: i32, first: i32, stepsAt: usize, to: usize): i32 {
  const table = tokens + kind * 264;
  let place = first;
  let chances = table + load<u8>(bands + place) * 33 + context * 11;

  if (!bit(load<u8>(chances))) {
    return 0;
  }

  let canEnd = false;

  while (place < 16) {
    if (canEnd && !bit(load<u8>(chances))) {
      return place;
    }

    // After a zero, there has to be another value
    canEnd = bit(load<u8>(chances + 1));

    if (!canEnd) {
      chances = table + load<u8>(bands + ++place) * 33;
      continue;
    }

    const isLarge = bit(load<u8>(chances + 2));
    const amount = isLarge ? readLarge(chances) : 1;
    const scaled = amount * <i32>load<u16>(stepsAt + (place > 0 ? 2 : 0));

    store<i16>(to + ((<usize>load<u8>(zigzag + place)) << 1), <i16>(flag() ? -scaled : scaled));
    chances = table + load<u8>(bands + ++place) * 33 + (isLarge ? 22 : 11);
  }

  return 16;
}

/** Undo the transform of the first coefficients of all blocks (14.3), and put them where they belong. */
function spreadFirst(from: usize): void {
  for (let i: usize = 0; i < 8; i += 2) {
    const a = <i32>load<i16>(from + i) + load<i16>(from + 24 + i);
    const b = <i32>load<i16>(from + 8 + i) + load<i16>(from + 16 + i);
    const c = <i32>load<i16>(from + 8 + i) - load<i16>(from + 16 + i);
    const d = <i32>load<i16>(from + i) - load<i16>(from + 24 + i);

    store<i16>(from + i, <i16>(a + b));
    store<i16>(from + 8 + i, <i16>(c + d));
    store<i16>(from + 16 + i, <i16>(a - b));
    store<i16>(from + 24 + i, <i16>(d - c));
  }

  for (let row = 0; row < 4; row++) {
    const at = from + row * 8;
    const to = coefficients + row * 128;
    const a = <i32>load<i16>(at) + load<i16>(at + 6);
    const b = <i32>load<i16>(at + 2) + load<i16>(at + 4);
    const c = <i32>load<i16>(at + 2) - load<i16>(at + 4);
    const d = <i32>load<i16>(at) - load<i16>(at + 6);

    store<i16>(to, <i16>((a + b + 3) >> 3));
    store<i16>(to + 32, <i16>((c + d + 3) >> 3));
    store<i16>(to + 64, <i16>((a - b + 3) >> 3));
    store<i16>(to + 96, <i16>((d - c + 3) >> 3));
  }
}

/** For each block, how many places its coefficients have */
const places = memory.data(24);

/** Read all coefficients of a macroblock. Gives false if there are none. */
function readCoefficients(record: usize, aboveFilled: usize): bool {
  const hasBlocks = load<u8>(record + MODE) === BLOCKS;
  const stepsAt = steps + <usize>load<u8>(record + SEGMENT) * 12;
  let isFilled = false;

  memory.fill(coefficients, 0, 25 * 32);

  if (!hasBlocks) {
    const context = load<u8>(aboveFilled + 8) + load<u8>(leftFilled + 8);
    const size = readBlock(1, context, 0, stepsAt + 4, coefficients + 24 * 32);

    store<u8>(aboveFilled + 8, <u8>(size > 0));
    store<u8>(leftFilled + 8, <u8>(size > 0));

    if (size > 0) {
      isFilled = true;
      spreadFirst(coefficients + 24 * 32);
    }
  }

  for (let i = 0; i < 24; i++) {
    const isColor = i >= 16;
    // Colors have 2 × 2 blocks each, and Y has 4 × 4
    const above = aboveFilled + (isColor ? 4 + (((i - 16) >> 2) << 1) + (i & 1) : i & 3);
    const left = leftFilled + (isColor ? 4 + (((i - 16) >> 2) << 1) + ((i >> 1) & 1) : i >> 2);
    const size = readBlock(
      isColor ? 2 : hasBlocks ? 3 : 0,
      load<u8>(above) + load<u8>(left),
      isColor || hasBlocks ? 0 : 1,
      stepsAt + (isColor ? 8 : 0),
      coefficients + i * 32,
    );

    store<u8>(above, <u8>(size > 0));
    store<u8>(left, <u8>(size > 0));
    store<u8>(places + i, <u8>size);
    isFilled = isFilled || size > 0;
  }

  return isFilled;
}

// ─── Prediction (12) ─────────────────────────────────────────────────────────

function clamp(value: i32): u8 {
  return <u8>(value < 0 ? 0 : value > 255 ? 255 : value);
}

/** Predict a square of 16 × 16 or 8 × 8 pixels. */
function predict(
  mode: i32,
  at: usize,
  stride: i32,
  size: i32,
  hasAbove: bool,
  hasLeft: bool,
): void {
  const above = at - stride;

  if (mode === DC) {
    let sum = 0;
    let found = 0;

    if (hasAbove) {
      for (let i = 0; i < size; i++) {
        sum += load<u8>(above + i);
      }

      found += size;
    }

    if (hasLeft) {
      for (let i = 0; i < size; i++) {
        sum += load<u8>(at + i * stride - 1);
      }

      found += size;
    }

    const average = <u8>(found > 0 ? (sum + (found >> 1)) / found : 128);

    for (let i = 0; i < size; i++) {
      memory.fill(at + i * stride, average, size);
    }
  } else if (mode === VERTICAL) {
    for (let i = 0; i < size; i++) {
      memory.copy(at + i * stride, above, size);
    }
  } else if (mode === HORIZONTAL) {
    for (let i = 0; i < size; i++) {
      const row = at + i * stride;

      memory.fill(row, load<u8>(row - 1), size);
    }
  } else {
    const corner = <i32>load<u8>(above - 1);

    for (let i = 0; i < size; i++) {
      const row = at + i * stride;
      const change = <i32>load<u8>(row - 1) - corner;

      for (let j = 0; j < size; j++) {
        store<u8>(row + j, clamp(change + load<u8>(above + j)));
      }
    }
  }
}

/** The average of three pixels around the edge of a block. 4 is the corner, and 5 the first one above */
function three(at: usize): u32 {
  return (
    (load<u8>(edge + at - 1) + 2 * <u32>load<u8>(edge + at) + load<u8>(edge + at + 1) + 2) >> 2
  );
}

/** The average of this pixel and the next one */
function two(at: usize): u32 {
  return (<u32>load<u8>(edge + at) + load<u8>(edge + at + 1) + 1) >> 1;
}

function rowOf(a: u32, b: u32, c: u32, d: u32): u32 {
  return a | (b << 8) | (c << 16) | (d << 24);
}

/** Predict a block of 4 × 4 pixels. */
function predictBlock(mode: i32, at: usize, stride: i32, aboveRight: usize): void {
  const above = at - stride;
  let row0: u32 = 0;
  let row1: u32 = 0;
  let row2: u32 = 0;
  let row3: u32 = 0;

  store<u8>(edge, load<u8>(at + 3 * stride - 1));
  store<u8>(edge + 1, load<u8>(at + 2 * stride - 1));
  store<u8>(edge + 2, load<u8>(at + stride - 1));
  store<u8>(edge + 3, load<u8>(at - 1));
  store<u8>(edge + 4, load<u8>(above - 1));
  store<u32>(edge + 5, load<u32>(above));
  store<u32>(edge + 9, load<u32>(aboveRight));
  // The last one again, for the averages at the end
  store<u8>(edge + 13, load<u8>(edge + 12));

  if (mode === B_DC) {
    let sum: u32 = 4;

    for (let i = 0; i < 4; i++) {
      sum += <u32>load<u8>(edge + i) + load<u8>(edge + 5 + i);
    }

    row0 = (sum >> 3) * 0x01010101;
    row1 = row0;
    row2 = row0;
    row3 = row0;
  } else if (mode === B_TRUE_MOTION) {
    predict(TRUE_MOTION, at, stride, 4, true, true);

    return;
  } else if (mode === B_VERTICAL) {
    row0 = rowOf(three(5), three(6), three(7), three(8));
    row1 = row0;
    row2 = row0;
    row3 = row0;
  } else if (mode === B_HORIZONTAL) {
    const last = <u32>load<u8>(edge);

    row0 = three(3) * 0x01010101;
    row1 = three(2) * 0x01010101;
    row2 = three(1) * 0x01010101;
    row3 = ((load<u8>(edge + 1) + 3 * last + 2) >> 2) * 0x01010101;
  } else if (mode === B_LEFT_DOWN) {
    const c = three(8);
    const d = three(9);
    const e = three(10);
    const f = three(11);

    row0 = rowOf(three(6), three(7), c, d);
    row1 = rowOf(three(7), c, d, e);
    row2 = rowOf(c, d, e, f);
    row3 = rowOf(d, e, f, three(12));
  } else if (mode === B_RIGHT_DOWN) {
    const b = three(2);
    const c = three(3);
    const d = three(4);
    const e = three(5);
    const f = three(6);

    row0 = rowOf(d, e, f, three(7));
    row1 = rowOf(c, d, e, f);
    row2 = rowOf(b, c, d, e);
    row3 = rowOf(three(1), b, c, d);
  } else if (mode === B_VERTICAL_RIGHT) {
    const a = two(4);
    const b = two(5);
    const c = two(6);
    const d = three(4);
    const e = three(5);
    const f = three(6);

    row0 = rowOf(a, b, c, two(7));
    row1 = rowOf(d, e, f, three(7));
    row2 = rowOf(three(3), a, b, c);
    row3 = rowOf(three(2), d, e, f);
  } else if (mode === B_VERTICAL_LEFT) {
    const a = two(6);
    const b = two(7);
    const c = two(8);
    const d = three(7);
    const e = three(8);
    const f = three(9);

    row0 = rowOf(two(5), a, b, c);
    row1 = rowOf(three(6), d, e, f);
    row2 = rowOf(a, b, c, three(10));
    row3 = rowOf(d, e, f, three(11));
  } else if (mode === B_HORIZONTAL_DOWN) {
    const a = two(3);
    const b = three(4);
    const c = two(2);
    const d = three(3);
    const e = two(1);
    const f = three(2);

    row0 = rowOf(a, b, three(5), three(6));
    row1 = rowOf(c, d, a, b);
    row2 = rowOf(e, f, c, d);
    row3 = rowOf(two(0), three(1), e, f);
  } else {
    const last = <u32>load<u8>(edge);
    const b = two(1);
    const c = three(1);
    const d = two(0);
    const e = (load<u8>(edge + 1) + 3 * last + 2) >> 2;

    row0 = rowOf(two(2), three(2), b, c);
    row1 = rowOf(b, c, d, e);
    row2 = rowOf(d, e, last, last);
    row3 = last * 0x01010101;
  }

  store<u32>(at, row0);
  store<u32>(at + stride, row1);
  store<u32>(at + 2 * stride, row2);
  store<u32>(at + 3 * stride, row3);
}

// ─── Adding what the prediction does not say (14) ────────────────────────────

const SINE = 35468;
const COSINE = 20091;

function addBlock(index: i32, at: usize, stride: i32): void {
  const from = coefficients + index * 32;

  if (load<u8>(places + index) <= 1) {
    const change = (<i32>load<i16>(from) + 4) >> 3;

    // The first coefficient alone changes all pixels in the same way
    if (change !== 0) {
      for (let i = 0; i < 4; i++) {
        addRow(at + i * stride, change, change, change, change);
      }
    }

    return;
  }

  for (let i: usize = 0; i < 8; i += 2) {
    const first = <i32>load<i16>(from + i);
    const second = <i32>load<i16>(from + 8 + i);
    const third = <i32>load<i16>(from + 16 + i);
    const fourth = <i32>load<i16>(from + 24 + i);
    const a = first + third;
    const b = first - third;
    const c = ((second * SINE) >> 16) - (fourth + ((fourth * COSINE) >> 16));
    const d = second + ((second * COSINE) >> 16) + ((fourth * SINE) >> 16);

    store<i16>(from + i, <i16>(a + d));
    store<i16>(from + 8 + i, <i16>(b + c));
    store<i16>(from + 16 + i, <i16>(b - c));
    store<i16>(from + 24 + i, <i16>(a - d));
  }

  for (let i = 0; i < 4; i++) {
    const row = from + i * 8;
    const first = <i32>load<i16>(row) + 4;
    const second = <i32>load<i16>(row + 2);
    const third = <i32>load<i16>(row + 4);
    const fourth = <i32>load<i16>(row + 6);
    const a = first + third;
    const b = first - third;
    const c = ((second * SINE) >> 16) - (fourth + ((fourth * COSINE) >> 16));
    const d = second + ((second * COSINE) >> 16) + ((fourth * SINE) >> 16);

    addRow(at + i * stride, (a + d) >> 3, (b + c) >> 3, (b - c) >> 3, (a - d) >> 3);
  }
}

function addRow(at: usize, a: i32, b: i32, c: i32, d: i32): void {
  store<u8>(at, clamp(load<u8>(at) + a));
  store<u8>(at + 1, clamp(load<u8>(at + 1) + b));
  store<u8>(at + 2, clamp(load<u8>(at + 2) + c));
  store<u8>(at + 3, clamp(load<u8>(at + 3) + d));
}

function makeMacroblock(record: usize, column: i32, row: i32, isFilled: bool): void {
  const y = planeY + row * 16 * strideY + column * 16;
  const place = row * 8 * strideColor + column * 8;
  const mode = load<u8>(record + MODE);
  const hasAbove = row > 0;
  const hasLeft = column > 0;

  if (mode === BLOCKS) {
    // The blocks at the right all use the pixels above the next macroblock
    const aboveNext = y - strideY + 16;

    if (hasAbove && column === columns - 1) {
      store<u32>(aboveNext, <u32>load<u8>(aboveNext - 1) * 0x01010101);
    }

    for (let i = 0; i < 16; i++) {
      const at = y + (i >> 2) * 4 * strideY + (i & 3) * 4;

      predictBlock(
        load<u8>(record + BLOCK_MODES + i),
        at,
        strideY,
        (i & 3) === 3 ? aboveNext : at - strideY + 4,
      );

      if (isFilled) {
        addBlock(i, at, strideY);
      }
    }
  } else {
    predict(mode, y, strideY, 16, hasAbove, hasLeft);
  }

  predict(load<u8>(record + COLOR_MODE), planeU + place, strideColor, 8, hasAbove, hasLeft);
  predict(load<u8>(record + COLOR_MODE), planeV + place, strideColor, 8, hasAbove, hasLeft);

  if (!isFilled) {
    return;
  }

  if (mode !== BLOCKS) {
    for (let i = 0; i < 16; i++) {
      addBlock(i, y + (i >> 2) * 4 * strideY + (i & 3) * 4, strideY);
    }
  }

  for (let i = 0; i < 4; i++) {
    const at = place + (i >> 1) * 4 * strideColor + (i & 1) * 4;

    addBlock(16 + i, planeU + at, strideColor);
    addBlock(20 + i, planeV + at, strideColor);
  }
}

// ─── The filter for the edges of blocks (15) ─────────────────────────────────

function signed(value: i32): i32 {
  return value < -128 ? -128 : value > 127 ? 127 : value;
}

function difference(one: usize, other: usize): i32 {
  return abs(<i32>load<u8>(one) - <i32>load<u8>(other));
}

function changeBy(at: usize, change: i32): void {
  store<u8>(at, <u8>(signed(<i32>load<u8>(at) - 128 + change) + 128));
}

/** Bring the two pixels at an edge closer to each other. Gives how much the second one has changed. */
function adjust(at: usize, across: usize, usesOuter: bool): i32 {
  const before = <i32>load<u8>(at - across);
  const after = <i32>load<u8>(at);
  const outer = usesOuter ? signed(<i32>load<u8>(at - 2 * across) - <i32>load<u8>(at + across)) : 0;
  const amount = signed(outer + 3 * (after - before));
  const change = signed(amount + 4) >> 3;

  changeBy(at, -change);
  changeBy(at - across, signed(amount + 3) >> 3);

  return change;
}

/**
 * Smooth an edge.
 *
 * @param across From a pixel to the one on the other side
 * @param along From a pixel at the edge to the next one
 */
function smoothSimple(at: usize, across: usize, along: usize, edgeLimit: i32): void {
  for (let i = 0; i < 16; i++, at += along) {
    if (
      difference(at - across, at) * 2 + (difference(at - 2 * across, at + across) >> 1) <=
      edgeLimit
    ) {
      adjust(at, across, true);
    }
  }
}

function smooth(
  at: usize,
  across: usize,
  along: usize,
  size: i32,
  edgeLimit: i32,
  innerLimit: i32,
  threshold: i32,
  isInside: bool,
): void {
  for (let i = 0; i < size; i++, at += along) {
    if (
      difference(at - across, at) * 2 + (difference(at - 2 * across, at + across) >> 1) >
        edgeLimit ||
      difference(at - 4 * across, at - 3 * across) > innerLimit ||
      difference(at - 3 * across, at - 2 * across) > innerLimit ||
      difference(at - 2 * across, at - across) > innerLimit ||
      difference(at + 3 * across, at + 2 * across) > innerLimit ||
      difference(at + 2 * across, at + across) > innerLimit ||
      difference(at + across, at) > innerLimit
    ) {
      continue;
    }

    if (
      difference(at - 2 * across, at - across) > threshold ||
      difference(at + across, at) > threshold
    ) {
      adjust(at, across, true);
    } else if (isInside) {
      const change = (adjust(at, across, false) + 1) >> 1;

      changeBy(at + across, -change);
      changeBy(at - 2 * across, change);
    } else {
      const outer = signed(<i32>load<u8>(at - 2 * across) - <i32>load<u8>(at + across));
      const amount = signed(outer + 3 * (<i32>load<u8>(at) - <i32>load<u8>(at - across)));
      const near = signed((27 * amount + 63) >> 7);
      const middle = signed((18 * amount + 63) >> 7);
      const far = signed((9 * amount + 63) >> 7);

      changeBy(at, -near);
      changeBy(at - across, near);
      changeBy(at + across, -middle);
      changeBy(at - 2 * across, middle);
      changeBy(at + 2 * across, -far);
      changeBy(at - 3 * across, far);
    }
  }
}

function smoothMacroblock(record: usize, column: i32, row: i32): void {
  const hasBlocks = load<u8>(record + MODE) === BLOCKS;
  const own = <i32>load<i8>(segmentFilters + load<u8>(record + SEGMENT));
  const base = areSegmentsAbsolute ? own : filterLevel + own;
  const level = max(0, min(63, base + filterChange + (hasBlocks ? filterChangeForBlocks : 0)));

  if (level === 0) {
    return;
  }

  let inner = level;

  if (sharpness > 0) {
    inner = min(level >> (sharpness > 4 ? 2 : 1), 9 - sharpness);
  }

  inner = max(1, inner);

  const threshold = level >= 40 ? 2 : level >= 15 ? 1 : 0;
  const outerEdge = (level + 2) * 2 + inner;
  const innerEdge = level * 2 + inner;
  const hasInner = hasBlocks || load<u8>(record + EMPTY) === 0;
  const y = planeY + row * 16 * strideY + column * 16;

  if (isSimpleFilter) {
    if (column > 0) {
      smoothSimple(y, 1, strideY, outerEdge);
    }

    for (let i = 4; hasInner && i < 16; i += 4) {
      smoothSimple(y + i, 1, strideY, innerEdge);
    }

    if (row > 0) {
      smoothSimple(y, strideY, 1, outerEdge);
    }

    for (let i = 4; hasInner && i < 16; i += 4) {
      smoothSimple(y + i * strideY, strideY, 1, innerEdge);
    }

    return;
  }

  const place = row * 8 * strideColor + column * 8;
  const u = planeU + place;
  const v = planeV + place;

  if (column > 0) {
    smooth(y, 1, strideY, 16, outerEdge, inner, threshold, false);
    smooth(u, 1, strideColor, 8, outerEdge, inner, threshold, false);
    smooth(v, 1, strideColor, 8, outerEdge, inner, threshold, false);
  }

  if (hasInner) {
    for (let i = 4; i < 16; i += 4) {
      smooth(y + i, 1, strideY, 16, innerEdge, inner, threshold, true);
    }

    smooth(u + 4, 1, strideColor, 8, innerEdge, inner, threshold, true);
    smooth(v + 4, 1, strideColor, 8, innerEdge, inner, threshold, true);
  }

  if (row > 0) {
    smooth(y, strideY, 1, 16, outerEdge, inner, threshold, false);
    smooth(u, strideColor, 1, 8, outerEdge, inner, threshold, false);
    smooth(v, strideColor, 1, 8, outerEdge, inner, threshold, false);
  }

  if (hasInner) {
    for (let i = 4; i < 16; i += 4) {
      smooth(y + i * strideY, strideY, 1, 16, innerEdge, inner, threshold, true);
    }

    smooth(u + 4 * strideColor, strideColor, 1, 8, innerEdge, inner, threshold, true);
    smooth(v + 4 * strideColor, strideColor, 1, 8, innerEdge, inner, threshold, true);
  }
}

// ─── The picture ─────────────────────────────────────────────────────────────

/** Memory for a plane, with a border. What is not there is 127 above the picture, and 129 to the left (12.2) */
function makePlane(stride: i32, lines: i32): usize {
  const start = allocate(<u64>stride * (lines + 1));

  if (start === 0) {
    return 0;
  }

  memory.fill(start, 127, stride);

  const first = start + stride + BORDER;

  for (let i = 0; i < lines; i++) {
    store<u8>(first + i * stride - 1, 129);
  }

  return first;
}

/**
 * Read a picture into three planes.
 *
 * @returns 0, or DAMAGED or TOO_LARGE
 */
export function readLossy(from: usize, size: usize): i32 {
  const end = from + size;

  if (size < 10) {
    return DAMAGED;
  }

  const tag = (<u32>load<u16>(from)) | ((<u32>load<u8>(from + 2)) << 16);
  const firstSize = <usize>(tag >> 5);

  // Has to be a key frame, with these three bytes behind it (9.1)
  if ((tag & 1) !== 0 || (load<u32>(from + 3) & 0xffffff) !== 0x2a019d) {
    return DAMAGED;
  }

  width = load<u16>(from + 6) & 0x3fff;
  height = load<u16>(from + 8) & 0x3fff;

  if (width === 0 || height === 0 || firstSize > size - 10) {
    return DAMAGED;
  }

  columns = (width + 15) >> 4;
  rows = (height + 15) >> 4;
  startBits(from + 10, from + 10 + firstSize);
  readHeader();

  const partitionCount = 1 << number(2);

  readSteps();
  readChances();

  strideY = columns * 16 + 2 * BORDER;
  strideColor = columns * 8 + 2 * BORDER;
  planeY = makePlane(strideY, rows * 16);
  planeU = makePlane(strideColor, rows * 8);
  planeV = makePlane(strideColor, rows * 8);
  records = allocate(<u64>columns * rows * RECORD);

  const aboveFilled = allocateZeros(columns * 9);

  if (planeY === 0 || planeU === 0 || planeV === 0 || records === 0 || aboveFilled === 0) {
    return TOO_LARGE;
  }

  readRecords();

  // The sizes of all partitions but the last one (9.5)
  const sizes = from + 10 + firstSize;
  let start = sizes + (partitionCount - 1) * 3;

  if (start > end) {
    return DAMAGED;
  }

  for (let i = 0; i < partitionCount; i++) {
    const at = sizes + i * 3;
    const own = (<usize>load<u16>(at)) | ((<usize>load<u8>(at + 2)) << 16);
    const next = i === partitionCount - 1 ? end : min(end, start + own);

    startBits(start, next);
    keepPartition(partitions + i * PARTITION);
    start = next;
  }

  for (let row = 0; row < rows; row++) {
    const partition = partitions + (row & (partitionCount - 1)) * PARTITION;

    usePartition(partition);
    memory.fill(leftFilled, 0, 9);

    for (let column = 0; column < columns; column++) {
      const record = records + (row * columns + column) * RECORD;
      const above = aboveFilled + column * 9;
      let isFilled = false;

      if (load<u8>(record + EMPTY) === 0) {
        isFilled = readCoefficients(record, above);
        store<u8>(record + EMPTY, <u8>!isFilled);
      } else {
        // The blocks with the first coefficients are only there for some macroblocks, so theirs stays
        const count = load<u8>(record + MODE) === BLOCKS ? 8 : 9;

        memory.fill(leftFilled, 0, count);
        memory.fill(above, 0, count);
      }

      makeMacroblock(record, column, row, isFilled);
    }

    keepPartition(partition);
  }

  if (filterLevel > 0) {
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        smoothMacroblock(records + (row * columns + column) * RECORD, column, row);
      }
    }
  }

  return 0;
}
