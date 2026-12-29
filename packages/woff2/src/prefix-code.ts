/** Bits and the codes for symbols, as Brotli has them (RFC 7932, 3). */

import { damaged } from "./errors";

const MAX_LENGTH = 15;

/** Codes up to this length are found with one look at a table */
const FAST_BITS = 10;

/** In the table, for codes that are longer than that. No alphabet has that many symbols */
const LONGER = 0xffff;

/** Finds the symbol for the next bits. All codes together have to use up all bits. */
class PrefixCode {
  /** For the next bits: symbol × 16 + length of its code */
  readonly fast: Uint16Array;
  /** The other ones, by code × 16 + length */
  readonly slow = new Map<number, number>();

  /** @param lengths That of the code of each symbol, or 0 if it has none */
  constructor(lengths: Uint8Array) {
    const longest = Math.max(...lengths);

    this.fast = new Uint16Array(1 << Math.min(longest, FAST_BITS));

    let code = 0;

    // Shorter codes come first, and those of one length are in the order of their symbols (3.2)
    for (let length = 1; length <= longest; length++) {
      for (let symbol = 0; symbol < lengths.length; symbol++) {
        if (lengths[symbol] === length) {
          this.add(symbol, length, reversed(code++, length));
        }
      }

      code <<= 1;
    }
  }

  /** @param code Its first bit is the lowest one */
  private add(symbol: number, length: number, code: number): void {
    if (length > FAST_BITS) {
      this.fast[code & (this.fast.length - 1)] = LONGER;
      this.slow.set(code * 16 + length, symbol);

      return;
    }

    for (let bits = code; bits < this.fast.length; bits += 1 << length) {
      this.fast[bits] = symbol * 16 + length;
    }
  }

  /** The code for the only symbol of an alphabet, which takes no bits */
  static single(symbol: number): PrefixCode {
    const code = new PrefixCode(new Uint8Array(1));

    code.fast[0] = symbol * 16;

    return code;
  }
}

export type { PrefixCode };

function reversed(code: number, length: number): number {
  let result = 0;

  for (let i = 0; i < length; i++) {
    result |= ((code >> i) & 1) << (length - 1 - i);
  }

  return result;
}

/** Reads bits, the lowest one of each byte first. */
export class BitReader {
  private bits = 0;
  private count = 0;
  private at = 0;

  constructor(private readonly data: Uint8Array) {}

  private fill(): void {
    while (this.count <= 24) {
      const byte = this.at < this.data.length ? this.data[this.at] : 0;

      this.bits |= byte << this.count;
      this.count += 8;
      this.at++;
    }

    this.checkEnd();
  }

  /** Bits behind the end can be looked at, but not used. This has to be called after the last one. */
  checkEnd(): void {
    if (this.at * 8 - this.count > this.data.length * 8) {
      throw damaged("ends too early");
    }
  }

  /** Read up to 24 bits. */
  take(count: number): number {
    if (this.count < count) {
      this.fill();
    }

    const value = this.bits & ((1 << count) - 1);

    this.bits >>>= count;
    this.count -= count;

    return value;
  }

  /** Read whole bytes, after what is left of the last one. */
  bytes(count: number): Uint8Array {
    const start = this.at - (this.count >> 3);

    if (start + count > this.data.length) {
      throw damaged("ends too early");
    }

    this.bits = 0;
    this.count = 0;
    this.at = start + count;

    return this.data.subarray(start, this.at);
  }

  symbol({ fast, slow }: PrefixCode): number {
    if (this.count < MAX_LENGTH) {
      this.fill();
    }

    const entry = fast[this.bits & (fast.length - 1)];

    if (entry !== LONGER) {
      this.bits >>>= entry & 15;
      this.count -= entry & 15;

      return entry >> 4;
    }

    for (let length = FAST_BITS + 1; length <= MAX_LENGTH; length++) {
      const symbol = slow.get((this.bits & ((1 << length) - 1)) * 16 + length);

      if (symbol !== undefined) {
        this.bits >>>= length;
        this.count -= length;

        return symbol;
      }
    }

    throw damaged();
  }
}

