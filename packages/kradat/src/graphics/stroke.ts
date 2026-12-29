/** The colors and lines of what is drawn (ISO 32000-1, 8.4.3 and 8.6.8). */

import { PdfRef } from "../syntax/values";
import type { DrawingTarget, StrokeOptions } from "./canvas";
import { type Color, componentsOf } from "./color";
import type { DrawingContext } from "./context";
import { PlacedGradient } from "./gradient";

const CAPS = { butt: 0, round: 1, square: 2 };
const JOINS = { miter: 0, round: 1, bevel: 2 };

/** @param color A reference is a pattern with colors of its own */
export function setColor(
  { out, resources, matrix }: DrawingTarget,
  context: DrawingContext,
  color: Color | PlacedGradient | PdfRef,
  use: "fill" | "stroke",
): void {
  if (color instanceof PlacedGradient) {
    out.pattern(resources.nameOf("Pattern", context.gradients.patternOf(color, matrix)), use);
  } else if (color instanceof PdfRef) {
    out.pattern(resources.nameOf("Pattern", color), use);
  } else {
    out.color(componentsOf(color, context), use);
  }
}

/**
 * What is not in the options stays as it is at the start of a page.
 *
 * @param options What `strokeOf()` gives
 */
export function setStroke(
  target: DrawingTarget,
  context: DrawingContext,
  options: StrokeOptions,
  stroke: Color | PlacedGradient,
): void {
  const { out } = target;
  const { strokeWidth = 1, dash, dashOffset = 0 } = options;
  const { cap = "butt", join = "miter", miterLimit } = options;

  setColor(target, context, stroke, "stroke");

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
    out.value([...dash]).op("d", dashOffset);
  }
}
