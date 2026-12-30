/** The colors and lines of what is drawn (ISO 32000-1, 8.4.3 and 8.6.8). */

import { PdfRef } from "../syntax/values";
import type { Canvas, DrawingTarget, StrokeOptions } from "./canvas";
import { type Color, componentsOf } from "./color";
import { PlacedGradient } from "./gradient";
import { seenArea } from "./paint";

const CAPS = { butt: 0, round: 1, square: 2 };
const JOINS = { miter: 0, round: 1, bevel: 2 };

/** @param color A reference is a pattern with colors of its own */
export function setColor(
  canvas: Canvas,
  { out, resources, matrix }: DrawingTarget,
  color: Color | PlacedGradient | PdfRef,
  use: "fill" | "stroke",
): void {
  const { context } = canvas;

  if (color instanceof PlacedGradient) {
    const pattern = context.gradients.patternOf(color, matrix, seenArea(canvas));

    out.pattern(resources.nameOf("Pattern", pattern), use);
  } else if (color instanceof PdfRef) {
    out.pattern(resources.nameOf("Pattern", color), use);
  } else {
    out.color(componentsOf(color, context), use);
  }
}

/**
 * Let as much be seen of what comes next as a gradient says. Gives its color without that.
 *
 * @param matrix From the units of the gradient to those that are drawn in now. Defaults to its own
 */
export function fadeAs(
  { context }: Canvas,
  { out, resources }: Pick<DrawingTarget, "out" | "resources">,
  gradient: PlacedGradient,
  matrix = gradient.matrix,
): PlacedGradient {
  if (gradient.mask) {
    const state = context.gradients.stateOf(gradient.mask, matrix);

    out.op("gs", `/${resources.nameOf("ExtGState", state)}`);
  }

  return gradient.opaque;
}

/**
 * What is not in the options stays as it is at the start of a page.
 *
 * @param options What `strokeOf()` gives
 */
export function setStroke(
  canvas: Canvas,
  target: DrawingTarget,
  options: StrokeOptions,
  stroke: Color | PlacedGradient,
): void {
  const { out } = target;
  const { strokeWidth = 1, dash, dashOffset = 0 } = options;
  const { cap = "butt", join = "miter", miterLimit } = options;

  setColor(canvas, target, stroke, "stroke");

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
