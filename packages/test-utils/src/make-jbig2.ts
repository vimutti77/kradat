/**
 * Makes JBIG2 pictures, as slowly as the specification describes them (ITU-T T.88). Pictures are rows
 * of text, where `#` is black.
 */

// Table E.1: how likely the rarer bit is, the next state after the usual and the rare bit, and
// whether the rare one is the usual one from there on
const STATES = `
  5601 1 1 1, 3401 2 6 0, 1801 3 9 0, 0AC1 4 12 0, 0521 5 29 0, 0221 38 33 0, 5601 7 6 1, 5401 8 14 0,
  4801 9 14 0, 3801 10 14 0, 3001 11 17 0, 2401 12 18 0, 1C01 13 20 0, 1601 29 21 0, 5601 15 14 1,
  5401 16 14 0, 5101 17 15 0, 4801 18 16 0, 3801 19 17 0, 3401 20 18 0, 3001 21 19 0, 2801 22 19 0,
  2401 23 20 0, 2201 24 21 0, 1C01 25 22 0, 1801 26 23 0, 1601 27 24 0, 1401 28 25 0, 1201 29 26 0,
  1101 30 27 0, 0AC1 31 28 0, 09C1 32 29 0, 08A1 33 30 0, 0521 34 31 0, 0441 35 32 0, 02A1 36 33 0,
  0221 37 34 0, 0141 38 35 0, 0111 39 36 0, 0085 40 37 0, 0049 41 38 0, 0025 42 39 0, 0015 43 40 0,
  0009 44 41 0, 0005 45 42 0, 0001 45 43 0, 5601 46 46 0`
  .split(",")
  .map(line => {
    const [size, usual, rare, isSwitched] = line.trim().split(" ");

    return { size: Number.parseInt(size, 16), next: [Number(usual), Number(rare)], isSwitched };
  });

/** What is known about each context: its state, and which bit is the usual one */
export type Contexts = Map<number, { state: number; usual: number }>;

/** The encoder of annex E, which JPEG 2000 has too. */
export class ArithmeticEncoder {
  private readonly bytes: number[] = [0];
  private size = 0x8000;
  private code = 0;
  private left = 12;

  bit(contexts: Contexts, context: number, bit: number): void {
    const known = contexts.get(context) ?? { state: 0, usual: 0 };
    const { size, next, isSwitched } = STATES[known.state];
    const isUsual = bit === known.usual;

    this.size -= size;

    const isLarger = this.size < size;

    if (isUsual && this.size & 0x8000) {
      this.code += size;

      return;
    }

    // The larger part is for the usual bit
    if (isUsual === isLarger) {
      this.size = size;
    } else {
      this.code += size;
    }

    contexts.set(context, {
      state: next[isUsual ? 0 : 1],
      usual: !isUsual && isSwitched === "1" ? 1 - known.usual : known.usual,
    });

    do {
      this.size *= 2;
      this.code *= 2;
      this.left--;

      if (this.left === 0) {
        this.nextByte();
      }
    } while (!(this.size & 0x8000));
  }

  private nextByte(): void {
    const { bytes } = this;
    const last = bytes.length - 1;

    if (bytes[last] !== 0xff && this.code >= 2 ** 27) {
      bytes[last]++;
      this.code -= 2 ** 27;
    }

    // A bit is left out behind 0xff, so that there are no marks in the data
    const shift = bytes[last] === 0xff ? 20 : 19;

    bytes.push(Math.floor(this.code / 2 ** shift));
    this.code %= 2 ** shift;
    this.left = 27 - shift;
  }

  /** Numbers with annex A. Undefined is the mark that ends a list */
  number(contexts: Contexts, value: number | undefined): void {
    let before = 1;
    const add = (bits: string): void => {
      for (const bit of bits) {
        this.bit(contexts, before, Number(bit));
        before = before < 256 ? before * 2 + Number(bit) : ((before * 2 + Number(bit)) % 512) | 256;
      }
    };
    const size = Math.abs(value ?? 0);
    const kinds = [
      ["0", 2, 0],
      ["10", 4, 4],
      ["110", 6, 20],
      ["1110", 8, 84],
      ["11110", 12, 340],
      ["11111", 32, 4436],
    ] as const;
    const [prefix, digits, first] = kinds.findLast(([, , start]) => size >= start)!;

    add(value === undefined || value < 0 ? "1" : "0");
    add(prefix + (size - first).toString(2).padStart(digits, "0"));
  }

