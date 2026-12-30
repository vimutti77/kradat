/** The pictures inside of JBIG2 pictures, and how they are put on each other (ITU-T T.88, chapter 6). */

import { PdfError } from "../syntax/errors";
import { PdfDict } from "../syntax/values";
import type { ArithmeticDecoder } from "./arithmetic";
import { rowSize } from "./compress-pixels";
import { decodeFax, type FaxResult } from "./fax";

/**
 * What every picture can take, and what none can if the caller does not allow more. A page of A4 with
 * 1200 dpi has 2 ** 27 pixels
 */
const SMALL = 2 ** 26;
const MAX_PIXELS = 2 ** 30;

export const damaged = (what: string): PdfError =>
  new PdfError("invalid-file", `A JBIG2 image is damaged: ${what}`);

/** Counts the pixels of all parts, so that small files cannot keep a program busy for hours. */
export class PixelBudget {
  private left: number;
  private readonly isLimited: boolean;

  /**
   * @param size How many pixels the picture has
   * @param isAllowed Whether the caller has said that it can have so many
   */
  constructor(size: number, isAllowed = false) {
    const enough = SMALL + size * 4;

    this.isLimited = !isAllowed && enough > MAX_PIXELS;
    this.left = this.isLimited ? MAX_PIXELS : enough;
  }

  take(width: number, height: number): void {
    // Rows without pixels take time as well
    this.left -= (width + 1) * (height + 1);

    if (this.left < 0) {
      const hint = this.isLimited ? ". To allow more, use a larger `maxPixels`" : "";

      throw new PdfError("too-large", `A JBIG2 image has parts that are too large${hint}`);
    }
  }
}

/** How pixels are put on those that are there: 0 or, 1 and, 2 exclusive or, 3 the same, 4 instead of them */
export type Operator = number;

/** A black and white picture, with a byte for each pixel. 1 is black */
export class Bitmap {
  readonly data: Uint8Array;

  constructor(
    readonly width: number,
    readonly height: number,
    budget: PixelBudget,
  ) {
    budget.take(width, height);
    this.data = new Uint8Array(width * height);
  }

  /** Pixels around the picture are white */
  at(x: number, y: number): number {
    return x >= 0 && x < this.width && y >= 0 && y < this.height
      ? this.data[y * this.width + x]
      : 0;
  }

  /** Put another picture on this one. */
  draw(other: Bitmap, left: number, top: number, operator: Operator): void {
    const { data, width } = this;
    const [fromX, toX] = [Math.max(left, 0), Math.min(left + other.width, width)];
    const [fromY, toY] = [Math.max(top, 0), Math.min(top + other.height, this.height)];

    if (fromX >= toX) {
      return;
    }

    for (let y = fromY; y < toY; y++) {
      const row = y * width;
      const otherRow = (y - top) * other.width - left;

      if (operator > 3) {
        data.set(other.data.subarray(otherRow + fromX, otherRow + toX), row + fromX);
      } else if (operator === 0) {
        // On its own, because it is what most pictures do for all of their pixels
        for (let x = fromX; x < toX; x++) {
          data[row + x] |= other.data[otherRow + x];
        }
      } else {
        for (let x = fromX; x < toX; x++) {
          const pixel = other.data[otherRow + x];

          data[row + x] =
            operator === 1 ? data[row + x] & pixel : data[row + x] ^ pixel ^ (operator & 1);
        }
      }
    }
  }

  /** A part of the picture */
  crop(left: number, top: number, width: number, height: number, budget: PixelBudget): Bitmap {
    const part = new Bitmap(width, height, budget);

    part.draw(this, -left, -top, 4);

    return part;
  }
}

/** A pixel that a picture chooses to look at: how far it is from the one that is decoded */
export type Neighbor = readonly [x: number, y: number];

/**
 * Which pixels around one tell what it could be (figures 3 to 6). They are three rows: two above, and
 * what is left of it. Each has a number of pixels, and how many of them are right of the pixel.
 */
interface Template {
  rows: readonly [size: number, ahead: number][];
  /** Pixels of these rows that can be somewhere else, and their bits */
  movable: ReadonlyArray<readonly [neighbor: Neighbor, bit: number]>;
  /** What stands for a row that is the same as the one above it */
  same: number;
}

