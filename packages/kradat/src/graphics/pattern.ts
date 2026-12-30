/** Drawings that are repeated (ISO 32000-1, 8.7.3). */

import { PdfDict, PdfName } from "../syntax/values";
import type { Canvas } from "./canvas";
import type { Color } from "./color";
import { roundMatrix } from "./content";
import type { Gradient } from "./gradient";
import type { Matrix } from "./matrix";

/** A pattern: a drawing that repeats until the area is full */
export interface Pattern {
  /** Draws one tile, with its top left corner at 0, 0 */
  pattern: (canvas: Canvas) => void;
  /** The width of a tile. Everything outside of the tile is cut off */
  width: number;
  /** The height of a tile */
  height: number;
  /** The left edge of the first tile, from the left edge of the area. Defaults to 0 */
  x?: number;
  /** The top edge of the first tile, from the top edge of the area. Defaults to 0 */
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
