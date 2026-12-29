/** Decodes the numbers of small parts of an image, one bit of all of them after the other (annex D). */

import { ArithmeticDecoder } from "../arithmetic";

/** How parts can be coded (table A.19) */
export const STYLE = {
  /** Some of the bits are as they are, without arithmetic */
  bypass: 1,
  /** What is known about contexts is forgotten after each pass */
  reset: 2,
  /** Each pass has data of its own */
  terminate: 4,
  /** Rows of four do not look at those below them */
  causal: 8,
  /** There are four known bits after each plane, to find damage */
  marks: 32,
  /** The other kind of coding, in part 15 of the standard */
  highThroughput: 64,
} as const;

/** Data that some passes have together */
export interface Piece {
  passes: number;
  data: Uint8Array[];
}

export interface CodedBlock {
  width: number;
  height: number;
  pieces: readonly Piece[];
  /** How many bits the largest number can have */
  planes: number;
}

/** The part of the image that the numbers are for: what is the same or changes in each direction */
export type BandKind = "LL" | "HL" | "LH" | "HH";

// What is known about a number and those around it. A bit for each neighbor that is not 0
const LEFT = 1;
const RIGHT = 2;
const ABOVE = 4;
const BELOW = 8;
const CORNERS = [16, 32, 64, 128] as const;
const AROUND = 0xff;
/** Which of the first four are below 0. Shifted by 8 from their bits above */
const IS_NEGATIVE = 8;
/** The number itself is not 0 */
const FOUND = 1 << 12;
/** It was already looked at for this bit */
const SEEN = 1 << 13;
/** It has more than its first bit */
const REFINED = 1 << 14;
/** What is not there for the last of four rows, if they do not look down */
const WITHOUT_BELOW = ~(BELOW | CORNERS[2] | CORNERS[3] | (BELOW << IS_NEGATIVE));

const SIGNS = 9;
const REFINEMENTS = 14;
const RUNS = 17;
const EVEN = 18;
/** The state of each context at first: all are even but these (table D.7) */
const START = new Uint8Array(19);

START[0] = 4 * 2;
START[RUNS] = 3 * 2;
START[EVEN] = 46 * 2;

const count = (flags: number, ...bits: readonly number[]): number =>
  bits.reduce((sum, bit) => sum + (flags & bit ? 1 : 0), 0);

/** The context for whether a number is 0, by which of those around it are not (table D.1) */
function zeroContext(across: number, down: number, corners: number): number {
  if (across === 2) {
    return 8;
  }

  if (across === 1) {
    return down >= 1 ? 7 : corners >= 1 ? 6 : 5;
  }

  return down > 0 ? 2 + down : Math.min(corners, 2);
}

function diagonalContext(sides: number, corners: number): number {
  if (corners >= 3) {
    return 8;
  }

  if (corners === 2) {
    return sides >= 1 ? 7 : 6;
  }

  return corners * 3 + Math.min(sides, 2);
}

const ZEROS = {
  LL: Uint8Array.from({ length: 256 }, (_, flags) =>
    zeroContext(count(flags, LEFT, RIGHT), count(flags, ABOVE, BELOW), count(flags, ...CORNERS)),
  ),
  HL: Uint8Array.from({ length: 256 }, (_, flags) =>
    zeroContext(count(flags, ABOVE, BELOW), count(flags, LEFT, RIGHT), count(flags, ...CORNERS)),
  ),
  HH: Uint8Array.from({ length: 256 }, (_, flags) =>
    diagonalContext(count(flags, LEFT, RIGHT, ABOVE, BELOW), count(flags, ...CORNERS)),
  ),
};

/**
 * The context for a sign, and in the lowest bit if it is the other way round (tables D.2 and D.3).
 * The first four bits are the neighbors that are not 0, and the others those that are below 0.
 */
const SIGN_CONTEXTS = Uint8Array.from({ length: 256 }, (_, flags) => {
  const signOf = (side: number): number => (flags & side ? (flags & (side << 4) ? -1 : 1) : 0);
  const across = Math.sign(signOf(LEFT) + signOf(RIGHT));
  const down = Math.sign(signOf(ABOVE) + signOf(BELOW));
  const isTurned = across < 0 || (across === 0 && down < 0);
  const [first, second] = isTurned ? [-across, -down] : [across, down];

  return ((SIGNS + first * 3 + second) << 1) | (isTurned ? 1 : 0);
});

