/**
 * Reads pictures in the format VP8L, which is what WebP has for graphics, and for transparency.
 *
 * The numbers in brackets are the sections of RFC 9649. A pixel is a number with 32 bits: opacity, red, green, blue.
 */

import { allocate, allocateZeros, DAMAGED, freeFrom, TOO_LARGE } from "./memory.as";
import { nearPixels } from "./tables.as";

/** The numbers of the transforms (3.5) */
const PREDICTION = 0;
const COLORS = 1;
const SUBTRACT_GREEN = 2;
const PALETTE = 3;

const LENGTHS = 24;
const DISTANCES = 40;
/** The codes for lengths of codes, and the bits that find most of them at once */
const PACKED = 19;
const PACKED_BITS = 7;
const TABLE_BITS = 9;
const MAX_BITS = 15;
const BLACK: u32 = 0xff000000;

/** What is known about a prefix code: how many bits its table takes, the table, and for longer codes the rest */
const CODE = 16;
/** A group has one for green and lengths, red, blue, opacity, and distances */
const GROUP = 5 * CODE;

const order = memory.data<u8>([17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
/** The transforms, in the order in which they were made: kind, size of blocks, where their data is, and the width */
const transforms = memory.data(4 * 16, 4);
let transformCount: i32 = 0;

/** What went wrong, or 0 */
let problem: i32 = 0;

/** How many rows of the picture there are before its data ends. The others are transparent */
export let wholeRows: i32 = 0;
export let losslessWidth: i32 = 0;
export let losslessHeight: i32 = 0;

// ─── Bits ────────────────────────────────────────────────────────────────────

let bits: u64 = 0;
let bitCount: i32 = 0;
let position: usize = 0;
let inputEnd: usize = 0;

function startBits(from: usize, to: usize): void {
  bits = 0;
  bitCount = 0;
  position = from;
  inputEnd = to;
}

/** Behind the data there are zeros. `isExhausted()` says whether they were needed. */
function fill(): void {
  if (bitCount <= 32) {
    if (position < inputEnd) {
      bits |= (<u64>load<u32>(position)) << bitCount;
    }

    position += 4;
    bitCount += 32;
  }
}

function read(count: i32): i32 {
  fill();

  const value = <i32>(bits & (((<u64>1) << count) - 1));

  bits >>= count;
  bitCount -= count;

  return value;
}

function isExhausted(): bool {
  return position - (bitCount >> 3) > inputEnd;
}

// ─── Prefix codes (3.7) ──────────────────────────────────────────────────────

/** Large enough for the longest list of symbols, with the largest cache of colors */
const lengths = memory.data(256 + LENGTHS + 2048);
const packedLengths = memory.data(PACKED);
const next = memory.data((MAX_BITS + 2) * 4, 4);

function reversed(code: u32, size: i32): u32 {
  let turned: u32 = 0;

  for (let i = 0; i < size; i++) {
    turned = (turned << 1) | ((code >> i) & 1);
  }

  return turned;
}

/**
 * Make what finds symbols from the lengths of their codes. The first bit of a code is the lowest one.
 *
 * An entry of the table is a symbol, and in its lowest four bits, the length of its code. It is 0xffff if the code is
 * longer than the table says.
 */
function makeCode(code: usize, from: usize, size: i32, tableBits: i32): void {
  let used = 0;
  let longest = 0;
  let last = 0;

  memory.fill(next, 0, (MAX_BITS + 2) * 4);

  for (let symbol = 0; symbol < size; symbol++) {
    const length = load<u8>(from + symbol);

    if (length > 0) {
      const at = next + ((length + 1) << 2);

      store<u32>(at, load<u32>(at) + 1);
      used++;
      last = symbol;
      longest = max(longest, <i32>length);
    }
  }

  // The only symbol takes no bits at all
  const ownBits = used <= 1 ? 0 : min(longest, tableBits);
  const table = allocate((<u64>2) << ownBits);
  // For the codes that are longer: how many there are of each length, and their symbols in order
  const isLong = used > 1 && longest > tableBits;
  const counts = isLong ? allocateZeros((MAX_BITS + 1) * 2) : 1;
  const symbols = isLong ? allocate(<u64>used * 2) : 1;

  if (table === 0 || counts === 0 || symbols === 0) {
    problem = TOO_LARGE;

    return;
  }

  store<i32>(code, ownBits);
  store<usize>(code + 4, table);
  store<usize>(code + 8, counts);
  store<usize>(code + 12, symbols);

  if (used <= 1) {
    store<u16>(table, <u16>(last << 4));

    if (used === 0) {
      problem = DAMAGED;
    }

    return;
  }

  let sum: u32 = 0;
  let place: u32 = 0;

  // The first code of each length, and in the upper half, where its symbols start
  for (let length = 1; length <= MAX_BITS; length++) {
    const count = load<u32>(next + ((length + 1) << 2));

    if (isLong) {
      store<u16>(counts + (length << 1), <u16>count);
    }

    store<u32>(next + (length << 2), sum | (place << 16));
    place += count;
    sum = (sum + count) << 1;

    // More codes than there can be
    if (sum > (<u32>2) << length) {
      problem = DAMAGED;

      return;
    }
  }

  // Fewer codes than there have to be
  if (sum !== 2 << MAX_BITS) {
    problem = DAMAGED;

    return;
  }

  memory.fill(table, 0xff, (<usize>2) << ownBits);

  for (let symbol = 0; symbol < size; symbol++) {
    const length = <i32>load<u8>(from + symbol);

    if (length === 0) {
      continue;
    }

    const at = next + (length << 2);
    const entry = load<u32>(at);

    store<u32>(at, entry + 0x10001);

    if (isLong) {
      store<u16>(symbols + ((entry >> 16) << 1), <u16>symbol);
    }

    if (length <= ownBits) {
      const step = 1 << length;

      for (let i = <i32>reversed(entry & 0xffff, length); i < 1 << ownBits; i += step) {
        store<u16>(table + (i << 1), <u16>((symbol << 4) | length));
      }
    }
  }
}

/** Find a symbol whose code is longer than the table, one bit after the other. */
function readLong(code: usize): i32 {
  const counts = load<usize>(code + 8);
  let first = 0;
  let index = 0;
  let value = 0;

  for (let length = 1; length <= MAX_BITS; length++) {
    value |= <i32>((bits >> (length - 1)) & 1);

    const count = <i32>load<u16>(counts + (length << 1));

    if (value - first < count) {
      bits >>= length;
      bitCount -= length;

      return load<u16>(load<usize>(code + 12) + ((index + value - first) << 1));
    }

    index += count;
    first = (first + count) << 1;
    value <<= 1;
  }

  problem = DAMAGED;

  return 0;
}

/** Read a symbol. There have to be 15 bits. */
function readSymbol(code: usize): i32 {
  const entry = load<u16>(
    load<usize>(code + 4) + ((<usize>(bits & ((1 << load<i32>(code)) - 1))) << 1),
  );

  if (entry === 0xffff) {
    return readLong(code);
  }

  bits >>= entry & 15;
  bitCount -= entry & 15;

  return entry >> 4;
}

const packedCode = memory.data(CODE, 4);

/** Read a prefix code (3.7.2.1). */
function readCode(code: usize, size: i32): void {
  memory.fill(lengths, 0, size);

  if (read(1) !== 0) {
    const hasTwo = read(1) !== 0;
    const first = read(read(1) !== 0 ? 8 : 1);
    const second = hasTwo ? read(8) : first;

    // Browsers ignore a symbol that the code cannot have
    if (first < size) {
      store<u8>(lengths + first, 1);
    }

    if (second < size) {
      store<u8>(lengths + second, 1);
    }

    makeCode(code, lengths, size, TABLE_BITS);

    return;
  }

  const count = 4 + read(4);

  memory.fill(packedLengths, 0, PACKED);

  for (let i = 0; i < count; i++) {
    store<u8>(packedLengths + load<u8>(order + i), <u8>read(3));
  }

  // Not needed anymore after this function
  const start = allocate(0);

  makeCode(packedCode, packedLengths, PACKED, PACKED_BITS);

  let left = read(1) !== 0 ? 2 + read(2 + 2 * read(3)) : size;

  if (left > size) {
    problem = DAMAGED;
  }

  let symbol = 0;
  let previous = 8;

  while (problem === 0 && symbol < size && left > 0) {
    fill();

    const found = readSymbol(packedCode);

    left--;

    if (found < 16) {
      store<u8>(lengths + symbol++, <u8>found);
      previous = found > 0 ? found : previous;
      continue;
    }

    const value = found === 16 ? previous : 0;
    const times = found === 16 ? 3 + read(2) : found === 17 ? 3 + read(3) : 11 + read(7);

    if (symbol + times > size) {
      problem = DAMAGED;
      break;
    }

    memory.fill(lengths + symbol, <u8>value, times);
    symbol += times;
  }

  freeFrom(start);

  if (problem === 0) {
    makeCode(code, lengths, size, TABLE_BITS);
  }
}

// ─── Pixels (3.6) ────────────────────────────────────────────────────────────

/** How many blocks there are for so many pixels */
function blocksFor(size: i32, sizeBits: i32): i32 {
  return (size + (1 << sizeBits) - 1) >> sizeBits;
}

/** A length or a distance from its symbol, with its extra bits (3.6.2.2) */
function readAmount(symbol: i32): i32 {
  if (symbol < 4) {
    return symbol + 1;
  }

  const extra = (symbol - 2) >> 1;

  return ((2 + (symbol & 1)) << extra) + read(extra) + 1;
}

/** How many pixels a distance goes back. The first 120 values are for near pixels, also in the rows above. */
function distanceOf(code: i32, width: i32): i32 {
  if (code > 120) {
    return code - 120;
  }

  const near = nearPixels + ((code - 1) << 1);

  return max(1, <i32>load<i8>(near) + <i32>load<i8>(near + 1) * width);
}

/**
 * Read an image, which can also be the data of a transform.
 *
 * @param isPicture Whether it is the picture itself. Only that one can have several groups of codes
 * @returns Where its pixels are. If something is wrong, `problem` says what
 */
function readImage(width: i32, height: i32, isPicture: bool): usize {
  const total = width * height;
  const pixels = allocate(<u64>total * 4);

  if (pixels === 0) {
    problem = TOO_LARGE;

    return 0;
  }

  // Not needed anymore after this function
  const start = allocate(0);
  const hasCache = read(1) !== 0;
  const cacheBits = hasCache ? read(4) : 0;
  let cache: usize = 0;
  let groupCount = 1;
  let blockBits = 0;
  let blocks: usize = 0;

  if (hasCache && (cacheBits < 1 || cacheBits > 11)) {
    problem = DAMAGED;
  } else if (hasCache) {
    cache = allocateZeros((<u64>4) << cacheBits);
    problem = cache === 0 ? TOO_LARGE : 0;
  }

  if (problem === 0 && isPicture && read(1) !== 0) {
    blockBits = read(3) + 2;

    const count = blocksFor(width, blockBits) * blocksFor(height, blockBits);

    blocks = readImage(blocksFor(width, blockBits), blocksFor(height, blockBits), false);

    for (let i = 0; problem === 0 && i < count; i++) {
      groupCount = max(groupCount, <i32>((load<u32>(blocks + (i << 2)) >> 8) & 0xffff) + 1);
    }
  }

  const groups = problem === 0 ? allocate(<u64>groupCount * GROUP) : 1;

  if (groups === 0) {
    problem = TOO_LARGE;
  }

  for (let i = 0; i < groupCount * 5 && problem === 0; i++) {
    const kind = i % 5;

    readCode(
      groups + i * CODE,
      kind === 0
        ? 256 + LENGTHS + (cacheBits > 0 ? 1 << cacheBits : 0)
        : kind === 4
          ? DISTANCES
          : 256,
    );

    if (isExhausted()) {
      problem = DAMAGED;
    }
  }

  if (problem === 0) {
    const whole = readPixels(pixels, width, total, cache, cacheBits, groups, blocks, blockBits);

    if (isPicture) {
      wholeRows = whole;
    } else if (whole < height) {
      problem = DAMAGED;
    }
  }

  freeFrom(start);

  return pixels;
}

/**
 * Gives how many rows there are before the data ends. A pixel that lacks only its last bits is
 * read with zeros in their place, so an image without its last bits is whole, as in browsers.
 */
function readPixels(
  pixels: usize,
  width: i32,
  total: i32,
  cache: usize,
  cacheBits: i32,
  groups: usize,
  blocks: usize,
  blockBits: i32,
): i32 {
  const end = pixels + ((<usize>total) << 2);
  const cacheShift = 32 - cacheBits;
  const perRow = blocksFor(width, blockBits);
  const mask = blocks === 0 ? -1 : (1 << blockBits) - 1;
  let group = groups;
  let column = 0;
  let row = 0;

  for (let to = pixels; to < end;) {
    if (blocks !== 0 && (column & mask) === 0) {
      const block = (row >> blockBits) * perRow + (column >> blockBits);

      group = groups + ((load<u32>(blocks + (block << 2)) >> 8) & 0xffff) * GROUP;
    }

    if (isExhausted()) {
      return row;
    }

    fill();

    const symbol = readSymbol(group);

    if (symbol < 256) {
      const red = readSymbol(group + CODE);

      fill();

      const blue = readSymbol(group + 2 * CODE);
      const opacity = readSymbol(group + 3 * CODE);
      const pixel = ((<u32>opacity) << 24) | (red << 16) | (symbol << 8) | blue;

      store<u32>(to, pixel);
      to += 4;

      if (cacheBits > 0) {
        store<u32>(cache + (((0x1e35a7bd * pixel) >> cacheShift) << 2), pixel);
      }

      if (++column === width) {
        column = 0;
        row++;
      }
    } else if (symbol < 256 + LENGTHS) {
      const length = readAmount(symbol - 256);

      fill();

      const distance = distanceOf(readAmount(readSymbol(group + 4 * CODE)), width);
      const stop = to + ((<usize>length) << 2);
      const isPossible = (<usize>distance) << 2 <= to - pixels && (<usize>length) << 2 <= end - to;

      // Without its last bits, it can come from a wrong place, or from none
      if (isExhausted() && (!isPossible || stop < end)) {
        return row;
      }

      if (!isPossible) {
        problem = DAMAGED;

        return 0;
      }

      for (const back = (<usize>distance) << 2; to < stop; to += 4) {
        const pixel = load<u32>(to - back);

        store<u32>(to, pixel);

        if (cacheBits > 0) {
          store<u32>(cache + (((0x1e35a7bd * pixel) >> cacheShift) << 2), pixel);
        }
      }

      column += length;

      if (column >= width) {
        row += column / width;
        column %= width;
      }

      // In the middle of a block, whose codes were not looked up yet
      if (blocks !== 0 && to < end) {
        const block = (row >> blockBits) * perRow + (column >> blockBits);

        group = groups + ((load<u32>(blocks + (block << 2)) >> 8) & 0xffff) * GROUP;
      }
    } else {
      const pixel = load<u32>(cache + ((symbol - 256 - LENGTHS) << 2));

      store<u32>(to, pixel);
      to += 4;
      // It is there already, except if the place was still empty
      store<u32>(cache + (((0x1e35a7bd * pixel) >> cacheShift) << 2), pixel);

      if (++column === width) {
        column = 0;
        row++;
      }
    }
  }

  return row;
}

// ─── Transforms (3.5) ────────────────────────────────────────────────────────

/** Add the four parts of two pixels, each for itself. */
function add(one: u32, other: u32): u32 {
  return (
    (((one & 0xff00ff00) + (other & 0xff00ff00)) & 0xff00ff00) |
    (((one & 0x00ff00ff) + (other & 0x00ff00ff)) & 0x00ff00ff)
  );
}

function average(one: u32, other: u32): u32 {
  return (((one ^ other) & 0xfefefefe) >> 1) + (one & other);
}

function part(pixel: u32, shift: i32): i32 {
  return (pixel >> shift) & 255;
}

function clamp(value: i32): u32 {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

function select(left: u32, above: u32, corner: u32): u32 {
  let toLeft = 0;
  let toAbove = 0;

  for (let shift = 0; shift < 32; shift += 8) {
    // The prediction is left + above - corner, so its distance to one is the one of the corner to the other
    toLeft += abs(part(above, shift) - part(corner, shift));
    toAbove += abs(part(left, shift) - part(corner, shift));
  }

  return toLeft < toAbove ? left : above;
}

function predict(mode: i32, at: usize, stride: usize): u32 {
  const left = load<u32>(at - 4);
  const above = load<u32>(at - stride);
  const corner = load<u32>(at - stride - 4);
  // In the last column, this is the first pixel of the same row
  const aboveRight = load<u32>(at - stride + 4);

  switch (mode) {
    case 1:
      return left;
    case 2:
      return above;
    case 3:
      return aboveRight;
    case 4:
      return corner;
    case 5:
      return average(average(left, aboveRight), above);
    case 6:
      return average(left, corner);
    case 7:
      return average(left, above);
    case 8:
      return average(corner, above);
    case 9:
      return average(above, aboveRight);
    case 10:
      return average(average(left, corner), average(above, aboveRight));
    case 11:
      return select(left, above, corner);
    case 12: {
      let result: u32 = 0;

      for (let shift = 0; shift < 32; shift += 8) {
        result |= clamp(part(left, shift) + part(above, shift) - part(corner, shift)) << shift;
      }

      return result;
    }
    case 13: {
      const middle = average(left, above);
      let result: u32 = 0;

      for (let shift = 0; shift < 32; shift += 8) {
        const value = part(middle, shift);

        result |= clamp(value + (value - part(corner, shift)) / 2) << shift;
      }

      return result;
    }
    default:
      return BLACK;
  }
}

function undoPrediction(pixels: usize, width: i32, height: i32, sizeBits: i32, data: usize): void {
  const stride = (<usize>width) << 2;
  const perRow = blocksFor(width, sizeBits);

  store<u32>(pixels, add(load<u32>(pixels), BLACK));

  for (let column = 1; column < width; column++) {
    const at = pixels + (column << 2);

    store<u32>(at, add(load<u32>(at), load<u32>(at - 4)));
  }

  for (let row = 1; row < height; row++) {
    const first = pixels + <usize>row * stride;
    const modes = data + (row >> sizeBits) * perRow * 4;

    store<u32>(first, add(load<u32>(first), load<u32>(first - stride)));

    for (let column = 1; column < width; column++) {
      const at = first + (column << 2);
      const mode = (load<u32>(modes + ((column >> sizeBits) << 2)) >> 8) & 15;

      store<u32>(at, add(load<u32>(at), predict(mode, at, stride)));
    }
  }
}

function delta(factor: u32, color: u32): i32 {
  return (<i32>(<i8>factor) * <i32>(<i8>color)) >> 5;
}

function undoColors(pixels: usize, width: i32, height: i32, sizeBits: i32, data: usize): void {
  const perRow = blocksFor(width, sizeBits);

  for (let row = 0, at = pixels; row < height; row++) {
    const factors = data + (row >> sizeBits) * perRow * 4;

    for (let column = 0; column < width; column++, at += 4) {
      const factor = load<u32>(factors + ((column >> sizeBits) << 2));
      const pixel = load<u32>(at);
      const green = pixel >> 8;
      const red = ((pixel >> 16) + delta(factor, green)) & 255;
      const blue = (pixel + delta(factor >> 8, green) + delta(factor >> 16, red)) & 255;

      store<u32>(at, (pixel & 0xff00ff00) | (red << 16) | blue);
    }
  }
}

function undoSubtractGreen(pixels: usize, total: i32): void {
  for (let at = pixels, end = pixels + ((<usize>total) << 2); at < end; at += 4) {
    const pixel = load<u32>(at);
    const green = (pixel >> 8) & 255;

    store<u32>(at, add(pixel, (green << 16) | green));
  }
}

/** Put the colors in the place of their numbers. With few colors, a pixel has the numbers of several ones. */
function undoPalette(pixels: usize, width: i32, height: i32, sizeBits: i32, data: usize): void {
  const packedWidth = blocksFor(width, sizeBits);
  const bitsEach = 8 >> sizeBits;
  const mask = (1 << bitsEach) - 1;
  const inPixel = (1 << sizeBits) - 1;

  // From the end, because they need more place than before
  for (let row = height - 1; row >= 0; row--) {
    const from = pixels + row * packedWidth * 4;
    const to = pixels + row * width * 4;

    for (let column = width - 1; column >= 0; column--) {
      const packed = load<u32>(from + ((column >> sizeBits) << 2)) >> 8;
      const number = (packed >> ((column & inPixel) * bitsEach)) & mask;

      store<u32>(to + (column << 2), load<u32>(data + (number << 2)));
    }
  }
}

/** Read the transforms. Gives the width of the picture after them, because a palette can make it smaller. */
function readTransforms(width: i32, height: i32): i32 {
  let found = 0;

  transformCount = 0;

  while (problem === 0 && read(1) !== 0) {
    const kind = read(2);
    const at = transforms + transformCount * 16;
    let sizeBits = 0;
    let data: usize = 0;

    // Each can be there only once
    if ((found & (1 << kind)) !== 0) {
      problem = DAMAGED;
      break;
    }

    found |= 1 << kind;

    if (kind === PREDICTION || kind === COLORS) {
      sizeBits = read(3) + 2;
      data = readImage(blocksFor(width, sizeBits), blocksFor(height, sizeBits), false);
    } else if (kind === PALETTE) {
      const size = read(8) + 1;
      const colors = readImage(size, 1, false);

      // Numbers of colors that do not exist are transparent
      data = allocateZeros(256 * 4);

      if (data === 0) {
        problem = TOO_LARGE;
      }

      for (let i = 0, color: u32 = 0; problem === 0 && i < size; i++) {
        color = add(color, load<u32>(colors + (i << 2)));
        store<u32>(data + (i << 2), color);
      }

      sizeBits = size <= 2 ? 3 : size <= 4 ? 2 : size <= 16 ? 1 : 0;
    }

    store<i32>(at, kind);
    store<i32>(at + 4, sizeBits);
    store<usize>(at + 8, data);
    store<i32>(at + 12, width);
    transformCount++;

    if (kind === PALETTE) {
      width = blocksFor(width, sizeBits);
    }
  }

  return width;
}

/**
 * Read a picture without its header.
 *
 * @returns Where its pixels are, or DAMAGED or TOO_LARGE as an address
 */
export function readStream(from: usize, size: usize, width: i32, height: i32): usize {
  problem = 0;
  startBits(from, from + size);

  // The pixels need memory for the whole width, also if a palette has made it smaller
  const packedWidth = readTransforms(width, height);
  const pixels = problem === 0 ? readImage(packedWidth, height, true) : 0;

  if (problem === 0 && allocate(<u64>(width - packedWidth) * height * 4) === 0) {
    problem = TOO_LARGE;
  }

  if (problem !== 0) {
    return <usize>problem;
  }

  for (let i = transformCount - 1; i >= 0; i--) {
    const at = transforms + i * 16;
    const kind = load<i32>(at);
    const sizeBits = load<i32>(at + 4);
    const data = load<usize>(at + 8);
    const own = load<i32>(at + 12);

    if (kind === PREDICTION) {
      undoPrediction(pixels, own, height, sizeBits, data);
    } else if (kind === COLORS) {
      undoColors(pixels, own, height, sizeBits, data);
    } else if (kind === SUBTRACT_GREEN) {
      undoSubtractGreen(pixels, own * height);
    } else {
      undoPalette(pixels, own, height, sizeBits, data);
    }
  }

  if (wholeRows < height) {
    memory.fill(pixels + wholeRows * width * 4, 0, <usize>(height - wholeRows) * width * 4);
  }

  return pixels;
}

/** Read a picture with its header (3.4). Gives the same as `readStream()`. */
export function readLossless(from: usize, size: usize): usize {
  if (size < 5 || load<u8>(from) !== 0x2f) {
    return DAMAGED;
  }

  const header = load<u32>(from + 1);

  losslessWidth = (header & 0x3fff) + 1;
  losslessHeight = ((header >> 14) & 0x3fff) + 1;

  // Behind the size, there is a hint about transparency, and the version of the format
  if (header >> 29 !== 0) {
    return DAMAGED;
  }

  return readStream(from + 5, size - 5, losslessWidth, losslessHeight);
}

/** Put the parts of pixels into the order red, green, blue, opacity. */
export function reorder(pixels: usize, total: i32): void {
  for (let at = pixels, end = pixels + ((<usize>total) << 2); at < end; at += 4) {
    const pixel = load<u32>(at);

    store<u32>(at, (pixel & 0xff00ff00) | ((pixel >> 16) & 255) | ((pixel & 255) << 16));
  }
}
