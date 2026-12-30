/** Unpacks Brotli (RFC 7932). For browsers, which cannot do that without waiting for the result. */

import { damaged } from "./errors";
import { BitReader, type PrefixCode, readPrefixCode } from "./prefix-code";
import { wordOf } from "./words";

/** The smallest value and the number of extra bits, for each code of a length */
interface Ranges {
  base: Int32Array;
  extra: Uint8Array;
}

function makeRanges(first: number, ...extra: number[]): Ranges {
  const base = new Int32Array(extra.length).fill(first);

  for (let code = 1; code < extra.length; code++) {
    base[code] = base[code - 1] + (1 << extra[code - 1]);
  }

  return { base, extra: Uint8Array.from(extra) };
}

/** How many new bytes there are, and how many are copied (5) */
const INSERTS = /* @__PURE__ */ (() =>
  makeRanges(0, ...[0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 12, 14, 24]))();
const COPIES = /* @__PURE__ */ (() =>
  makeRanges(2, ...[0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 24]))();
/** How long blocks are (6) */
const BLOCKS = /* @__PURE__ */ (() =>
  makeRanges(
    1,
    ...[2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 24],
  ))();

/** Codes for both lengths have 64 numbers for each of these pairs of first codes */
const COMMANDS = /* @__PURE__ */ (() => [
  ...[[0, 0] as const, [0, 8] as const, [0, 0] as const, [0, 8] as const, [8, 0] as const],
  ...[[8, 8] as const, [0, 16] as const, [16, 0] as const, [8, 16] as const],
  ...[[16, 8] as const, [16, 16] as const],
])();
/** The first ones go without a distance. It is the last one again then */
const WITHOUT_DISTANCE = 128;

/** What distances with a short code add to the last one, or to the one before it (4) */
const NEAR_LAST = [-1, 1, -2, 2, -3, 3];
const SHORT_DISTANCES = 16;

/**
 * Which code a byte has depends on the two before it, in four ways (7.1). For each of them, there are 256 values for
 * the last byte, and then for the one before it. Only the tests need them outside of here.
 */
export const CONTEXTS = /* @__PURE__ */ makeContexts();

function makeContexts(): Uint8Array {
  // Letters, digits and signs in ASCII, in fourths
  const signs =
    "00000000011001000000000000000000" +
    "2343353467338393bbbbbbbbbb886a73" +
    "3cdddcdddcdddddcdddddcddddd63733" +
    "3efffefffefffffefffffefffff63730";
  const kindOf = (byte: number): number => {
    const char = String.fromCharCode(byte);

    if (byte >= 0x80) {
      return byte >= 0xe0 ? 2 : 0;
    }

    return /[a-z]/.test(char) ? 3 : /[A-Z0-9]/.test(char) ? 2 : /[!-~]/.test(char) ? 1 : 0;
  };
  /** As if it was a number with a sign, how large it is */
  const sizeOf = (byte: number): number =>
    [1, 16, 64, 128, 192, 240, 255].filter(start => byte >= start).length;
  const table = new Uint8Array(4 * 512);

  for (let byte = 0; byte < 256; byte++) {
    table[byte] = byte & 0x3f;
    table[512 + byte] = byte >> 2;
    table[1024 + byte] =
      byte < 0x80 ? Number.parseInt(signs[byte], 16) * 4 : (byte & 1) + (byte >= 0xc0 ? 2 : 0);
    table[1024 + 256 + byte] = kindOf(byte);
    table[1536 + byte] = sizeOf(byte) << 3;
    table[1536 + 256 + byte] = sizeOf(byte);
  }

  return table;
}

/**
 * Unpack data that has this many bytes then.
 *
 * @throws If it has more or less of them, or is damaged
 */
export function unpackBrotli(data: Uint8Array, size: number): Uint8Array<ArrayBuffer> {
  const reader = new BitReader(data);
  const output = { bytes: new Uint8Array(size), length: 0 };
  const history: History = {
    window: (1 << readWindowBits(reader)) - 16,
    distances: Int32Array.of(16, 15, 11, 4),
    count: 4,
  };
  let isLast = false;

  while (!isLast) {
    isLast = reader.take(1) === 1;

    if (isLast && reader.take(1) === 1) {
      break;
    }

    const digits = reader.take(2) + 4;

    if (digits === 7) {
      skipMetadata(reader);
      continue;
    }

    const count = reader.take(digits * 4) + 1;

    if (output.length + count > size) {
      throw damaged("has more data than it says");
    }

    if (!isLast && reader.take(1) === 1) {
      output.bytes.set(reader.bytes(count), output.length);
      output.length += count;
    } else {
      unpackBlock(reader, output, count, history);
    }
  }

  reader.checkEnd();

  if (output.length !== size) {
    throw damaged("has less data than it says");
  }

  return output.bytes;
}