const TEMPLATES: readonly Template[] = [
  {
    rows: [
      [5, 2],
      [7, 3],
      [4, -1],
    ],
    movable: [
      [[3, -1], 4],
      [[-3, -1], 10],
      [[2, -2], 11],
      [[-2, -2], 15],
    ],
    same: 0x9b25,
  },
  {
    rows: [
      [4, 2],
      [6, 3],
      [3, -1],
    ],
    movable: [[[3, -1], 3]],
    same: 0x0795,
  },
  {
    rows: [
      [3, 1],
      [5, 2],
      [2, -1],
    ],
    movable: [[[2, -1], 2]],
    same: 0x00e5,
  },
  {
    rows: [
      [0, 0],
      [6, 2],
      [4, -1],
    ],
    movable: [[[2, -1], 4]],
    same: 0x0195,
  },
];

/** How many pixels a template lets pictures choose */
export const neighborCount = (template: number): number => TEMPLATES[template].movable.length;

export interface GenericOptions {
  template: number;
  /** As many as the template has */
  neighbors: readonly Neighbor[];
  /** Rows can say that they are the same as the one above */
  hasSameRows?: boolean;
  /** Pixels that are not there, and stay white */
  skip?: Bitmap;
}

/** What is known about the pixels around each other, which several pictures can share */
export const pixelContexts = (): Uint8Array => new Uint8Array(1 << 16);

/** A picture pixel by pixel (6.2). */
export function decodeGeneric(
  decoder: ArithmeticDecoder,
  contexts: Uint8Array,
  bitmap: Bitmap,
  { template, neighbors, hasSameRows, skip }: GenericOptions,
): void {
  const { rows, movable, same } = TEMPLATES[template];
  const [[size2, ahead2], [size1, ahead1], [size0]] = rows;
  const [mask2, mask1, mask0] = [(1 << size2) - 1, (1 << size1) - 1, (1 << size0) - 1];
  const { data, width, height } = bitmap;
  // Most pictures leave these pixels where they are, and then they need no extra work
  const moved = movable.flatMap(([[x, y], bit], i) => {
    const [otherX, otherY] = neighbors[i];

    return x === otherX && y === otherY ? [] : [{ x: otherX, y: otherY, bit }];
  });
  const keep = moved.reduce((mask, { bit }) => mask & ~(1 << bit), 0xffff);
  let isSame = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;

    if (hasSameRows) {
      isSame ^= decoder.bit(contexts, same);

      if (isSame) {
        if (y > 0) {
          data.copyWithin(row, row - width, row);
        }

        continue;
      }
    }

    let [above2, above1, left] = [0, 0, 0];

    for (let x = 0; x < ahead2; x++) {
      above2 = (above2 << 1) | bitmap.at(x, y - 2);
    }

    for (let x = 0; x < ahead1; x++) {
      above1 = (above1 << 1) | bitmap.at(x, y - 1);
    }

    for (let x = 0; x < width; x++) {
      const next2 = y > 1 && x + ahead2 < width ? data[row - width * 2 + x + ahead2] : 0;
      const next1 = y > 0 && x + ahead1 < width ? data[row - width + x + ahead1] : 0;

      above2 = ((above2 << 1) | next2) & mask2;
      above1 = ((above1 << 1) | next1) & mask1;

      let context = (above2 << (size1 + size0)) | (above1 << size0) | left;

      if (moved.length > 0) {
        context &= keep;

        for (const { x: stepX, y: stepY, bit } of moved) {
          context |= bitmap.at(x + stepX, y + stepY) << bit;
        }
      }

      const pixel = skip?.data[row + x] ? 0 : decoder.bit(contexts, context);

      data[row + x] = pixel;
      left = ((left << 1) | pixel) & mask0;
    }
  }
}

export interface RefinementOptions {
  /** 0 looks at 13 pixels, and 1 at 10 of them */
  template: number;
  /** For the first template: one pixel in the new picture, and one in the old one */
  neighbors: readonly Neighbor[];
  /** Rows can say that most of their pixels are those of the old picture */
  hasSameRows?: boolean;
}

