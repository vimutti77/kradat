/** Decodes black and white pictures from fax machines and scanners (ITU-T T.4 and T.6). */

import type { PdfDict } from "../syntax/values";
import { rowSize } from "./compress-pixels";

// The codes for runs of the same color, as in tables 2 and 3 of T.4: 0 to 63, then steps of 64
const WHITE =
  "00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 " +
  "110101 101010 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011 0010011 " +
  "0100100 0011000 00000010 00000011 00011010 00011011 00010010 00010011 00010100 00010101 " +
  "00010110 00010111 00101000 00101001 00101010 00101011 00101100 00101101 00000100 00000101 " +
  "00001010 00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000 01011001 " +
  "01011010 01011011 01001010 01001011 00110010 00110011 00110100 11011 10010 010111 0110111 " +
  "00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010 " +
  "011010011 011010100 011010101 011010110 011010111 011011000 011011001 011011010 011011011 " +
  "010011000 010011001 010011010 011000 010011011";
const BLACK =
  "0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 " +
  "00000111 000011000 0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 " +
  "00000110111 00000101000 00000010111 00000011000 000011001010 000011001011 000011001100 " +
  "000011001101 000001101000 000001101001 000001101010 000001101011 000011010010 000011010011 " +
  "000011010100 000011010101 000011010110 000011010111 000001101100 000001101101 000011011010 " +
  "000011011011 000001010100 000001010101 000001010110 000001010111 000001100100 000001100101 " +
  "000001010010 000001010011 000000100100 000000110111 000000111000 000000100111 000000101000 " +
  "000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111 " +
  "0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 " +
  "0000001101100 0000001101101 0000001001010 0000001001011 0000001001100 0000001001101 " +
  "0000001110010 0000001110011 0000001110100 0000001110101 0000001110110 0000001110111 " +
  "0000001010010 0000001010011 0000001010100 0000001010101 0000001011010 0000001011011 " +
  "0000001100100 0000001100101";
/** From 1792 on, for both colors */
const LONG =
  "00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 " +
  "000000010110 000000010111 000000011100 000000011101 000000011110 000000011111";

/** How a line differs from the one above (table 4) */
const PASS = 7;
const HORIZONTAL = 8;
const MODES = [
  // The change is so far from the one above, and 3 more
  ["0000010", 0],
  ["000010", 1],
  ["010", 2],
  ["1", 3],
  ["011", 4],
  ["000011", 5],
  ["0000011", 6],
  ["0001", PASS],
  ["001", HORIZONTAL],
] as const;

const LONGEST = 13;

/** What each beginning of 13 bits means: its value and the length of its code, or 0 for none */
function tableOf(codes: Iterable<readonly [code: string, value: number]>): Uint32Array {
  const table = new Uint32Array(1 << LONGEST);

  for (const [code, value] of codes) {
    const rest = LONGEST - code.length;
    const first = Number.parseInt(code, 2) << rest;

    table.fill((value << 4) | code.length, first, first + (1 << rest));
  }

  return table;
}

const runs = (codes: string): Uint32Array =>
  tableOf([
    ...codes.split(" ").map((code, i) => [code, i < 64 ? i : (i - 63) * 64] as const),
    ...LONG.split(" ").map((code, i) => [code, 1792 + i * 64] as const),
  ]);

let tables: { white: Uint32Array; black: Uint32Array; modes: Uint32Array } | undefined;

class Bits {
  /** The next bit */
  at = 0;

  constructor(private readonly data: Uint8Array) {}

  get isAtEnd(): boolean {
    return this.at >= this.data.length * 8;
  }

  /** The next bits, up to 13 of them, without going on. There are zeros behind the end */
  peek(count: number): number {
    const { data, at } = this;
    const byte = at >> 3;
    const bits = ((data[byte] ?? 0) << 16) | ((data[byte + 1] ?? 0) << 8) | (data[byte + 2] ?? 0);

    return (bits >> (24 - (at & 7) - count)) & ((1 << count) - 1);
  }

  /** The value of the next code, or -1 if there is none that makes sense */
  code(table: Uint32Array): number {
    const entry = table[this.peek(LONGEST)];

    this.at += entry & 15;

    return entry === 0 ? -1 : entry >> 4;
  }

  align(): void {
    this.at = (this.at + 7) & ~7;
  }
}

/** The length of a run, or -1 */
function readRun(bits: Bits, table: Uint32Array): number {
  let length = 0;

  for (;;) {
    const part = bits.code(table);

    if (part < 0) {
      return -1;
    }

    length += part;

    if (part < 64) {
      return length;
    }
  }
}

export interface FaxResult {
  /** Where the data goes on behind the picture */
  end: number;
  /** Whether no row is damaged or missing. If the data says itself that it ends early, none is */
  isWhole: boolean;
}

/**
 * Paint the pixels in one bit each, where 0 is black, as in other pictures of PDF files. Rows that are
 * damaged or missing are white from there on.
 *
 * @param pixels All white, with as many rows as there are
 */
