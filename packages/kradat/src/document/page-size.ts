/** Sizes of paper, in points: 1/72 of an inch. */

import { PdfError } from "../syntax/errors";

const PAGE_SIZES = {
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

/** The name of a size of paper. */
export type PageSizeName = keyof typeof PAGE_SIZES;

/** The size of a page: a name, or its width and height in points. */
export type PageSize = PageSizeName | { width: number; height: number };

export function sizeOf(size: PageSize, landscape = false): { width: number; height: number } {
  const [width, height] = typeof size === "string" ? PAGE_SIZES[size] : [size.width, size.height];

  if (!(width > 0 && height > 0)) {
    throw new PdfError("invalid-use", `A page cannot be ${width} × ${height}`);
  }

  return landscape
    ? { width: Math.max(width, height), height: Math.min(width, height) }
    : { width, height };
}

/**
 * Turn millimeters into points, which all sizes and positions are in.
 *
 * @param value How many millimeters
 */
export const mm = (value: number): number => (value * 72) / 25.4;

/**
 * Turn inches into points, which all sizes and positions are in.
 *
 * @param value How many inches
 */
export const inch = (value: number): number => value * 72;