/**
 * A picture that changes another one a little (6.3). It looks at the pixels around one in both of
 * them (figures 12 and 13).
 *
 * @param dx Where the old picture is in the new one
 */
export function decodeRefinement(
  decoder: ArithmeticDecoder,
  contexts: Uint8Array,
  bitmap: Bitmap,
  old: Bitmap,
  [dx, dy]: Neighbor,
  { template, neighbors, hasSameRows }: RefinementOptions,
): void {
  const { data, width, height } = bitmap;
  const [own, other] = neighbors;
  const isMoved = neighbors.some(([x, y]) => x !== -1 || y !== -1);
  let isSame = 0;

  for (let y = 0; y < height; y++) {
    if (hasSameRows) {
      isSame ^= decoder.bit(contexts, template ? 0x80 : 0x100);
    }

    // Three pixels of each row: left of the pixel, at it, and right of it
    const oldY = y - dy;
    const start = (row: number): number => (old.at(-1 - dx, row) << 1) | old.at(-dx, row);
    let [above, left] = [bitmap.at(0, y - 1), 0];
    let [first, second, third] = [start(oldY - 1), start(oldY), start(oldY + 1)];

    for (let x = 0; x < width; x++) {
      const next = x + 1 - dx;

      above = ((above << 1) | bitmap.at(x + 1, y - 1)) & 7;
      first = ((first << 1) | old.at(next, oldY - 1)) & 7;
      second = ((second << 1) | old.at(next, oldY)) & 7;
      third = ((third << 1) | old.at(next, oldY + 1)) & 7;

      if (isSame && first === second && second === third && (first === 0 || first === 7)) {
        // All around it have the same color
        left = first & 1;
      } else if (template) {
        left = decoder.bit(
          contexts,
          ((first & 2) << 8) | (second << 6) | ((third & 3) << 4) | (above << 1) | left,
        );
      } else {
        let context = (first << 10) | (second << 7) | (third << 4) | (above << 1) | left;

        if (isMoved) {
          context &= ~0x1008;
          context |= bitmap.at(x + own[0], y + own[1]) << 3;
          context |= old.at(x - dx + other[0], oldY + other[1]) << 12;
        }

        left = decoder.bit(contexts, context);
      }

      data[y * width + x] = left;
    }
  }
}

const FAX = new PdfDict({ K: -1, BlackIs1: true });

/** A picture in the form of fax machines. */
export function decodeFaxBitmap(data: Uint8Array, bitmap: Bitmap): FaxResult {
  const { width, height } = bitmap;

  if (width === 0 || height === 0) {
    return { end: 0, isWhole: true };
  }

  const pixels = new Uint8Array(rowSize(width, 1) * height).fill(0xff);
  const result = decodeFax(data, FAX, width, pixels);

  unpack(pixels, bitmap);

  return result;
}

/** Fill a picture from rows with a bit for each pixel. */
export function unpack(pixels: Uint8Array, { width, height, data }: Bitmap): void {
  const size = rowSize(width, 1);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data[y * width + x] = (pixels[y * size + (x >> 3)] >> (7 - (x & 7))) & 1;
    }
  }
}

/** Numbers instead of pixels: a picture for each of their bits, the highest one first (annex C). */
export function decodeGrays(
  size: { width: number; height: number; bits: number },
  decodePlane: (plane: Bitmap) => void,
  budget: PixelBudget,
): Uint32Array {
  const { width, height, bits } = size;

  budget.take(width * 4, height);

  const values = new Uint32Array(width * height);
  let above: Bitmap | undefined;

  for (let i = 0; i < bits; i++) {
    const plane = new Bitmap(width, height, budget);

    decodePlane(plane);

    // Each says only what is different from the one before
    if (above) {
      plane.draw(above, 0, 0, 2);
    }

    for (let at = 0; at < values.length; at++) {
      values[at] = values[at] * 2 + plane.data[at];
    }

    above = plane;
  }

  return values;
}

/** How many bits are needed to tell so many things apart */
export const bitsFor = (count: number): number => (count > 1 ? 32 - Math.clz32(count - 1) : 0);