export function decodeFax(
  data: Uint8Array,
  params: PdfDict | undefined,
  columns: number,
  pixels: Uint8Array,
): FaxResult {
  tables ??= { white: runs(WHITE), black: runs(BLACK), modes: tableOf(MODES) };

  const { white, black, modes } = tables;
  const kind = params?.number("K") ?? 0;
  const isAligned = params?.bool("EncodedByteAlign") === true;
  const size = rowSize(columns, 1);
  const height = pixels.length / size;
  const bits = new Bits(data);
  /** Where the color changes in the row above, and in this one. The first change is to black */
  let above: number[] = [];
  let isWhole = true;

  for (let y = 0; y < height; y++) {
    if (bits.isAtEnd) {
      isWhole = false;
      break;
    }

    if (isAligned) {
      bits.align();
    }

    let isPlain = kind === 0;

    if (kind >= 0) {
      const ends = skipLineEnds(bits, kind > 0);

      // Six ends of lines are the end of the page
      if (ends.count > 1) {
        break;
      }

      if (bits.isAtEnd) {
        isWhole = false;
        break;
      }

      isPlain ||= ends.isPlain;
    } else if (bits.peek(12) === 1) {
      break;
    }

    const row: number[] = [];
    const isWholeRow = isPlain
      ? readPlainRow(bits, columns, row, white, black)
      : readRowFromAbove(bits, columns, above, row, { white, black, modes });

    if (!isWholeRow && row.length % 2) {
      // Nobody knows where the last black part ends
      row.pop();
    }

    paint(pixels, y * size, columns, row);

    if (!isWholeRow) {
      isWhole = false;

      // Only the ends of lines tell where the next one starts
      if (kind < 0 || !findLineEnd(bits)) {
        break;
      }
    }

    above = row;
  }

  if (params?.bool("BlackIs1")) {
    for (let i = 0; i < pixels.length; i++) {
      pixels[i] = ~pixels[i];
    }
  }

  // The mark for the end of the page
  while (kind < 0 && bits.peek(12) === 1) {
    bits.at += 12;
  }

  bits.align();

  return { end: bits.at >> 3, isWhole };
}

/** Skip the marks between lines. In the mixed form, the bit behind one tells how the line is written. */
function skipLineEnds(bits: Bits, isMixed: boolean): { count: number; isPlain: boolean } {
  let count = 0;
  let isPlain = false;

  while (!bits.isAtEnd && bits.peek(11) === 0) {
    const start = bits.at;

    // Any number of zeros can fill up the line before
    while (!bits.isAtEnd && bits.peek(1) === 0) {
      bits.at++;
    }

    if (bits.isAtEnd) {
      bits.at = start;
      break;
    }

    bits.at++;
    count++;

    if (isMixed) {
      isPlain = bits.peek(1) === 1;
      bits.at++;
    }
  }

  return { count, isPlain };
}

/** Go to the next end of a line, behind something that is damaged. */
function findLineEnd(bits: Bits): boolean {
  while (!bits.isAtEnd) {
    if (bits.peek(12) === 1) {
      return true;
    }

    bits.at++;
  }

  return false;
}

/** A row on its own: white and black runs by turns. Gives whether it is whole. */
function readPlainRow(
  bits: Bits,
  columns: number,
  row: number[],
  white: Uint32Array,
  black: Uint32Array,
): boolean {
  let at = 0;

  while (at < columns) {
    const run = readRun(bits, row.length % 2 === 0 ? white : black);

    if (run < 0) {
      return false;
    }

    at += run;
    row.push(Math.min(at, columns));
  }

  return true;
}

/** A row that says how it differs from the one above. */
function readRowFromAbove(
  bits: Bits,
  columns: number,
  above: readonly number[],
  row: number[],
  { white, black, modes }: { white: Uint32Array; black: Uint32Array; modes: Uint32Array },
): boolean {
  let at = -1;
  /** The next change in the row above */
  let next = 0;

  while (at < columns) {
    const isBlack = row.length % 2;

    // The first change to the other color that is right of here. Changes can also go back
    next = Math.max(0, next - 2);
    next += (next + isBlack) % 2;

    while (next < above.length && above[next] <= at) {
      next += 2;
    }

    const change = above[next] ?? columns;
    const mode = bits.code(modes);

    if (mode < 0) {
      return false;
    }

    if (mode === PASS) {
      at = above[next + 1] ?? columns;
    } else if (mode === HORIZONTAL) {
      const first = readRun(bits, isBlack ? black : white);
      const second = first < 0 ? -1 : readRun(bits, isBlack ? white : black);

      if (second < 0) {
        return false;
      }

      const middle = Math.min(Math.max(at, 0) + first, columns);

      at = Math.min(middle + second, columns);
      row.push(middle, at);
    } else {
      at = Math.min(Math.max(change + mode - 3, at, 0), columns);
      row.push(at);
    }
  }

  return true;
}

/** Make the black parts of a row black. */
function paint(pixels: Uint8Array, start: number, columns: number, row: readonly number[]): void {
  for (let i = 0; i < row.length; i += 2) {
    const from = row[i];
    const to = row[i + 1] ?? columns;

    if (from >= to) {
      continue;
    }

    const [first, last] = [start + (from >> 3), start + ((to - 1) >> 3)];
    const [left, right] = [0xff >> (from & 7), 0xff << (7 - ((to - 1) & 7))];

    if (first === last) {
      pixels[first] &= ~(left & right);
    } else {
      pixels[first] &= ~left;
      pixels.fill(0, first + 1, last);
      pixels[last] &= ~right;
    }
  }
}