  /** A number with a fixed count of bits, such as that of a letter */
  fixed(contexts: Contexts, size: number, value: number): void {
    let before = 1;

    for (const bit of size > 0 ? value.toString(2).padStart(size, "0") : "") {
      this.bit(contexts, before, Number(bit));
      before = before * 2 + Number(bit);
    }
  }

  finish(): Uint8Array {
    const end = this.code + this.size;

    this.code = Math.floor(this.code / 2 ** 16) * 2 ** 16 + 0xffff;

    if (this.code >= end) {
      this.code -= 0x8000;
    }

    for (let i = 0; i < 2; i++) {
      this.code *= 2 ** this.left;
      this.nextByte();
    }

    if (this.bytes.at(-1) !== 0xff) {
      this.bytes.push(0xff);
    }

    return Uint8Array.from([...this.bytes.slice(1), 0xac]);
  }
}

export type Pixel = readonly [x: number, y: number];

/** Figures 3 to 6: the pixels from the lowest bit on. Those that can be somewhere else are named */
const TEMPLATES: ReadonlyArray<ReadonlyArray<Pixel | "A1" | "A2" | "A3" | "A4">> = [
  [
    ...([[-1, 0], [-2, 0], [-3, 0], [-4, 0], "A1", [2, -1], [1, -1], [0, -1]] as const),
    ...([[-1, -1], [-2, -1], "A2", "A3", [1, -2], [0, -2], [-1, -2], "A4"] as const),
  ],
  [
    ...([[-1, 0], [-2, 0], [-3, 0], "A1", [2, -1], [1, -1], [0, -1]] as const),
    ...([
      [-1, -1],
      [-2, -1],
      [2, -2],
      [1, -2],
      [0, -2],
      [-1, -2],
    ] as const),
  ],
  [
    ...([[-1, 0], [-2, 0], "A1", [1, -1], [0, -1], [-1, -1], [-2, -1]] as const),
    ...([
      [1, -2],
      [0, -2],
      [-1, -2],
    ] as const),
  ],
  [
    ...([[-1, 0], [-2, 0], [-3, 0], [-4, 0], "A1"] as const),
    ...([
      [1, -1],
      [0, -1],
      [-1, -1],
      [-2, -1],
      [-3, -1],
    ] as const),
  ],
];
/** Figures 8 to 11: what stands for a row that is the same as the one above it */
const SAME_ROW = [0b1001101100100101, 0b0011110010101, 0b0011100101, 0b0110010101];

export interface GenericSource {
  template: number;
  /** Where A1 to A4 are */
  neighbors: readonly Pixel[];
  /** Say if a row is the same as the one above */
  hasSameRows?: boolean;
  /** `#` for pixels that are left out */
  skip?: readonly string[];
}

const pixelOf = (rows: readonly string[], x: number, y: number): number =>
  rows[y]?.[x] === "#" ? 1 : 0;

export function encodeGeneric(
  encoder: ArithmeticEncoder,
  contexts: Contexts,
  rows: readonly string[],
  { template, neighbors, hasSameRows, skip }: GenericSource,
): void {
  let wasSame = false;

  for (const [y, row] of rows.entries()) {
    const isSame = row === (rows[y - 1] ?? ".".repeat(row.length));

    if (hasSameRows) {
      encoder.bit(contexts, SAME_ROW[template], isSame === wasSame ? 0 : 1);
      wasSame = isSame;

      if (isSame) {
        continue;
      }
    }

    for (let x = 0; x < row.length; x++) {
      if (skip && pixelOf(skip, x, y)) {
        continue;
      }

      const context = TEMPLATES[template].reduce((bits, pixel, i) => {
        const [stepX, stepY] = typeof pixel === "string" ? neighbors[Number(pixel[1]) - 1] : pixel;

        return bits + pixelOf(rows, x + stepX, y + stepY) * 2 ** i;
      }, 0);

      encoder.bit(contexts, context, pixelOf(rows, x, y));
    }
  }
}

export interface RefinementSource {
  template: number;
  /** For the first template: one pixel in the new picture, and one in the old one */
  neighbors: readonly Pixel[];
  hasSameRows?: boolean;
}

