/** Drawings that are repeated (ISO 32000-1, 8.7.3). */

import { PdfError } from "../syntax/errors";
import { PdfDict, PdfName } from "../syntax/values";
import type { Canvas } from "./canvas";
import type { Color } from "./color";
import type { Gradient } from "./gradient";
import type { Matrix } from "./matrix";

/** A drawing that is repeated until the area is full */
export interface Pattern {
  /** Draws it once, with its top left corner at 0, 0 */
  tile: (canvas: Canvas) => void;
  /** Of one of them. What is drawn outside of it cannot be seen */
  width: number;
  height: number;
  /** Where one of them starts, from the top left corner of what is filled. Defaults to 0 */
  x?: number;
  y?: number;
}

export const isPattern = (fill: Color | Gradient | Pattern): fill is Pattern =>
  typeof fill === "object" && "tile" in fill;

/** @param matrix From the units of the tile to those that the content around it starts with */
export function patternDict({ width, height }: Pattern, matrix: Matrix, resources: PdfDict) {
  return new PdfDict({
    Type: PdfName.of("Pattern"),
    PatternType: 1,
    // It has colors of its own, and the same distance everywhere
    PaintType: 1,
    TilingType: 1,
    BBox: [0, 0, width, height],
    XStep: width,
    YStep: height,
    Matrix: matrix.toArray(),
    Resources: resources,
  });
}

export function checkPattern({ width, height }: Pattern): void {
  if (!(width > 0 && height > 0)) {
    throw new PdfError("invalid-use", `A tile cannot be ${width} × ${height} large`);
  }
}