/** Read the code of an alphabet with this many symbols. */
export function readPrefixCode(reader: BitReader, size: number): PrefixCode {
  const skipped = reader.take(2);

  return skipped === 1 ? readSimpleCode(reader, size) : readComplexCode(reader, size, skipped);
}

/** Lengths of the codes of up to four symbols (3.4) */
const SIMPLE_LENGTHS = [[], [1, 1], [1, 2, 2], [2, 2, 2, 2], [1, 2, 3, 3]];

function readSimpleCode(reader: BitReader, size: number): PrefixCode {
  const count = reader.take(2);
  const bits = 32 - Math.clz32(size - 1);
  const symbols = Array.from({ length: count + 1 }, () => reader.take(bits));

  if (new Set(symbols).size !== symbols.length || symbols.some(symbol => symbol >= size)) {
    throw damaged();
  }

  if (count === 0) {
    return PrefixCode.single(symbols[0]);
  }

  const kind = count === 3 ? count + reader.take(1) : count;
  const lengths = new Uint8Array(size);

  for (const [i, symbol] of symbols.entries()) {
    lengths[symbol] = SIMPLE_LENGTHS[kind][i];
  }

  return new PrefixCode(lengths);
}

/** The order in which the lengths of the codes for lengths are stored (3.5) */
const LENGTH_CODE_ORDER = [1, 2, 3, 4, 0, 5, 17, 6, 16, 7, 8, 9, 10, 11, 12, 13, 14, 15];

/** Copies the last length that is not 0. The next one, 17, is for many without a code */
const REPEAT = 16;
const FIRST_LENGTH = 8;

/** What is left of all bits that codes can have, in parts of the longest one */
const ALL_BITS = 1 << MAX_LENGTH;

function readComplexCode(reader: BitReader, size: number, skipped: number): PrefixCode {
  const lengthCode = readLengthCode(reader, skipped);
  const lengths = new Uint8Array(size);
  let left = ALL_BITS;
  let previous = FIRST_LENGTH;
  let at = 0;
  /** How often the last symbol has repeated something */
  let repeated = 0;
  let last = 0;

  while (at < size && left > 0) {
    const symbol = reader.symbol(lengthCode);

    if (symbol < REPEAT) {
      lengths[at++] = symbol;

      if (symbol > 0) {
        previous = symbol;
        left -= ALL_BITS >> symbol;
      }
    } else {
      const bits = symbol - REPEAT + 2;
      const before = symbol === last ? repeated : 0;

      // Several in a row are the digits of a larger number
      repeated = (before > 0 ? (before - 2) << bits : 0) + reader.take(bits) + 3;

      const count = repeated - before;

      if (at + count > size) {
        throw damaged();
      }

      if (symbol === REPEAT) {
        lengths.fill(previous, at, at + count);
        left -= count * (ALL_BITS >> previous);
      }

      at += count;
    }

    last = symbol;
  }

  if (left !== 0) {
    throw damaged();
  }

  return new PrefixCode(lengths);
}

function readLengthCode(reader: BitReader, skipped: number): PrefixCode {
  const lengths = new Uint8Array(LENGTH_CODE_ORDER.length);
  const used: number[] = [];
  let left = 32;

  for (let i = skipped; i < LENGTH_CODE_ORDER.length && left > 0; i++) {
    const length = readCodeLength(reader);

    if (length > 0) {
      lengths[LENGTH_CODE_ORDER[i]] = length;
      used.push(LENGTH_CODE_ORDER[i]);
      left -= 32 >> length;
    }
  }

  if (used.length === 1) {
    return PrefixCode.single(used[0]);
  }

  if (left !== 0) {
    throw damaged();
  }

  return new PrefixCode(lengths);
}

/** 0 to 5, with two bits for those that are used often */
function readCodeLength(reader: BitReader): number {
  const start = reader.take(2);

  if (start < 3) {
    return [0, 4, 3][start];
  }

  return reader.take(1) === 0 ? 2 : reader.take(1) === 0 ? 1 : 5;
}
