/** Drawings that are repeated (ISO 32000-1, 8.7.3). */

import { PdfDict, PdfName } from "../syntax/values";
import type { Canvas } from "./canvas";
import type { Color } from "./color";
import { roundMatrix } from "./content";
import type { Gradient } from "./gradient";
import type { Matrix } from "./matrix";

/** A drawing that is repeated until the area is full */
export interface Pattern {
  /** Draws it once, with its top left corner at 0, 0 */
  pattern: (canvas: Canvas) => void;
  /** How wide one of them is. What is drawn outside of it cannot be seen */
  width: number;
  /** How high one of them is */
  height: number;
  /** Where one of them starts, as seen from the left edge of what is filled. Defaults to 0 */
  x?: number;
  /** Where one of them starts, as seen from the top edge of what is filled. Defaults to 0 */
  y?: number;
}

export const isPattern = (fill: Color | Gradient | Pattern): fill is Pattern =>
  typeof fill === "object" && "pattern" in fill;

/** @param matrix From the units of the drawing to those that the content around it starts with */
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
    Matrix: roundMatrix(matrix),
    Resources: resources,
  });
}
