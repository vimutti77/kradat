/**
 * Deflate compression (RFC 1951) in its zlib wrapping (RFC 1950), for WebAssembly. This is AssemblyScript, which looks
 * like TypeScript, but has types such as `i32` and reads and writes memory: https://www.assemblyscript.org
 *
 * It does the same as `packages/kradat/src/syntax/flate.ts`, which explains how compression works. `deflate()` has to
 * give the same bytes, so a change to one of them is one to both. For damaged data, only `flate.ts` gives the rest.
 *
 * `build.ts` compiles it. In memory, there are the tables, then the data that comes in, and then the data that goes out,
 * which can go on as far as the memory grows.
 */

/** Zeros behind the data, so that eight bytes can be read at once, also at its end */
const PADDING: usize = 64;
/** More than one step of `inflate()` writes: two bytes, a copy, and the rest of its last eight bytes */
const STEP: usize = 512;
/** Addresses have 32 bits */
const MAX_MEMORY: u64 = 0xffff0000;

const DAMAGED: i32 = -1;
/** More comes out than allowed, or more than the memory can have */
const TOO_LARGE: i32 = -2;

const MAX_BITS = 15;
const END_OF_BLOCK = 256;
const LITERALS = 286;
const DISTANCES = 30;
const LENGTHS = 29;
/** Codes for the lengths of the codes */
const PACKED = 19;

// The smallest value and the number of extra bits for each code, and the code for each value
const lengthBase = memory.data(LENGTHS * 2, 8);
const lengthExtra = memory.data(LENGTHS, 8);
const distanceBase = memory.data(DISTANCES * 2, 8);
const distanceExtra = memory.data(DISTANCES, 8);
const lengthCode = memory.data(259, 8);
const distanceCode = memory.data(32769, 8);