interface Output {
  bytes: Uint8Array<ArrayBuffer>;
  length: number;
}

/** What stays the same from one block to the next */
interface History {
  /** How far back bytes can be copied from */
  window: number;
  /** The last four distances. The newest one is before the count */
  distances: Int32Array;
  count: number;
}

/** How large the window is, in bits (9.1) */
function readWindowBits(reader: BitReader): number {
  if (reader.take(1) === 0) {
    return 16;
  }

  const large = reader.take(3);

  if (large > 0) {
    return large + 17;
  }

  const small = reader.take(3);

  if (small === 1) {
    throw damaged();
  }

  return small === 0 ? 17 : small + 8;
}

function skipMetadata(reader: BitReader): void {
  reader.take(1);

  const digits = reader.take(2);

  reader.bytes(digits === 0 ? 0 : reader.take(digits * 8) + 1);
}

/** 1 to 256, as counts of blocks and codes are stored (9.2) */
function readCount(reader: BitReader): number {
  if (reader.take(1) === 0) {
    return 1;
  }

  const bits = reader.take(3);

  return (1 << bits) + reader.take(bits) + 1;
}

const readLength = (reader: BitReader, { base, extra }: Ranges, code: number): number =>
  base[code] + reader.take(extra[code]);

/** The types of blocks for one kind of data, which each have their own codes (6) */
class BlockTypes {
  readonly count: number;
  type = 0;
  /** What is left of the block. A single one never ends */
  left = 1 << 30;
  private previous = 1;
  private readonly codes: { types: PrefixCode; lengths: PrefixCode } | undefined;

  constructor(private readonly reader: BitReader) {
    this.count = readCount(reader);

    if (this.count > 1) {
      this.codes = {
        types: readPrefixCode(reader, this.count + 2),
        lengths: readPrefixCode(reader, BLOCKS.base.length),
      };
      this.left = this.readLeft(this.codes.lengths);
    }
  }

  private readLeft(lengths: PrefixCode): number {
    return readLength(this.reader, BLOCKS, this.reader.symbol(lengths));
  }

  next(): void {
    if (!this.codes) {
      return;
    }

    const symbol = this.reader.symbol(this.codes.types);
    const type =
      symbol === 0 ? this.previous : symbol === 1 ? (this.type + 1) % this.count : symbol - 2;

    this.previous = this.type;
    this.type = type;
    this.left = this.readLeft(this.codes.lengths);
  }
}

/** Which code is for a type of block and what is around, and all these codes (7.3) */
interface CodeMap {
  map: Uint8Array;
  count: number;
}

function readCodeMap(reader: BitReader, size: number): CodeMap {
  const count = readCount(reader);
  const map = new Uint8Array(size);

  if (count === 1) {
    return { map, count };
  }

  /** Symbols up to this one are for many zeros */
  const zeros = reader.take(1) === 0 ? 0 : reader.take(4) + 1;
  const code = readPrefixCode(reader, count + zeros);

  for (let at = 0; at < size;) {
    const symbol = reader.symbol(code);

    if (symbol === 0 || symbol > zeros) {
      map[at++] = symbol === 0 ? 0 : symbol - zeros;
    } else {
      at += (1 << symbol) + reader.take(symbol);

      if (at > size) {
        throw damaged();
      }
    }
  }

  if (reader.take(1) === 1) {
    // Each number is the place in a list, where the last one that was used is the first
    const recent = Array.from({ length: 256 }, (_, i) => i);

    for (let at = 0; at < size; at++) {
      const [value] = recent.splice(map[at], 1);

      recent.unshift(value);
      map[at] = value;
    }
  }

  return { map, count };
}

const readCodes = (reader: BitReader, count: number, size: number): PrefixCode[] =>
  Array.from({ length: count }, () => readPrefixCode(reader, size));

