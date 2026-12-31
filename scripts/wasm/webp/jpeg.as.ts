/**
 * Makes a baseline JPEG file (ITU-T T.81) from the planes of a lossy picture. They have the same blocks in both formats,
 * and colors in half the size, so nothing in between changes them.
 *
 * The letters in brackets are the annexes of the standard.
 */

import {
  columns,
  height,
  planeU,
  planeV,
  planeY,
  rows,
  strideColor,
  strideY,
  width,
} from "./lossy.as";
import { allocate, resize } from "./memory.as";

/** The order in which a file has the 64 values of a block: from the slow changes to the fast ones (Figure A.6) */
const zigzag = memory.data<u8>([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
  13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
  45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);

/** The steps between values for quality 50, row by row: for light, and then for color (Tables K.1 and K.2) */
const usualSteps = memory.data<u8>([
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113,
  92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99, 17, 18, 24, 47, 99, 99,
  99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
]);

/** What the fast transform makes larger, for each row and each column: 1, and then cos(k π / 16) √2 */
const scales = memory.data<f64>([
  1, 1.3870398453221475, 1.3065629648763766, 1.1758756024193588, 1, 0.7856949583871022,
  0.541196100146197, 0.27589937928294306,
]);

/** The steps as the file has them, for light and for color */
const steps = memory.data(2 * 64);
/** One divided by the step, in the order of the file */
const factors = memory.data(2 * 64 * 4, 4);
/** Values from 16 to 235 (light) and to 240 (color) as values from 0 to 255 around 0 */
const lights = memory.data(256 * 4, 4);
const colors = memory.data(256 * 4, 4);

/** How many symbols a code can have, and one more that keeps the code with only ones free (K.2) */
const SYMBOLS = 257;
/** The four codes: light and color, each for the first value of a block and for the others */
const counts = memory.data(4 * SYMBOLS * 4, 4);
/** For each symbol its code, and in the lowest 5 bits, how long that is */
const codes = memory.data(4 * 256 * 4, 4);
/** For each code how many there are of each length, and then its symbols, as the file has them */
const lists = memory.data(4 * (16 + 256));

const block = memory.data(64 * 4, 4);

/** The size of the file */
export let jpegSize: i32 = 0;

// ─── Values ──────────────────────────────────────────────────────────────────

function prepare(quality: i32): void {
  // How everybody makes steps from a quality, since the library of the Independent JPEG Group
  const scale = quality < 50 ? 5000 / quality : 200 - 2 * quality;

  for (let i = 0; i < 128; i++) {
    const place = load<u8>(zigzag + (i & 63));
    const usual = <i32>load<u8>(usualSteps + (i & 64) + place);
    const step = max(1, min(255, (usual * scale + 50) / 100));
    const larger = load<f64>(scales + ((place >> 3) << 3)) * load<f64>(scales + ((place & 7) << 3));

    store<u8>(steps + i, <u8>step);
    store<f32>(factors + (i << 2), <f32>(1 / (<f64>step * larger * 8)));
  }

  for (let i = 0; i < 256; i++) {
    const light = <f32>(i - 16) * (255 / 219);
    const color = <f32>(i - 128) * (255 / 224);

    store<f32>(lights + (i << 2), max<f32>(0, min<f32>(255, light)) - 128);
    store<f32>(colors + (i << 2), max<f32>(-128, min<f32>(127, color)));
  }
}

/** Arai, Agui and Nakajima: eight values as sums of waves, where only five multiplications are left */
function transform(at: usize, next: usize): void {
  const v0 = load<f32>(at);
  const v1 = load<f32>(at + next);
  const v2 = load<f32>(at + 2 * next);
  const v3 = load<f32>(at + 3 * next);
  const v4 = load<f32>(at + 4 * next);
  const v5 = load<f32>(at + 5 * next);
  const v6 = load<f32>(at + 6 * next);
  const v7 = load<f32>(at + 7 * next);

  const outer = v0 + v7 + (v3 + v4);
  const inner = v1 + v6 + (v2 + v5);
  const outerChange = v0 + v7 - (v3 + v4);
  const turned = (v1 + v6 - (v2 + v5) + outerChange) * <f32>0.7071067811865476;

  store<f32>(at, outer + inner);
  store<f32>(at + 4 * next, outer - inner);
  store<f32>(at + 2 * next, outerChange + turned);
  store<f32>(at + 6 * next, outerChange - turned);

  const last = v0 - v7;
  const low = v3 - v4 + (v2 - v5);
  const middle = (v2 - v5 + (v1 - v6)) * <f32>0.7071067811865476;
  const high = v1 - v6 + last;
  const both = (low - high) * <f32>0.3826834323650898;
  const fromLow = low * <f32>0.5411961001461969 + both;
  const fromHigh = high * <f32>1.3065629648763766 + both;

  store<f32>(at + next, last + middle + fromHigh);
  store<f32>(at + 7 * next, last + middle - fromHigh);
  store<f32>(at + 5 * next, last - middle + fromLow);
  store<f32>(at + 3 * next, last - middle - fromLow);
}

/** Turn 8 × 8 values of a plane into those of the file. */
function convertBlock(from: usize, stride: usize, values: usize, kind: i32, to: usize): void {
  for (let y: usize = 0; y < 8; y++) {
    const line = from + y * stride;
    const target = block + (y << 5);

    for (let x: usize = 0; x < 8; x++) {
      store<f32>(target + (x << 2), load<f32>(values + ((<usize>load<u8>(line + x)) << 2)));
    }

    transform(target, 4);
  }

  for (let x: usize = 0; x < 8; x++) {
    transform(block + (x << 2), 32);
  }

  const own = factors + (kind << 8);

  for (let i: usize = 0; i < 64; i++) {
    const value = load<f32>(block + ((<usize>load<u8>(zigzag + i)) << 2));

    store<i16>(to + (i << 1), <i16>nearest<f32>(value * load<f32>(own + (i << 2))));
  }
}

// ─── Codes (F.1.2, K.2) ──────────────────────────────────────────────────────

/** How many bits a value takes */
function sizeOf(value: i32): i32 {
  return 32 - clz(abs(value));
}

function countSymbol(code: i32, symbol: i32): void {
  const at = counts + (code * SYMBOLS + symbol) * 4;

  store<u32>(at, load<u32>(at) + 1);
}

function countBlock(values: usize, before: i32, kind: i32): void {
  let zeros = 0;

  countSymbol(kind << 1, sizeOf(load<i16>(values) - before));

  for (let i = 1; i < 64; i++) {
    const value = load<i16>(values + (i << 1));

    if (value === 0) {
      zeros++;
      continue;
    }

    for (; zeros > 15; zeros -= 16) {
      countSymbol((kind << 1) + 1, 0xf0);
    }

    countSymbol((kind << 1) + 1, (zeros << 4) | sizeOf(value));
    zeros = 0;
  }

  if (zeros > 0) {
    countSymbol((kind << 1) + 1, 0);
  }
}

const codeSizes = memory.data(SYMBOLS);
const others = memory.data(SYMBOLS * 2, 2);
const sizeCounts = memory.data(258 * 2, 2);

/** The best code for how often there is each symbol, with at most 16 bits */
function makeCode(code: i32): void {
  const own = counts + code * SYMBOLS * 4;
  const list = lists + code * 272;

  memory.fill(codeSizes, 0, SYMBOLS);
  memory.fill(others, 0xff, SYMBOLS * 2);
  memory.fill(sizeCounts, 0, 258 * 2);
  store<u32>(own + 256 * 4, 1);

  // Join the two rarest ones until there is only one left (Figure K.1)
  while (true) {
    let first = -1;
    let second = -1;

    for (let i = 0; i < SYMBOLS; i++) {
      const count = load<u32>(own + (i << 2));

      if (count === 0) {
        continue;
      }

      if (first < 0 || count <= load<u32>(own + (first << 2))) {
        second = first;
        first = i;
      } else if (second < 0 || count <= load<u32>(own + (second << 2))) {
        second = i;
      }
    }

    if (second < 0) {
      break;
    }

    store<u32>(own + (first << 2), load<u32>(own + (first << 2)) + load<u32>(own + (second << 2)));
    store<u32>(own + (second << 2), 0);

    lengthen(first, second);
    lengthen(second, -1);
  }

  for (let i = 0; i < SYMBOLS; i++) {
    const at = sizeCounts + ((<i32>load<u8>(codeSizes + i)) << 1);

    store<u16>(at, load<u16>(at) + 1);
  }

  // Codes that are too long take the place of a shorter one, which becomes one bit longer (Figure K.3)
  for (let size = 256; size > 16; size--) {
    while (countOf(size) > 0) {
      let shorter = size - 2;

      while (countOf(shorter) === 0) {
        shorter--;
      }

      addCount(size, -2);
      addCount(size - 1, 1);
      addCount(shorter + 1, 2);
      addCount(shorter, -1);
    }
  }

  // Without the one that only keeps a code free
  let longest = 16;

  while (countOf(longest) === 0) {
    longest--;
  }

  addCount(longest, -1);

  // The symbols by the length that they had first (Figure K.4)
  let place = list + 16;

  for (let size = 1; size <= 256; size++) {
    for (let symbol = 0; symbol < 256; symbol++) {
      if (load<u8>(codeSizes + symbol) === size) {
        store<u8>(place++, <u8>symbol);
      }
    }
  }

  let next = 0;

  place = list + 16;

  for (let size = 1; size <= 16; size++) {
    const count = countOf(size);

    store<u8>(list + size - 1, <u8>count);

    for (let i = 0; i < count; i++) {
      const symbol = <i32>load<u8>(place++);

      store<u32>(codes + (code * 256 + symbol) * 4, (next++ << 5) | size);
    }

    next <<= 1;
  }
}

/** Make the codes of all symbols one bit longer that are joined with this one, and join others with them. */
function lengthen(symbol: i32, join: i32): void {
  while (true) {
    store<u8>(codeSizes + symbol, load<u8>(codeSizes + symbol) + 1);

    const other = <i32>load<i16>(others + (symbol << 1));

    if (other < 0) {
      break;
    }

    symbol = other;
  }

  if (join >= 0) {
    store<i16>(others + (symbol << 1), <i16>join);
  }
}

function countOf(size: i32): i32 {
  return load<u16>(sizeCounts + (size << 1));
}

function addCount(size: i32, change: i32): void {
  store<u16>(sizeCounts + (size << 1), <u16>(countOf(size) + change));
}

// ─── The file (B) ────────────────────────────────────────────────────────────

let position: usize = 0;
let bits: u64 = 0;
let bitCount: i32 = 0;

function writeByte(value: i32): void {
  store<u8>(position++, <u8>value);
}

function writeWord(value: i32): void {
  writeByte(value >> 8);
  writeByte(value);
}

function writeBits(value: u32, size: i32): void {
  bits = (bits << size) | value;
  bitCount += size;

  while (bitCount >= 8) {
    bitCount -= 8;

    const byte = (<i32>(bits >> bitCount)) & 255;

    writeByte(byte);

    // Otherwise it would be the start of a marker
    if (byte === 255) {
      writeByte(0);
    }
  }
}

function writeSymbol(code: i32, symbol: i32): void {
  const entry = load<u32>(codes + (code * 256 + symbol) * 4);

  writeBits(entry >> 5, entry & 31);
}

/** Negative values are one less, so that their first bit is 0. */
function writeValue(value: i32, size: i32): void {
  writeBits((value < 0 ? value - 1 : value) & ((1 << size) - 1), size);
}

function writeBlock(values: usize, before: i32, kind: i32): void {
  const change = load<i16>(values) - before;
  const code = (kind << 1) + 1;
  let zeros = 0;

  writeSymbol(kind << 1, sizeOf(change));
  writeValue(change, sizeOf(change));

  for (let i = 1; i < 64; i++) {
    const value = load<i16>(values + (i << 1));

    if (value === 0) {
      zeros++;
      continue;
    }

    for (; zeros > 15; zeros -= 16) {
      writeSymbol(code, 0xf0);
    }

    writeSymbol(code, (zeros << 4) | sizeOf(value));
    writeValue(value, sizeOf(value));
    zeros = 0;
  }

  if (zeros > 0) {
    writeSymbol(code, 0);
  }
}

function writeHeader(): void {
  writeWord(0xffd8);
  // JFIF 1.1, with square pixels, and without a small picture. It says what the colors are
  writeWord(0xffe0);
  writeWord(16);
  writeWord(0x4a46);
  writeWord(0x4946);
  writeWord(0x0001);
  writeWord(0x0100);
  writeWord(0x0001);
  writeWord(0x0001);
  writeWord(0);

  writeWord(0xffdb);
  writeWord(2 + 2 * 65);

  for (let kind = 0; kind < 2; kind++) {
    writeByte(kind);
    memory.copy(position, steps + kind * 64, 64);
    position += 64;
  }

  writeWord(0xffc0);
  writeWord(17);
  writeByte(8);
  writeWord(height);
  writeWord(width);
  writeByte(3);

  for (let part = 1; part <= 3; part++) {
    writeByte(part);
    writeByte(part === 1 ? 0x22 : 0x11);
    writeByte(part === 1 ? 0 : 1);
  }

  for (let code = 0; code < 4; code++) {
    const list = lists + code * 272;
    let size = 16;

    for (let i = 0; i < 16; i++) {
      size += load<u8>(list + i);
    }

    writeWord(0xffc4);
    writeWord(3 + size);
    // First for which values of a block, and then for light or color
    writeByte(((code & 1) << 4) | (code >> 1));
    memory.copy(position, list, size);
    position += size;
  }

  writeWord(0xffda);
  writeWord(12);
  writeByte(3);
  writeWord(0x0100);
  writeWord(0x0211);
  writeWord(0x0311);
  writeWord(63);
  writeByte(0);
}

/** A block of 16 × 16 pixels has four blocks for light, and one for each of the two colors */
const BLOCKS = 6;
/** More than all blocks of it can take: 64 values with up to 27 bits, where each byte can need another one */
const MOST = BLOCKS * 64 * 8;

/** Gives where the file is, or 0 if there is not enough memory. */
export function writeJpeg(quality: i32): usize {
  const total = columns * rows;
  const values = allocate(<u64>total * BLOCKS * 128);
  const file = allocate(2048);

  if (values === 0 || file === 0) {
    return 0;
  }

  prepare(quality);
  memory.fill(counts, 0, 4 * SYMBOLS * 4);

  let to = values;
  let y = 0;
  let u = 0;
  let v = 0;

  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++, to += BLOCKS * 128) {
      const light = planeY + (row * strideY + column) * 16;
      const color = (row * strideColor + column) * 8;

      for (let i = 0; i < 4; i++) {
        const own = to + i * 128;

        convertBlock(light + ((i >> 1) * strideY + (i & 1)) * 8, strideY, lights, 0, own);
        countBlock(own, y, 0);
        y = load<i16>(own);
      }

      convertBlock(planeU + color, strideColor, colors, 1, to + 4 * 128);
      countBlock(to + 4 * 128, u, 1);
      u = load<i16>(to + 4 * 128);
      convertBlock(planeV + color, strideColor, colors, 1, to + 5 * 128);
      countBlock(to + 5 * 128, v, 1);
      v = load<i16>(to + 5 * 128);
    }
  }

  for (let code = 0; code < 4; code++) {
    makeCode(code);
  }

  position = file;
  bits = 0;
  bitCount = 0;
  y = 0;
  u = 0;
  v = 0;
  writeHeader();

  for (let row = 0, from = values; row < rows; row++) {
    if (!resize(file, <u64>(position - file) + columns * MOST + 16)) {
      return 0;
    }

    for (let column = 0; column < columns; column++, from += BLOCKS * 128) {
      for (let i = 0; i < 4; i++) {
        writeBlock(from + i * 128, y, 0);
        y = load<i16>(from + i * 128);
      }

      writeBlock(from + 4 * 128, u, 1);
      u = load<i16>(from + 4 * 128);
      writeBlock(from + 5 * 128, v, 1);
      v = load<i16>(from + 5 * 128);
    }
  }

  // The last byte is full of ones
  writeBits(127, 7);
  writeWord(0xffd9);
  jpegSize = <i32>(position - file);

  return file;
}