/** The order in which the lengths of the length codes are stored (3.2.7) */
const order = memory.data<u8>([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);
const fixedLiterals = memory.data(288, 8);
const fixedDistances = memory.data(DISTANCES, 8);

/** For each length of a code: the next code, and where its symbols go */
const nextCode = memory.data((MAX_BITS + 2) * 4, 8);
const nextPlace = memory.data((MAX_BITS + 2) * 4, 8);

let input: usize = 0;
let output: usize = 0;

// The bits that are read or written next, the lowest ones first
let bits: u64 = 0;
let bitCount: i32 = 0;

/** The extra bits grow by one every `step` codes (3.2.5). */
function makeRanges(base: usize, extra: usize, count: i32, first: i32, step: i32): void {
  for (let code = 0, value = first; code < count; code++) {
    const extraBits = max(0, code / step - 1);

    store<u16>(base + (code << 1), <u16>value);
    store<u8>(extra + code, <u8>extraBits);
    value += 1 << extraBits;
  }
}

function makeCodes(table: usize, size: i32, base: usize, count: i32): void {
  for (let code = 0; code < count; code++) {
    const from = <i32>load<u16>(base + (code << 1));

    memory.fill(table + from, <u8>code, size - from);
  }
}

/** Fills the tables. Has to be called once, before everything else. */
export function start(): void {
  makeRanges(lengthBase, lengthExtra, LENGTHS, 3, 4);
  makeRanges(distanceBase, distanceExtra, DISTANCES, 1, 2);

  // The longest length has a code of its own, without extra bits
  store<u16>(lengthBase + 28 * 2, 258);
  store<u8>(lengthExtra + 28, 0);

  makeCodes(lengthCode, 259, lengthBase, LENGTHS);
  makeCodes(distanceCode, 32769, distanceBase, DISTANCES);

  memory.fill(fixedLiterals, 8, 288);
  memory.fill(fixedLiterals + 144, 9, 112);
  memory.fill(fixedLiterals + 256, 7, 24);
  memory.fill(fixedDistances, 5, DISTANCES);
}

/** Make sure that there is memory up to this address. */
function reserve(end: u64): bool {
  if (end > MAX_MEMORY) {
    return false;
  }

  const missing = <i32>((end + 0xffff) >> 16) - memory.size();

  return missing <= 0 || memory.grow(missing) >= 0;
}

/** Gives the address for so many bytes of data. 0 if there is not enough memory. */
export function place(size: usize): usize {
  input = (__heap_base + 15) & ~15;

  const end = <u64>input + size + PADDING;

  if (!reserve(end + 16)) {
    return 0;
  }

  output = (<usize>end + 15) & ~15;
  memory.fill(input + size, 0, PADDING);

  return input;
}

/** Where the result begins */
export function result(): usize {
  return output;
}

function countUp(counter: usize, index: usize): void {
  const at = counter + (index << 2);

  store<u32>(at, load<u32>(at) + 1);
}

/** The first bit of a code is its lowest in the data. */
function reversed(code: u32, length: i32): u32 {
  let turned: u32 = 0;

  for (let i = 0; i < length; i++) {
    turned = (turned << 1) | (code & 1);
    code >>= 1;
  }

  return turned;
}

// ─── Decompression ───────────────────────────────────────────────────────────

// Codes up to so many bits are found with one look at a table. Few are longer
const LITERAL_BITS = 11;
const DISTANCE_BITS = 9;
const PACKED_BITS = 7;

// What a code stands for: value << 16 | extra bits << 8 | kind << 4 | length of the code. 0 if there is no such code
const LITERAL = 0;
const RANGE = 1;
const END = 2;
const WRONG = 3;

const literalTable = memory.data(4 << LITERAL_BITS, 8);
const distanceTable = memory.data(4 << DISTANCE_BITS, 8);
const packedTable = memory.data(4 << PACKED_BITS, 8);

// How many codes there are of each length, and their symbols in the order of the codes
const literalCounts = memory.data((MAX_BITS + 1) * 4, 8);
const distanceCounts = memory.data((MAX_BITS + 1) * 4, 8);
const packedCounts = memory.data((MAX_BITS + 1) * 4, 8);
const literalSymbols = memory.data(288 * 2, 8);
const distanceSymbols = memory.data(32 * 2, 8);
const packedSymbols = memory.data(PACKED * 2, 8);

/** The lengths of all codes of a block. The last run can be longer than there are codes */
const codeLengths = memory.data(288 + 32, 8);

let position: usize = 0;
let inputEnd: usize = 0;

function rangeOf(code: i32, count: i32, base: usize, extra: usize): u32 {
  return code < count
    ? ((<u32>load<u16>(base + (code << 1))) << 16) |
        ((<u32>load<u8>(extra + code)) << 8) |
        (RANGE << 4)
    : WRONG << 4;
}

/** What a symbol stands for, in the table that it belongs to. */
function meaningOf(table: usize, symbol: i32): u32 {
  if (table === distanceTable) {
    return rangeOf(symbol, DISTANCES, distanceBase, distanceExtra);
  }

  if (table === packedTable || symbol < END_OF_BLOCK) {
    return symbol << 16;
  }

  return symbol === END_OF_BLOCK
    ? END << 4
    : rangeOf(symbol - 257, LENGTHS, lengthBase, lengthExtra);
}

/** Fill the table for some codes, from their lengths (3.2.2). Gives false if two codes begin with the same bits. */
function makeTable(
  table: usize,
  tableBits: i32,
  counts: usize,
  symbols: usize,
  lengths: usize,
  size: i32,
): bool {
  memory.fill(table, 0, 4 << tableBits);
  memory.fill(counts, 0, (MAX_BITS + 1) * 4);

  for (let symbol = 0; symbol < size; symbol++) {
    countUp(counts, load<u8>(lengths + symbol));
  }

  store<u32>(counts, 0);

  let used: u32 = 0;
  let code: u32 = 0;
  let place: u32 = 0;

  for (let length = 1; length <= MAX_BITS; length++) {
    const count = load<u32>(counts + (length << 2));

    // Codes of one length follow those that are a bit shorter
    code = (code + load<u32>(counts + ((length - 1) << 2))) << 1;
    store<u32>(nextCode + (length << 2), code);
    store<u32>(nextPlace + (length << 2), place);
    place += count;
    used += count << (MAX_BITS - length);
  }

  if (used > 1 << MAX_BITS) {
    return false;
  }

  for (let symbol = 0; symbol < size; symbol++) {
    const length = <i32>load<u8>(lengths + symbol);

    if (length === 0) {
      continue;
    }

    const own = load<u32>(nextCode + (length << 2));

    store<u16>(symbols + ((<usize>load<u32>(nextPlace + (length << 2))) << 1), <u16>symbol);
    countUp(nextCode, length);
    countUp(nextPlace, length);

    if (length <= tableBits) {
      const meaning = meaningOf(table, symbol) | length;

      for (let i = reversed(own, length); i < (<u32>1) << tableBits; i += 1 << length) {
        store<u32>(table + ((<usize>i) << 2), meaning);
      }
    }
  }

  return true;
}

/** What the next code stands for if it is too long for the table: bit by bit, with all codes of each length. */
function findLong(table: usize, counts: usize, symbols: usize, next: u64): u32 {
  let code: i32 = 0;
  let first: i32 = 0;
  let place: i32 = 0;

  for (let length = 1; length <= MAX_BITS; length++) {
    const count = load<i32>(counts + (length << 2));

    code |= <i32>(next & 1);
    next >>= 1;

    if (code - first < count) {
      return meaningOf(table, load<u16>(symbols + ((<usize>(place + code - first)) << 1))) | length;
    }

    place += count;
    first = (first + count) << 1;
    code <<= 1;
  }

  return 0;
}

/** Whether more bits were taken than there are */
function isExhausted(): bool {
  return position - (bitCount >> 3) > inputEnd;
}

/**
 * Have at least 56 bits ready. It always reads eight bytes, and goes on by as many as had room. The others come again,
 * at the same place in `bits`.
 */
function fill(): void {
  bits |= load<u64>(position) << bitCount;
  position += (63 - bitCount) >> 3;
  bitCount |= 56;
}

function take(count: i32): i32 {
  fill();

  const value = <i32>(bits & ((1 << count) - 1));

  bits >>= count;
  bitCount -= count;

  return value;
}

/** Read the codes of a block (3.2.7). Gives false if they are damaged. */
function readCodes(): bool {
  const literals = take(5) + 257;
  const distances = take(5) + 1;
  const count = take(4) + 4;
  const all = literals + distances;

  memory.fill(codeLengths, 0, PACKED);

  for (let i = 0; i < count; i++) {
    store<u8>(codeLengths + load<u8>(order + i), <u8>take(3));
  }

  if (!makeTable(packedTable, PACKED_BITS, packedCounts, packedSymbols, codeLengths, PACKED)) {
    return false;
  }

  for (let i = 0; i < all;) {
    fill();

    const meaning = load<u32>(packedTable + ((<usize>(bits & ((1 << PACKED_BITS) - 1))) << 2));
    const symbol = <i32>(meaning >> 16);

    if (meaning === 0 || isExhausted()) {
      return false;
    }

    bits >>= meaning & 15;
    bitCount -= meaning & 15;

    if (symbol < 16) {
      store<u8>(codeLengths + i, <u8>symbol);
      i++;
      continue;
    }

    // 16 repeats the length before, 17 and 18 repeat zero
    const repeated: u8 = symbol === 16 && i > 0 ? load<u8>(codeLengths + i - 1) : 0;
    const times = symbol === 16 ? 3 + take(2) : symbol === 17 ? 3 + take(3) : 11 + take(7);

    memory.fill(codeLengths + i, repeated, min(times, all - i));
    i += times;
  }

  return (
    makeTable(literalTable, LITERAL_BITS, literalCounts, literalSymbols, codeLengths, literals) &&
    makeTable(
      distanceTable,
      DISTANCE_BITS,
      distanceCounts,
      distanceSymbols,
      codeLengths + literals,
      distances,
    )
  );
}

function useFixedCodes(): void {
  makeTable(literalTable, LITERAL_BITS, literalCounts, literalSymbols, fixedLiterals, 288);
  makeTable(
    distanceTable,
    DISTANCE_BITS,
    distanceCounts,
    distanceSymbols,
    fixedDistances,
    DISTANCES,
  );
}

/** Where a step of `readBlock()` can begin at the latest */
function lastStep(): usize {
  return ((<usize>memory.size()) << 16) - STEP;
}

/** Unpack a block with codes. Gives where its data ends, or DAMAGED or TOO_LARGE. */
function readBlock(to: usize, most: u64): usize {
  // Local copies of the state make this loop much faster
  let from = position;
  let next = bits;
  let count = bitCount;
  let last = lastStep();

  while (true) {
    if (to > last) {
      if (to > most || !reserve(min(<u64>to + (to - output), most) + (1 << 16))) {
        return TOO_LARGE;
      }

      last = lastStep();
    }

    // The zeros at the end can be codes too
    if (from > inputEnd + 8) {
      return DAMAGED;
    }

    next |= load<u64>(from) << count;
    from += (63 - count) >> 3;
    count |= 56;

    let meaning = load<u32>(literalTable + ((<usize>(next & ((1 << LITERAL_BITS) - 1))) << 2));

    // Most often, several literals follow each other
    for (let i = 0; i < 2 && meaning !== 0 && (meaning & 0xf0) === LITERAL << 4; i++) {
      next >>= meaning & 15;
      count -= meaning & 15;
      store<u8>(to++, <u8>(meaning >> 16));
      meaning = load<u32>(literalTable + ((<usize>(next & ((1 << LITERAL_BITS) - 1))) << 2));
    }

    // With the bits that are left, this could be the longest code and all of its extra bits
    if (meaning === 0) {
      meaning = findLong(literalTable, literalCounts, literalSymbols, next);

      if (meaning === 0) {
        return DAMAGED;
      }
    }

    next >>= meaning & 15;
    count -= meaning & 15;

    const kind = (meaning >> 4) & 15;

    if (kind === LITERAL) {
      store<u8>(to++, <u8>(meaning >> 16));
      continue;
    }

    if (kind === END) {
      break;
    }

    if (kind === WRONG) {
      return DAMAGED;
    }

    let extra = (meaning >> 8) & 255;
    const length = <usize>(meaning >> 16) + <usize>(next & ((1 << extra) - 1));

    next >>= extra;
    count -= extra;
    next |= load<u64>(from) << count;
    from += (63 - count) >> 3;
    count |= 56;
    meaning = load<u32>(distanceTable + ((<usize>(next & ((1 << DISTANCE_BITS) - 1))) << 2));

    if (meaning === 0) {
      meaning = findLong(distanceTable, distanceCounts, distanceSymbols, next);
    }

    // Also if there is no such code
    if (((meaning >> 4) & 15) !== RANGE) {
      return DAMAGED;
    }

    next >>= meaning & 15;
    count -= meaning & 15;
    extra = (meaning >> 8) & 255;

    const distance = <usize>(meaning >> 16) + <usize>(next & ((1 << extra) - 1));

    next >>= extra;
    count -= extra;

    if (distance > to - output) {
      return DAMAGED;
    }

    copy(to, distance, length);
    to += length;
  }

  position = from;
  bits = next;
  bitCount = count;

  return isExhausted() ? <usize>DAMAGED : to;
}

/** Repeat what was `distance` bytes before. It can overlap itself. */
function copy(to: usize, distance: usize, length: usize): void {
  const end = to + length;

  if (distance >= 8) {
    // Up to seven bytes too many, which the next ones overwrite
    for (; to < end; to += 8) {
      store<u64>(to, load<u64>(to - distance));
    }
  } else if (distance === 1) {
    memory.fill(to, load<u8>(to - 1), length);
  } else {
    for (; to < end; to++) {
      store<u8>(to, load<u8>(to - distance));
    }
  }
}

/** Unpack a block without compression (3.2.4). Gives where its data ends, or DAMAGED or TOO_LARGE. */
function readStored(to: usize, most: u64): usize {
  // Starts at the next whole byte
  const start = position - (bitCount >> 3);
  const size = <usize>load<u16>(start);

  if ((size ^ load<u16>(start + 2)) !== 0xffff || start + 4 + size > inputEnd) {
    return DAMAGED;
  }

  if (<u64>to + size > most || !reserve(<u64>to + size + (1 << 16))) {
    return TOO_LARGE;
  }

  memory.copy(to, start + 4, size);
  position = start + 4 + size;
  bits = 0;
  bitCount = 0;

  return to + size;
}

/**
 * Decompress what is at the address that `place()` has given. Gives how many bytes come out, or DAMAGED or TOO_LARGE.
 * It does not look at the checksum, as `flate.ts` does not either: many files have a wrong one.
 *
 * @param limit How many bytes can come out
 */
export function inflate(size: usize, limit: u32): i32 {
  const header = ((<u32>load<u8>(input)) << 8) | load<u8>(input + 1);

  if (size < 2 || ((header >> 8) & 15) !== 8 || header % 31 !== 0) {
    return DAMAGED;
  }

  const most = <u64>output + limit;
  let to = output;
  let isLast = false;

  position = input + 2;
  inputEnd = input + size;
  bits = 0;
  bitCount = 0;

  while (!isLast) {
    isLast = take(1) === 1;

    const kind = take(2);

    if (kind === 3) {
      return DAMAGED;
    }

    if (kind === 1) {
      useFixedCodes();
    } else if (kind === 2 && !readCodes()) {
      return DAMAGED;
    }

    const end = kind === 0 ? readStored(to, most) : readBlock(to, most);

    if (<i32>end === DAMAGED || <i32>end === TOO_LARGE) {
      return <i32>end;
    }

    to = end;

    if (to > most) {
      return TOO_LARGE;
    }
  }

  return <i32>(to - output);
}

// ─── Compression ─────────────────────────────────────────────────────────────

// For what they are, see `flate.ts`. With other numbers, the bytes would not be the same
const WINDOW_BITS = 15;
const WINDOW = 1 << WINDOW_BITS;
const MIN_MATCH = 3;
const MAX_MATCH = 258;
const HASH_SIZE = 4;
const HASH_BITS = 16;
const NEAR_BITS = 13;
const SMALL: usize = 1 << 17;
const SMALL_CHAIN = 64;
const LARGE_CHAIN = 12;
const GOOD_MATCH = 64;
const LONG_MATCH = 32;
const FAIR_MATCH = 8;
const EDGE = 16;
const BLOCK_SIZE = 1 << 15;
const BLOCK_BYTES: usize = 1 << 17;
const FAIR_SIZE = 1024;
const SAMPLE = 1 << 15;
const SHORT_RUN = 4;
const SHARED = 8;
const USUAL_LITERAL = 8 << 4;
const USUAL_MATCH = 12 << 4;
const ENOUGH: u32 = 64;

/** The latest place of each hash, and the one before each place. Both plus one */
const head = memory.data(4 << HASH_BITS, 16);
const previous = memory.data(4 << WINDOW_BITS, 16);
/** The latest place of each hash of three bytes, plus one */
const near = memory.data(4 << NEAR_BITS, 16);
/** A literal, or length << 16 | distance */
const tokens = memory.data(4 * BLOCK_SIZE, 16);

// How often each symbol occurs, the length of its code, and the code
const literalUses = memory.data(LITERALS * 4, 8);
const distanceUses = memory.data(DISTANCES * 4, 8);
const packedUses = memory.data(PACKED * 4, 8);
const literalLengths = memory.data(LITERALS, 8);
const distanceLengths = memory.data(DISTANCES, 8);
const packedLengths = memory.data(PACKED, 8);
const literalCodes = memory.data(288 * 2, 8);
const distanceCodes = memory.data(DISTANCES * 2, 8);
const packedCodes = memory.data(PACKED * 2, 8);
/** The lengths with runs shortened: extra bits << 16 | their value << 8 | symbol */
const packed = memory.data((LITERALS + DISTANCES) * 4, 8);

// For finding the best lengths of codes
const sorted = memory.data(LITERALS * 4, 8);
const weights = memory.data(LITERALS * 2 * 4, 8);
const parents = memory.data(LITERALS * 2 * 4, 8);
const depths = memory.data(LITERALS * 2 * 4, 8);
const leavesAt = memory.data((MAX_BITS + 1) * 4, 8);

let tokenCount: i32 = 0;
/** Where the block starts in the data */
let blockStart: usize = 0;
/** Where the next bytes are written */
let end: usize = 0;
let windowMask: i32 = 0;
let hashShift: i32 = 0;
let nearShift: i32 = 0;
let maxChain: i32 = 0;
/** What `remember()` found in `near`, or -1 */
let nearest: i32 = 0;

// In 1/16 of a bit
let literalCost: i32 = 0;
let matchCost: i32 = 0;
/** The longest match that saves nothing, however near it is */
let uselessMatch: i32 = 0;

function get(list: usize, index: i32): u32 {
  return load<u32>(list + (index << 2));
}

function set(list: usize, index: i32, value: u32): void {
  store<u32>(list + (index << 2), value);
}

/** Write up to 32 bits. `deflate()` has made room for all of them. */
function put(value: u32, count: i32): void {
  bits |= (<u64>value) << bitCount;
  bitCount += count;
  store<u64>(end, bits);
  end += bitCount >> 3;
  bits >>= bitCount & ~7;
  bitCount &= 7;
}

/** Go on at a whole byte. */
function align(): void {
  if (bitCount > 0) {
    put(0, 8 - bitCount);
  }
}

/** Sort the symbols that occur by how often they do. Gives how many there are. */
function sortSymbols(uses: usize, size: i32): i32 {
  let count = 0;

  for (let symbol = 0; symbol < size; symbol++) {
    const times = get(uses, symbol);

    if (times === 0) {
      continue;
    }

    // Both in one number. A block has at most 2^15 tokens, so they fit
    const item = times * 512 + symbol;
    let at = count++;

    for (; at > 0 && get(sorted, at - 1) > item; at--) {
      set(sorted, at, get(sorted, at - 1));
    }

    set(sorted, at, item);
  }

  return count;
}

/** Find the lengths of the best codes for symbols that occur this often, none above `maxLength`. */
function findLengths(uses: usize, size: i32, maxLength: i32, lengths: usize): void {
  const count = sortSymbols(uses, size);

  memory.fill(lengths, 0, size);

  if (count < 2) {
    // A decoder wants at least one code
    store<u8>(lengths + (count === 0 ? 0 : <usize>get(sorted, 0) % 512), 1);

    return;
  }

  // Join the two rarest nodes until one is left. New nodes come in ascending order,
  // so the rarest is always the next leaf or the next joined node
  const nodes = count * 2 - 1;
  let leaf = 0;
  let joined = count;

  for (let i = 0; i < count; i++) {
    set(weights, i, get(sorted, i) >> 9);
  }

  for (let node = count; node < nodes; node++) {
    let weight: u32 = 0;

    for (let child = 0; child < 2; child++) {
      const isLeaf = joined >= node || (leaf < count && get(weights, leaf) <= get(weights, joined));
      const rarest = isLeaf ? leaf++ : joined++;

      set(parents, rarest, node);
      weight += get(weights, rarest);
    }

    set(weights, node, weight);
  }

  // Count the leaves at each depth
  memory.fill(leavesAt, 0, (MAX_BITS + 1) * 4);
  set(depths, nodes - 1, 0);

  for (let node = nodes - 2; node >= 0; node--) {
    const depth = <i32>get(depths, get(parents, node)) + 1;

    set(depths, node, depth);

    if (node < count) {
      countUp(leavesAt, min(depth, maxLength));
    }
  }

  // Codes that were cut to maxLength take more room than there is. Move a leaf
  // down to make room for them, until all fit
  let room: i32 = 1 << maxLength;

  for (let length = 1; length <= maxLength; length++) {
    room -= (<i32>get(leavesAt, length)) << (maxLength - length);
  }

  for (; room < 0; room++) {
    let length = maxLength - 1;

    while (get(leavesAt, length) === 0) {
      length--;
    }

    set(leavesAt, length, get(leavesAt, length) - 1);
    set(leavesAt, length + 1, get(leavesAt, length + 1) + 2);
    set(leavesAt, maxLength, get(leavesAt, maxLength) - 1);
  }

  // The rarest symbols get the longest codes
  for (let length = maxLength, i = 0; length > 0; length--) {
    for (let left = get(leavesAt, length); left > 0; left--) {
      store<u8>(lengths + (<usize>get(sorted, i++) % 512), <u8>length);
    }
  }
}

/** The code of every symbol, from the lengths of the codes (3.2.2). */
function findCodes(lengths: usize, size: i32, codes: usize): void {
  memory.fill(nextCode, 0, (MAX_BITS + 2) * 4);

  for (let symbol = 0; symbol < size; symbol++) {
    const length = load<u8>(lengths + symbol);

    if (length > 0) {
      countUp(nextCode, length + 1);
    }
  }

  for (let length = 1; length <= MAX_BITS; length++) {
    set(nextCode, length, (get(nextCode, length - 1) + get(nextCode, length)) << 1);
  }

  for (let symbol = 0; symbol < size; symbol++) {
    const length = load<u8>(lengths + symbol);

    if (length > 0) {
      store<u16>(codes + (symbol << 1), <u16>reversed(get(nextCode, length), length));
      countUp(nextCode, length);
    }
  }
}

/** Append lengths of codes as symbols of the length code, with runs shortened (3.2.7). Gives how many there are. */
function packLengths(lengths: usize, size: i32, count: i32): i32 {
  for (let i = 0; i < size;) {
    const length = load<u8>(lengths + i);
    let run = 1;

    while (run < 138 && i + run < size && load<u8>(lengths + i + run) === length) {
      run++;
    }

    if (length === 0 && run >= 11) {
      set(packed, count++, (7 << 16) | ((run - 11) << 8) | 18);
    } else if (length === 0 && run >= 3) {
      set(packed, count++, (3 << 16) | ((run - 3) << 8) | 17);
    } else if (run >= 4) {
      run = min(run, 7);
      set(packed, count++, length);
      set(packed, count++, (2 << 16) | ((run - 4) << 8) | 16);
    } else {
      run = 1;
      set(packed, count++, length);
    }

    i += run;
  }

  return count;
}

function lastUsed(lengths: usize, size: i32, atLeast: i32): i32 {
  while (size > atLeast && load<u8>(lengths + size - 1) === 0) {
    size--;
  }

  return size;
}

/** How many bits the tokens of the block take with these codes */
function sizeWith(literals: usize, distances: usize): u32 {
  let size: u32 = 0;

  for (let symbol = 0; symbol < LITERALS; symbol++) {
    const extra = symbol > 256 ? <u32>load<u8>(lengthExtra + symbol - 257) : 0;

    size += get(literalUses, symbol) * (load<u8>(literals + symbol) + extra);
  }

  for (let symbol = 0; symbol < DISTANCES; symbol++) {
    const extra = <u32>load<u8>(distanceExtra + symbol);

    size += get(distanceUses, symbol) * (load<u8>(distances + symbol) + extra);
  }

  return size;
}

/** Write a code and its extra bits at once. */
function putValue(
  value: u32,
  code: i32,
  base: usize,
  extra: usize,
  codeAt: usize,
  length: i32,
): void {
  const more = value - load<u16>(base + (code << 1));

  put(load<u16>(codeAt) | (more << length), length + load<u8>(extra + code));
}

function writeTokens(literals: usize, literalSize: i32, distances: usize): void {
  findCodes(literals, literalSize, literalCodes);
  findCodes(distances, DISTANCES, distanceCodes);

  for (let i = 0; i < tokenCount; i++) {
    const token = get(tokens, i);

    if (token < 256) {
      put(load<u16>(literalCodes + (token << 1)), load<u8>(literals + token));
      continue;
    }

    const length = token >> 16;
    const distance = token & 0xffff;
    const forLength = <i32>load<u8>(lengthCode + length);
    const forDistance = <i32>load<u8>(distanceCode + distance);
    const symbol = 257 + forLength;

    putValue(
      length,
      forLength,
      lengthBase,
      lengthExtra,
      literalCodes + (symbol << 1),
      load<u8>(literals + symbol),
    );
    putValue(
      distance,
      forDistance,
      distanceBase,
      distanceExtra,
      distanceCodes + (forDistance << 1),
      load<u8>(distances + forDistance),
    );
  }

  put(load<u16>(literalCodes + (END_OF_BLOCK << 1)), load<u8>(literals + END_OF_BLOCK));
}

function writeStored(to: usize, isLast: bool): void {
  let from = blockStart;

  // Also without any data, because the last block has to be there
  do {
    const size = min<usize>(to - from, 0xffff);

    put(isLast && from + 0xffff >= to ? 1 : 0, 3);
    align();
    put((<u32>size) | (((<u32>size) ^ 0xffff) << 16), 32);
    memory.copy(end, from, size);
    end += size;
    from += 0xffff;
  } while (from < to);
}

/** Write a block, in whichever of the three ways is shortest. */
function writeBlock(to: usize, isLast: bool): void {
  set(literalUses, END_OF_BLOCK, 1);
  findLengths(literalUses, LITERALS, MAX_BITS, literalLengths);
  findLengths(distanceUses, DISTANCES, MAX_BITS, distanceLengths);

  const literalsUsed = lastUsed(literalLengths, LITERALS, 257);
  const distancesUsed = lastUsed(distanceLengths, DISTANCES, 1);
  const count = packLengths(
    distanceLengths,
    distancesUsed,
    packLengths(literalLengths, literalsUsed, 0),
  );

  memory.fill(packedUses, 0, PACKED * 4);

  for (let i = 0; i < count; i++) {
    countUp(packedUses, get(packed, i) & 255);
  }

  findLengths(packedUses, PACKED, 7, packedLengths);

  let packedUsed = PACKED;

  while (packedUsed > 4 && load<u8>(packedLengths + load<u8>(order + packedUsed - 1)) === 0) {
    packedUsed--;
  }

  const fixed = sizeWith(fixedLiterals, fixedDistances);
  let dynamic: u32 = 14 + packedUsed * 3 + sizeWith(literalLengths, distanceLengths);

  for (let i = 0; i < count; i++) {
    const item = get(packed, i);

    dynamic += load<u8>(packedLengths + (item & 255)) + (item >> 16);
  }

  if ((<u64>to - blockStart) * 8 + 40 < min(fixed, dynamic)) {
    writeStored(to, isLast);
  } else {
    put(isLast ? 1 : 0, 1);

    if (fixed <= dynamic) {
      put(1, 2);
      writeTokens(fixedLiterals, 288, fixedDistances);
    } else {
      findCodes(packedLengths, PACKED, packedCodes);
      put(2, 2);
      put(literalsUsed - 257, 5);
      put(distancesUsed - 1, 5);
      put(packedUsed - 4, 4);

      for (let i = 0; i < packedUsed; i++) {
        put(load<u8>(packedLengths + load<u8>(order + i)), 3);
      }

      for (let i = 0; i < count; i++) {
        const item = get(packed, i);
        const symbol = item & 255;

        put(load<u16>(packedCodes + (symbol << 1)), load<u8>(packedLengths + symbol));
        put((item >> 8) & 255, item >> 16);
      }

      writeTokens(literalLengths, LITERALS, distanceLengths);
    }
  }
}

/** About the logarithm to the base 2, in 1/16. Between the powers of two, it is a straight line */
function log2(value: u32): i32 {
  const whole = 31 - clz(value);

  return (whole << 4) + <i32>((value << 4) >> whole) - 16;
}

/** How many bits a literal takes, going by the next bytes alone: their entropy */
function guessLiteralCost(from: usize, to: usize): i32 {
  // Counted where `add()` does it later
  let counted: u32 = 0;
  let run = 0;
  let last = -1;

  for (const stop = min(from + SAMPLE, to); from < stop; from++) {
    const byte = <i32>load<u8>(from);

    run = byte === last ? run + 1 : 0;
    last = byte;

    if (run < SHORT_RUN) {
      countUp(literalUses, byte);
      counted++;
    }
  }

  if (counted === 0) {
    return USUAL_LITERAL;
  }

  const all = log2(counted);
  let bits: u32 = 0;

  for (let byte = 0; byte < 256; byte++) {
    const uses = get(literalUses, byte);

    if (uses > 0) {
      bits += uses * (all - log2(uses));
    }
  }

  memory.fill(literalUses, 0, 256 * 4);

  return max(<i32>(bits / counted) + SHARED, 1 << 4);
}

/** Find out what literals and matches will take in the block that starts here. */
function setCosts(from: usize, to: usize, isFirst: bool): void {
  const guess = guessLiteralCost(from, to);

  if (isFirst) {
    literalCost = guess;
    matchCost = USUAL_MATCH;
  } else {
    literalCost = (guess + literalCost) >> 1;
  }

  uselessMatch = min(matchCost / literalCost, FAIR_MATCH * 2);
}

/** Take the costs of the block that was just written, for the next one. */
function learnCosts(): void {
  let literals: u32 = 0;
  let literalBits: u32 = 0;
  let matches: u32 = 0;
  let matchBits: u32 = 0;

  for (let byte = 0; byte < 256; byte++) {
    literals += get(literalUses, byte);
    literalBits += get(literalUses, byte) * load<u8>(literalLengths + byte);
  }

  for (let code = 0; code < LENGTHS; code++) {
    const uses = get(literalUses, 257 + code);

    matches += uses;
    matchBits += uses * (<u32>load<u8>(literalLengths + 257 + code) + load<u8>(lengthExtra + code));
  }

  for (let code = 0; code < DISTANCES; code++) {
    matchBits += get(distanceUses, code) * load<u8>(distanceLengths + code);
  }

  literalCost = literals > ENOUGH ? <i32>((literalBits << 4) / literals) : USUAL_LITERAL;
  matchCost = matches > ENOUGH ? <i32>((matchBits << 4) / matches) : USUAL_MATCH;
}

function startBlock(from: usize): void {
  blockStart = from;
  tokenCount = 0;
  memory.fill(literalUses, 0, LITERALS * 4);
  memory.fill(distanceUses, 0, DISTANCES * 4);
}

/**
 * @param to Where the data behind this token starts
 * @param all Where all of the data ends
 */
function add(token: u32, to: usize, all: usize): void {
  set(tokens, tokenCount++, token);

  if (token < 256) {
    countUp(literalUses, token);
  } else {
    countUp(literalUses, 257 + load<u8>(lengthCode + (token >> 16)));
    countUp(distanceUses, load<u8>(distanceCode + (token & 0xffff)));
  }

  if (tokenCount === BLOCK_SIZE || (to - blockStart >= BLOCK_BYTES && tokenCount >= FAIR_SIZE)) {
    writeBlock(to, false);
    learnCosts();
    startBlock(to);
    setCosts(to, all, false);
  }
}

/** Gives the latest place with the same hash, or -1. */
function remember(at: i32): i32 {
  const next = load<u32>(input + at);
  const hash = (next * 0x9e3779b1) >> hashShift;
  const nearHash = ((next << 8) * 0x9e3779b1) >> nearShift;
  const candidate = get(head, hash);

  nearest = get(near, nearHash) - 1;
  set(near, nearHash, at + 1);
  set(previous, at & windowMask, candidate);
  set(head, hash, at + 1);

  return candidate - 1;
}

/** How many bytes are the same, up to `longest`. */
function matchLength(one: usize, other: usize, longest: i32): i32 {
  for (let length = 0; length < longest; length += 8) {
    const difference = load<u64>(one + length) ^ load<u64>(other + length);

    if (difference !== 0) {
      return min(length + <i32>(ctz(difference) >> 3), longest);
    }
  }

  return longest;
}

/** How many bits a match saves, compared with literals. In 1/16 of a bit */
function savingOf(length: i32, distance: i32): i32 {
  const extra = <i32>load<u8>(distanceExtra + load<u8>(distanceCode + distance));

  return length * literalCost - matchCost - (extra << 4);
}

/** Look for a match that is longer and saves more than `other`, which can be 0. Gives length << 16 | distance, or 0. */
function findMatch(at: i32, candidate: i32, other: u32, size: i32): u32 {
  const longest = min(MAX_MATCH, size - at);
  const first = max(0, at - WINDOW);
  const here = input + at;
  // The next one has to be longer than this, but it is not always that of the best
  let tried = <i32>(other >> 16);
  let chain = tried < FAIR_MATCH ? maxChain : maxChain >> 2;
  let bestSaving = 0;
  let best: u32 = 0;

  if (other !== 0) {
    bestSaving = savingOf(tried, other & 0xffff);
  } else {
    // Zeros follow the data, so four bytes are there
    if (nearest >= first && (load<u32>(input + nearest) ^ load<u32>(here)) << 8 === 0) {
      bestSaving = savingOf(MIN_MATCH, at - nearest);

      if (bestSaving > 0) {
        best = (MIN_MATCH << 16) | (at - nearest);
      } else {
        bestSaving = 0;
      }
    }

    tried = max(MIN_MATCH, uselessMatch);
  }

  if (tried >= longest) {
    return best;
  }

  // What a longer match has at its end. Most places are no better, and nearly all of those differ here
  let ending = load<u32>(here + tried - 3);

  for (let place = candidate; chain > 0 && place >= first; chain--) {
    const there = input + place;

    if (load<u32>(there + tried - 3) === ending) {
      const length = matchLength(there, here, longest);

      if (length > tried) {
        const saving = savingOf(length, at - place);

        if (saving > bestSaving) {
          bestSaving = saving;
          best = (length << 16) | (at - place);
        }

        if (length >= GOOD_MATCH || length === longest) {
          break;
        }

        // All other places are farther away, so with this length, they save no more
        tried = length;
        ending = load<u32>(here + length - 3);
      }
    }

    const next = <i32>get(previous, place & windowMask) - 1;

    // Overwritten by a later place
    if (next >= place) {
      break;
    }

    place = next;
  }

  return best;
}

/** Divide the data into literals and matches, and write them. */
function writeAll(size: i32): void {
  const last = size - HASH_SIZE;
  const all = input + size;
  let at = 0;
  let match: u32 = 0;

  while (at < size) {
    if (match === 0 && at <= last) {
      match = findMatch(at, remember(at), 0, size);
    }

    if (match === 0) {
      add(load<u8>(input + at), input + at + 1, all);
      at++;
      continue;
    }

    const length = <i32>(match >> 16);

    // If a longer match starts at the next byte, that one is better
    if (length < LONG_MATCH && at + 1 <= last) {
      const better = findMatch(at + 1, remember(at + 1), match, size);

      if (better !== 0) {
        add(load<u8>(input + at), input + at + 1, all);
        at++;
        match = better;
        continue;
      }
    }

    add(match, input + at + length, all);

    const stop = min(at + length, last + 1);
    // The next byte was looked at already, but not if the match is long
    let i = at + (length < LONG_MATCH ? 2 : 1);

    // What is in the middle of a long match is there once more, where the match leads to. But if the match repeats
    // itself, the last of these is the nearest one for what comes next
    const distance = <i32>(match & 0xffff);
    const tail = distance < length ? max(distance, EDGE) : EDGE;

    if (length > EDGE + tail) {
      for (const pause = at + EDGE; i < pause; i++) {
        remember(i);
      }

      i = at + length - tail;
    }

    for (; i < stop; i++) {
      remember(i);
    }

    at += length;
    match = 0;
  }

  writeBlock(all, true);
  align();
}

/** Every other byte of eight */
const EVEN_BYTES: u64 = ((<u64>0x00ff00ff) << 32) | 0x00ff00ff;

function adler32(size: usize): u32 {
  const to = input + size;
  let a: u32 = 1;
  let b: u32 = 0;
  let at = input;

  while (at < to) {
    // The most bytes that cannot overflow 32 bits
    const stop = min(at + 5552, to);

    // Eight at once, as four numbers of 16 bits twice. A product has the sum of all four in its highest bits
    for (; at + 8 <= stop; at += 8) {
      const bytes = load<u64>(at);
      const even = bytes & EVEN_BYTES;
      const odd = (bytes >> 8) & EVEN_BYTES;

      // The first byte is in the next eight sums, the second one in seven...
      b += (a << 3) + <u32>((even * 0x0008000600040002 + odd * 0x0007000500030001) >> 48);
      a += <u32>(((even + odd) * 0x0001000100010001) >> 48);
    }

    for (; at < stop; at++) {
      a += load<u8>(at);
      b += a;
    }

    a %= 65521;
    b %= 65521;
  }

  return (b << 16) | a;
}

/**
 * Compress what is at the address that `place()` has given to zlib data. Gives how many bytes that are, or TOO_LARGE if
 * there is not enough memory.
 */
export function deflate(size: usize): i32 {
  // Blocks without compression are the largest ones. Each has five more bytes, and at least 2^15 of data
  if (!reserve(<u64>output + size + (size >> 12) + 1024)) {
    return TOO_LARGE;
  }

  // Clearing large tables would take longer than compressing a small stream
  const sizeBits = min(32 - clz(<u32>size), WINDOW_BITS);
  const hashBits = min(sizeBits + 2, HASH_BITS);
  const nearBits = min(sizeBits + 2, NEAR_BITS);

  maxChain = size > SMALL ? LARGE_CHAIN : SMALL_CHAIN;
  windowMask = (1 << sizeBits) - 1;
  hashShift = 32 - hashBits;
  nearShift = 32 - nearBits;
  memory.fill(near, 0, 4 << nearBits);
  memory.fill(head, 0, 4 << hashBits);
  memory.fill(previous, 0, 4 << sizeBits);

  bits = 0;
  bitCount = 0;
  end = output;
  put(0x9c78, 16);
  startBlock(input);
  setCosts(input, input + size, true);
  writeAll(<i32>size);
  put(bswap(adler32(size)), 32);

  return <i32>(end - output);
}
