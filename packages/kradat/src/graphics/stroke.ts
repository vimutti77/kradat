/** The colors and lines of what is drawn (ISO 32000-1, 8.4.3 and 8.6.8). */

import { PdfError } from "../syntax/errors";
import { PdfRef } from "../syntax/values";
import type { DrawingTarget, StrokeOptions } from "./canvas";
import type { Color } from "./color";
import { type DocumentGradients, PlacedGradient } from "./gradient";

const CAPS = { butt: 0, round: 1, square: 2 };
const JOINS = { miter: 0, round: 1, bevel: 2 };

/** @param color A reference is a pattern with colors of its own */
export function setColor(
  { out, resources, matrix }: DrawingTarget,
  gradients: DocumentGradients,
  color: Color | PlacedGradient | PdfRef,
  use: "fill" | "stroke",
): void {
  if (color instanceof PlacedGradient) {
    out.pattern(resources.nameOf("Pattern", gradients.patternOf(color, matrix)), use);
  } else if (color instanceof PdfRef) {
    out.pattern(resources.nameOf("Pattern", color), use);
  } else {
    out.color(color, use);
  }
}

/** What is not in the options stays as it is at the start of a page. */
export function setStroke(
  target: DrawingTarget,
  gradients: DocumentGradients,
  options: StrokeOptions,
  stroke: Color | PlacedGradient,
): void {
  const { out } = target;
  const { strokeWidth = 1, dash, dashOffset = 0 } = options;
  const { cap = "butt", join = "miter", miterLimit } = options;

  if (!(strokeWidth >= 0)) {
    throw new PdfError("invalid-use", `A line cannot be ${strokeWidth} wide`);
  }

  if (miterLimit !== undefined && !(miterLimit >= 1)) {
    throw new PdfError("invalid-use", `The limit of a miter is 1 or more, not ${miterLimit}`);
  }

  setColor(target, gradients, stroke, "stroke");

  if (strokeWidth !== 1) {
    out.op("w", strokeWidth);
  }

  if (cap !== "butt") {
    out.op("J", CAPS[cap]);
  }

  if (join !== "miter") {
    out.op("j", JOINS[join]);
  }

  if (miterLimit !== undefined) {
    out.op("M", miterLimit);
  }

  if (dash?.length) {
    if (dash.some(length => !(length >= 0)) || dash.every(length => length === 0)) {
      throw new PdfError("invalid-use", `Not lengths of dashes: ${dash.join(", ")}`);
    }

    out.value([...dash]).op("d", dashOffset);
  }
}
