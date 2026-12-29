/** Numbers with codes of different lengths in JBIG2 pictures (ITU-T T.88, annex B). */

import { PdfError } from "../syntax/errors";

const isDamaged = (): PdfError =>
  new PdfError("invalid-file", "A JBIG2 picture is damaged: it has a code that means nothing");

/** Reads bits, the highest one of each byte first. */
export class BitReader {
  /** The next bit */
  at: number;

  constructor(
    readonly data: Uint8Array,
    start = 0,
  ) {
    this.at = start * 8;
  }

  bit(): number {
    const { data, at } = this;

    if (at >= data.length * 8) {
      throw new PdfError("invalid-file", "A JBIG2 picture is damaged: it ends too early");
    }

    this.at++;

    return (data[at >> 3] >> (7 - (at & 7))) & 1;
  }

  bits(count: number): number {
    let value = 0;

    for (let i = 0; i < count; i++) {
      value = value * 2 + this.bit();
    }

    return value;
  }

  /** Go to the start of a byte, and give its place. */
  align(): number {
    this.at = (this.at + 7) & ~7;

    return this.at >> 3;
  }
}

/** What a code stands for: a number, and the bits behind the code are added to it */
interface Line {
  low: number;
  /** How many bits follow */
  size: number;
  /** For all numbers below: the bits are taken away */
  isBelow?: boolean;
}

/** The parts of a table. All lengths are those of the codes, and 0 if there is none */
export interface TableSource {
  low: number;
  /** Length of the code, and how many bits follow. Each line goes on where the one before ends */
  lines: ReadonlyArray<readonly [length: number, size: number]>;
  /** For all numbers below and above the lines */
  below?: number;
  above?: number;
  /** For the mark that ends a list */
  end?: number;
}

/** Give codes to things by the lengths of these: shorter ones first, and in their order (B.3). */
function assignCodes<T>(
  entries: ReadonlyArray<readonly [length: number, value: T]>,
): Map<number, T> {
  const codes = new Map<number, T>();
  const longest = entries.reduce((most, [length]) => Math.max(most, length), 0);
  let code = 0;

  if (longest > 32) {
    throw isDamaged();
  }

  for (let length = 1; length <= longest; length++) {
    code *= 2;

    for (const [own, value] of entries) {
      if (own === length) {
        // The bit in front keeps codes of different lengths apart
        codes.set(2 ** length + code++, value);
      }
    }
  }

  return codes;
}

function readCode<T>(bits: BitReader, codes: ReadonlyMap<number, T>): T {
  for (let code = 1; code < 2 ** 32;) {
    code = code * 2 + bits.bit();

    const value = codes.get(code);

    if (value !== undefined) {
      return value;
    }
  }

  throw isDamaged();
}

export class HuffmanTable {
  private readonly codes: ReadonlyMap<number, Line | "end">;

  constructor({ low, lines, below = 0, above = 0, end = 0 }: TableSource) {
    let next = low;
    const entries: Array<readonly [length: number, value: Line | "end"]> = lines.map(
      ([length, size]) => {
        const line = [length, { low: next, size }] as const;

        next += 2 ** size;

        return line;
      },
    );

    this.codes = assignCodes([
      ...entries,
      [below, { low: low - 1, size: 32, isBelow: true }],
      [above, { low: next, size: 32 }],
      [end, "end"],
    ]);
  }

  /** The next number, or undefined for the mark that ends a list. */
  read(bits: BitReader): number | undefined {
    const line = readCode(bits, this.codes);

    if (line === "end") {
      return undefined;
    }

    const more = bits.bits(line.size);

    return line.isBelow ? line.low - more : line.low + more;
  }
}

/** Read a table that is in the file (B.2). */
export function readTable(data: Uint8Array): HuffmanTable {
  const bits = new BitReader(data, 9);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  if (data.length < 9) {
    throw isDamaged();
  }

  const [lengthSize, sizeSize] = [((data[0] >> 1) & 7) + 1, ((data[0] >> 4) & 7) + 1];
  const [low, high] = [view.getInt32(1), view.getInt32(5)];
  const lines: Array<[length: number, size: number]> = [];

  for (let next = low; next < high;) {
    const [length, size] = [bits.bits(lengthSize), bits.bits(sizeSize)];

    lines.push([length, size]);
    next += 2 ** size;
  }

  return new HuffmanTable({
    low,
    lines,
    below: bits.bits(lengthSize),
    above: bits.bits(lengthSize),
    end: data[0] & 1 ? bits.bits(lengthSize) : 0,
  });
}

/** Each two digits are the length of a code, and how many bits follow it (in base 36) */
const source = (low: number, lines: string, below = 0, above = 0, end = 0): TableSource => ({
  low,
  lines: Array.from(lines.matchAll(/(\S)(\S)/g), ([, length, size]) => [
    Number.parseInt(length, 36),
    Number.parseInt(size, 36),
  ]),
  below,
  above,
  end,
});

/** Tables B.1 to B.15 */
const STANDARD = [
  source(0, "14 28 3g", 0, 3),
  source(0, "10 20 30 43 56", 0, 6, 6),
  source(-256, "88 10 20 30 43 56", 8, 7, 6),
  source(1, "10 20 30 43 56", 0, 5),
  source(-255, "78 10 20 30 43 56", 7, 6),
  source(-2048, "5a 49 48 47 56 55 45 27 37 38 49 4a", 6, 6),
  source(-1024, "49 38 47 56 55 45 45 55 56 47 38 39 3a", 5, 5),
  source(-15, "83 91 81 90 70 40 21 50 60 34 61 44 45 56 57 67 78 6a", 9, 9, 2),
  source(-31, "84 92 82 91 71 41 31 31 51 61 35 62 45 46 57 58 68 79 6b", 9, 9, 2),
  source(-21, "74 80 70 50 22 50 60 70 80 26 55 65 66 67 68 69 6a 7b", 8, 8, 2),
  source(1, "10 21 40 41 51 52 62 72 73 74 75 76", 0, 7),
  source(1, "10 20 31 50 51 61 70 71 72 73 74 85", 0, 8),
  source(1, "10 30 40 50 41 33 61 62 63 64 65 76", 0, 7),
  source(-2, "30 30 10 30 30"),
  source(-24, "74 62 51 40 30 10 30 40 51 62 74", 7, 7),
];

const tables = new Map<number, HuffmanTable>();

/** @param number From 1 to 15, as the specification has them */
export function standardTable(number: number): HuffmanTable {
  let table = tables.get(number);

  if (!table) {
    table = new HuffmanTable(STANDARD[number - 1]);
    tables.set(number, table);
  }

  return table;
}

/** Codes for the symbols of a text, by the lengths that the picture gives for them (7.4.3.1.7). */
export function readSymbolCodes(bits: BitReader, count: number): () => number {
  const runs = assignCodes(Array.from({ length: 35 }, (_, i) => [bits.bits(4), i] as const));
  const lengths: number[] = [];

  while (lengths.length < count) {
    const run = readCode(bits, runs);

    if (run < 32) {
      lengths.push(run);
    } else {
      // The same length again, or symbols without a code
      const [repeats, length] =
        run === 32
          ? [bits.bits(2) + 3, lengths.at(-1)]
          : [run === 33 ? bits.bits(3) + 3 : bits.bits(7) + 11, 0];

      if (length === undefined) {
        throw isDamaged();
      }

      for (let i = 0; i < repeats; i++) {
        lengths.push(length);
      }
    }
  }

  bits.align();

  const codes = assignCodes(
    lengths.slice(0, count).map((length, symbol) => [length, symbol] as const),
  );

  return () => readCode(bits, codes);
}