/** Bits as they are. Behind 0xff, a byte has only seven of them */
class PlainBits {
  private at = 0;
  private left = 0;
  private current = 0;

  constructor(private readonly data: Uint8Array) {}

  bit(): number {
    if (this.left === 0) {
      this.left = this.current === 0xff ? 7 : 8;
      this.current = this.data[this.at++] ?? 0xff;
    }

    this.left--;

    return (this.current >> this.left) & 1;
  }
}

const join = ({ data }: Piece): Uint8Array => {
  if (data.length === 1) {
    return data[0];
  }

  const all = new Uint8Array(data.reduce((sum, { length }) => sum + length, 0));
  let at = 0;

  for (const part of data) {
    all.set(part, at);
    at += part.length;
  }

  return all;
};

/**
 * The numbers of a block, row by row and two times as large. The lowest bit says that a number is in
 * the middle of what it could be, because the encoder has left out its last bits.
 */
export function decodeBlock(block: CodedBlock, band: BandKind, style: number): Int32Array {
  return new BlockDecoder(block, band, style).decode();
}

class BlockDecoder {
  private readonly numbers: Int32Array;
  /** With a column on each side, and a row above and below */
  private readonly flags: Uint16Array;
  private readonly stride: number;
  private readonly zeros: Uint8Array;
  private readonly isCausal: boolean;
  private contexts = START.slice();
  private decoder!: ArithmeticDecoder;
  private plain: PlainBits | undefined;

  constructor(
    private readonly block: CodedBlock,
    band: BandKind,
    private readonly style: number,
  ) {
    const { width, height } = block;

    this.stride = width + 2;
    this.numbers = new Int32Array(width * height);
    this.flags = new Uint16Array(this.stride * (height + 2));
    this.zeros = ZEROS[band === "LH" ? "LL" : band];
    this.isCausal = (style & STYLE.causal) !== 0;
  }

  decode(): Int32Array {
    const { style, block } = this;
    /** Each plane has three passes, but the first one only has the last of them */
    let pass = 2;
    let plane = block.planes - 1;
    let index = 0;

    for (const piece of block.pieces) {
      const data = join(piece);
      // After the first ten passes, only the last one of each plane has arithmetic
      const isPlain = (style & STYLE.bypass) !== 0 && index >= 10 && pass < 2;

      this.plain = isPlain ? new PlainBits(data) : undefined;

      if (!isPlain) {
        this.decoder = new ArithmeticDecoder(data);
      }

      for (let i = 0; i < piece.passes && plane >= 0; i++) {
        // Numbers are two times as large, so this is the bit of the plane
        const one = 2 ** (plane + 1);

        if (pass === 0) {
          this.findNext(one);
        } else if (pass === 1) {
          this.refine(one);
        } else {
          this.findRest(one);
        }

        if (style & STYLE.reset) {
          this.contexts.set(START);
        }

        index++;
        pass++;

        if (pass === 3) {
          pass = 0;
          plane--;
        }
      }
    }

    return this.numbers;
  }

  private bit(context: number): number {
    return this.decoder.bit(this.contexts, context);
  }

  /** A number is not 0: read its sign, and tell those around it. */
  private find(at: number, number: number, known: number, one: number): void {
    const { flags, stride } = this;
    let isNegative: number;

    if (this.plain) {
      isNegative = this.plain.bit();
    } else {
      const context = SIGN_CONTEXTS[(known & 15) | ((known >> 4) & 0xf0)];

      isNegative = this.bit(context >> 1) ^ (context & 1);
    }

    // In the middle between this bit and the next one
    const value = one + one / 2;

    this.numbers[number] = isNegative ? -value : value;
    flags[at] |= FOUND;
    flags[at - 1] |= RIGHT | (isNegative ? RIGHT << IS_NEGATIVE : 0);
    flags[at + 1] |= LEFT | (isNegative ? LEFT << IS_NEGATIVE : 0);
    flags[at - stride] |= BELOW | (isNegative ? BELOW << IS_NEGATIVE : 0);
    flags[at + stride] |= ABOVE | (isNegative ? ABOVE << IS_NEGATIVE : 0);
    flags[at - stride - 1] |= CORNERS[3];
    flags[at - stride + 1] |= CORNERS[2];
    flags[at + stride - 1] |= CORNERS[1];
    flags[at + stride + 1] |= CORNERS[0];
  }

