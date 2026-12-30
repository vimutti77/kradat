/** Sizes of paper, in points: 1/72 of an inch. */

import { toNumber } from "../graphics/matrix";
import { type Reporter, reportValue, wordOf } from "../syntax/errors";

export const PAGE_SIZES = {
  a0: [2383.94, 3370.39],
  a1: [1683.78, 2383.94],
  a2: [1190.55, 1683.78],
  a3: [841.89, 1190.55],
  a4: [595.28, 841.89],
  a5: [419.53, 595.28],
  a6: [297.64, 419.53],
  b4: [708.66, 1000.63],
  b5: [498.9, 708.66],
  letter: [612, 792],
  legal: [612, 1008],
  tabloid: [792, 1224],
} as const;

/** The name of a paper size */
export type PageSizeName = keyof typeof PAGE_SIZES;

/** The size of a page: a name, or its width and height in points. */
export type PageSize = PageSizeName | { width: number; height: number };

const INSTEAD = ". It has the size a4 instead";

/** The size of a new page: a4 if nobody said anything else that can be. */
export function sizeOf(
  size: PageSize | undefined,
  landscape: boolean | undefined,
  reporter: Reporter,
): { width: number; height: number } {
  const [width, height] = numbersOf(size, reporter);

  return landscape
    ? { width: Math.max(width, height), height: Math.min(width, height) }
    : { width, height };
}

function numbersOf(
  size: PageSize | undefined,
  reporter: Reporter,
): readonly [width: number, height: number] {
  if (typeof size !== "object" || size === null) {
    return PAGE_SIZES[wordOf(PAGE_SIZES, size, "size of a page", reporter, INSTEAD) ?? "a4"];
  }

  const [width, height] = [size.width, size.height].map(toNumber);

  if (width > 0 && height > 0 && width < Infinity && height < Infinity) {
    return [width, height];
  }

  reportValue(reporter, `A page cannot be ${width} × ${height}`, INSTEAD);

  return PAGE_SIZES.a4;
}

/**
 * Convert millimeters into points, the unit of all sizes and positions.
 *
 * @param value The length in millimeters
 */
export const mm = (value: number): number => (toNumber(value) * 72) / 25.4;

/**
 * Convert inches into points, the unit of all sizes and positions.
 *
 * @param value The length in inches
 */
export const inch = (value: number): number => toNumber(value) * 72;