/** @param place Where the old picture is in the new one */
export function encodeRefinement(
  encoder: ArithmeticEncoder,
  contexts: Contexts,
  rows: readonly string[],
  old: readonly string[],
  [left, top]: Pixel,
  { template, neighbors, hasSameRows }: RefinementSource,
): void {
  // Figures 12 and 13
  const own: Pixel[] = [[-1, 0], [1, -1], [0, -1], template === 0 ? neighbors[0] : [-1, -1]];
  const others: readonly Pixel[] =
    template === 0
      ? [[1, 1], [0, 1], [-1, 1], [1, 0], [0, 0], [-1, 0], [1, -1], [0, -1], neighbors[1]]
      : [
          [1, 1],
          [0, 1],
          [1, 0],
          [0, 0],
          [-1, 0],
          [0, -1],
        ];
  let wasSame = false;

  for (const [y, row] of rows.entries()) {
    const around = (x: number): Set<number> =>
      new Set(
        Array.from({ length: 9 }, (_, i) =>
          pixelOf(old, x - left + (i % 3) - 1, y - top + Math.floor(i / 3) - 1),
        ),
      );
    // Pixels with the same color all around them in the old picture have it in the new one
    const isKnown = (x: number): boolean => around(x).size === 1;
    const isSame = Array.from(row, (_, x) => x).every(
      x => !isKnown(x) || around(x).has(pixelOf(rows, x, y)),
    );

    if (hasSameRows) {
      encoder.bit(contexts, template === 0 ? 0b100000000 : 0b10000000, isSame === wasSame ? 0 : 1);
      wasSame = isSame;
    }

    for (let x = 0; x < row.length; x++) {
      if (hasSameRows && isSame && isKnown(x)) {
        continue;
      }

      const bits = [
        ...own.map(([stepX, stepY]) => pixelOf(rows, x + stepX, y + stepY)),
        ...others.map(([stepX, stepY]) => pixelOf(old, x - left + stepX, y - top + stepY)),
      ];

      encoder.bit(
        contexts,
        bits.reduce((context, bit, i) => context + bit * 2 ** i, 0),
        pixelOf(rows, x, y),
      );
    }
  }
}

/** Numbers are bytes, and text is bits: `"1 01 110"`. They are filled up with zeros */
export type Jbig2Part = number | string | readonly number[] | Uint8Array;

const u16 = (value: number): number[] => [(value >> 8) & 0xff, value & 0xff];

export const jbig2 = {
  u16,
  u32: (value: number): number[] => [...u16(value >>> 16), ...u16(value & 0xffff)],

  bytes: (...parts: readonly Jbig2Part[]): Uint8Array =>
    Uint8Array.from(
      parts.flatMap(part => {
        if (typeof part === "string") {
          const bytes = part.replace(/\s/g, "").match(/.{1,8}/g) ?? [];

          return bytes.map(bits => Number.parseInt(bits.padEnd(8, "0"), 2));
        }

        return typeof part === "number" ? [part & 0xff] : [...part];
      }),
    ),

  /** A segment of the first page (7.2) */
  segment: (
    number: number,
    type: number,
    refersTo: readonly number[],
    ...parts: Jbig2Part[]
  ): number[] => {
    const data = jbig2.bytes(...parts);
    const count = refersTo.length;

    return [
      ...jbig2.u32(number),
      type,
      ...(count < 5
        ? [count << 5]
        : [...jbig2.u32(0xe0000000 + count), ...new Array(Math.ceil((count + 1) / 8)).fill(0)]),
      ...refersTo.flatMap(other =>
        number <= 256 ? [other] : number <= 65536 ? u16(other) : jbig2.u32(other),
      ),
      1,
      ...jbig2.u32(data.length),
      ...data,
    ];
  },

  /** The size of the page, and flags: 4 if it is black at first */
  page: (width: number, height: number, flags = 0): number[] =>
    jbig2.segment(
      0,
      48,
      [],
      [...jbig2.u32(width), ...jbig2.u32(height)],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [flags, 0, 0],
    ),

  /** What all regions begin with: their size, their place, and how they are drawn */
  region: (width: number, height: number, x = 0, y = 0, operator = 0): number[] => [
    ...[width, height, x, y].flatMap(value => jbig2.u32(value)),
    operator,
  ],
};

/** Rows of text from pixels in one bit each, where 0 is black */
export function blackRows(pixels: Uint8Array, width: number): string[] {
  const size = Math.ceil(width / 8);

  return Array.from({ length: pixels.length / size }, (_, y) =>
    Array.from({ length: width }, (__, x) =>
      (pixels[y * size + (x >> 3)] >> (7 - (x & 7))) & 1 ? "." : "#",
    ).join(""),
  );
}