  /** Numbers that are probably not 0, because one next to them is not (D.3.1). */
  private findNext(one: number): void {
    const { flags, stride, plain, zeros, isCausal } = this;
    const { width, height } = this.block;

    for (let top = 0; top < height; top += 4) {
      const bottom = Math.min(top + 4, height);

      for (let x = 0; x < width; x++) {
        for (let y = top; y < bottom; y++) {
          const at = (y + 1) * stride + x + 1;
          const known = isCausal && y === top + 3 ? flags[at] & WITHOUT_BELOW : flags[at];

          if (known & FOUND || !(known & AROUND)) {
            continue;
          }

          if (plain ? plain.bit() : this.bit(zeros[known & AROUND])) {
            this.find(at, y * width + x, known, one);
          }

          flags[at] |= SEEN;
        }
      }
    }
  }

  /** The next bit of numbers that are not 0 (D.3.3). */
  private refine(one: number): void {
    const { flags, stride, plain, numbers, isCausal } = this;
    const { width, height } = this.block;
    const half = one / 2;

    for (let top = 0; top < height; top += 4) {
      const bottom = Math.min(top + 4, height);

      for (let x = 0; x < width; x++) {
        for (let y = top; y < bottom; y++) {
          const at = (y + 1) * stride + x + 1;

          if ((flags[at] & (FOUND | SEEN)) !== FOUND) {
            continue;
          }

          let bit: number;

          if (plain) {
            bit = plain.bit();
          } else {
            const known = isCausal && y === top + 3 ? flags[at] & WITHOUT_BELOW : flags[at];

            bit = this.bit(REFINEMENTS + (known & REFINED ? 2 : known & AROUND ? 1 : 0));
          }

          // It was in the middle of what it could be, and now it is in the middle of one half
          const number = y * width + x;
          const isNegative = numbers[number] < 0;

          numbers[number] += (bit === 1) === isNegative ? -half : half;
          flags[at] |= REFINED;
        }
      }
    }
  }

  /** All other numbers. Four that have only zeros around them have one bit together (D.3.4). */
  private findRest(one: number): void {
    const { flags, stride, zeros, isCausal } = this;
    const { width, height } = this.block;
    // Damaged files can have no arithmetic here
    this.plain = undefined;

    for (let top = 0; top < height; top += 4) {
      const bottom = Math.min(top + 4, height);

      for (let x = 0; x < width; x++) {
        const first = (top + 1) * stride + x + 1;
        let y = top;
        let isFound = false;

        if (bottom - top === 4) {
          const last = first + stride * 3;
          const all =
            flags[first] |
            flags[first + stride] |
            flags[first + stride * 2] |
            (isCausal ? flags[last] & WITHOUT_BELOW : flags[last]);

          if (!(all & (AROUND | FOUND | SEEN))) {
            if (!this.bit(RUNS)) {
              continue;
            }

            y += this.bit(EVEN) * 2;
            y += this.bit(EVEN);
            isFound = true;
          }
        }

        for (; y < bottom; y++) {
          const at = (y + 1) * stride + x + 1;
          const known = isCausal && y === top + 3 ? flags[at] & WITHOUT_BELOW : flags[at];

          if (!isFound && (known & (FOUND | SEEN) || !this.bit(zeros[known & AROUND]))) {
            continue;
          }

          isFound = false;
          this.find(at, y * width + x, known, one);
        }
      }
    }

    for (let i = 0; i < flags.length; i++) {
      flags[i] &= ~SEEN;
    }

    if (this.style & STYLE.marks) {
      for (let i = 0; i < 4; i++) {
        this.bit(EVEN);
      }
    }
  }
}