/** Unpack this many bytes (9.2, 9.3). */
function unpackBlock(reader: BitReader, output: Output, count: number, history: History): void {
  const { bytes } = output;
  const { window, distances } = history;
  const end = output.length + count;
  const literalTypes = new BlockTypes(reader);
  const commandTypes = new BlockTypes(reader);
  const distanceTypes = new BlockTypes(reader);
  const postfixBits = reader.take(2);
  const direct = SHORT_DISTANCES + (reader.take(4) << postfixBits);
  const modes = Array.from({ length: literalTypes.count }, () => reader.take(2) * 512);
  const literalMap = readCodeMap(reader, literalTypes.count * 64);
  const distanceMap = readCodeMap(reader, distanceTypes.count * 4);
  const literalCodes = readCodes(reader, literalMap.count, 256);
  const commandCodes = readCodes(reader, commandTypes.count, COMMANDS.length * 64);
  const distanceCodes = readCodes(reader, distanceMap.count, direct + (48 << postfixBits));
  let at = output.length;
  let last = at > 0 ? bytes[at - 1] : 0;
  let beforeLast = at > 1 ? bytes[at - 2] : 0;

  while (at < end) {
    if (commandTypes.left === 0) {
      commandTypes.next();
    }

    commandTypes.left--;

    const command = reader.symbol(commandCodes[commandTypes.type]);
    const [firstInsert, firstCopy] = COMMANDS[command >> 6];
    const inserted = readLength(reader, INSERTS, firstInsert + ((command >> 3) & 7));
    const length = readLength(reader, COPIES, firstCopy + (command & 7));

    if (at + inserted > end) {
      throw damaged();
    }

    for (const stop = at + inserted; at < stop; at++) {
      if (literalTypes.left === 0) {
        literalTypes.next();
      }

      literalTypes.left--;

      const { type } = literalTypes;
      const mode = modes[type];
      const context = CONTEXTS[mode + last] | CONTEXTS[mode + 256 + beforeLast];

      beforeLast = last;
      last = reader.symbol(literalCodes[literalMap.map[type * 64 + context]]);
      bytes[at] = last;
    }

    // The last command can end here
    if (at === end) {
      break;
    }

    let distance = distances[(history.count - 1) & 3];
    let isNew = false;

    if (command >= WITHOUT_DISTANCE) {
      if (distanceTypes.left === 0) {
        distanceTypes.next();
      }

      distanceTypes.left--;

      const context = distanceTypes.type * 4 + Math.min(length, 5) - 2;
      const symbol = reader.symbol(distanceCodes[distanceMap.map[context]]);

      isNew = symbol > 0;
      distance = readDistance(reader, symbol, history, { direct, postfixBits });
    }

    const farthest = Math.min(at, window);

    if (distance > farthest) {
      const word = wordOf(length, distance - farthest - 1);

      if (at + word.length > end) {
        throw damaged();
      }

      bytes.set(word, at);
      at += word.length;
    } else {
      if (distance <= 0 || at + length > end) {
        throw damaged();
      }

      if (isNew) {
        distances[history.count++ & 3] = distance;
      }

      // One by one, because it can copy what it has just written
      for (const stop = at + length; at < stop; at++) {
        bytes[at] = bytes[at - distance];
      }
    }

    last = at > 0 ? bytes[at - 1] : 0;
    beforeLast = at > 1 ? bytes[at - 2] : 0;
  }

  output.length = at;
}

/** How far back the bytes are that are copied (4) */
function readDistance(
  reader: BitReader,
  symbol: number,
  { distances, count }: History,
  { direct, postfixBits }: { direct: number; postfixBits: number },
): number {
  if (symbol < 4) {
    return distances[(count - 1 - symbol) & 3];
  }

  if (symbol < SHORT_DISTANCES) {
    const isLast = symbol < 10;

    return distances[(count - (isLast ? 1 : 2)) & 3] + NEAR_LAST[symbol - (isLast ? 4 : 10)];
  }

  if (symbol < direct) {
    return symbol - SHORT_DISTANCES + 1;
  }

  const code = symbol - direct;
  const bits = 1 + (code >> (postfixBits + 1));
  const start = ((2 + ((code >> postfixBits) & 1)) << bits) - 4;

  return (
    ((start + reader.take(bits)) << postfixBits) +
    (code & ((1 << postfixBits) - 1)) +
    direct -
    SHORT_DISTANCES +
    1
  );
}
