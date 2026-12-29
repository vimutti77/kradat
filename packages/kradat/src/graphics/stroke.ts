/** How lines look (ISO 32000-1, 8.4.3). */

import { PdfError } from "../syntax/errors";
import type { StrokeOptions } from "./canvas";
import type { ContentWriter } from "./content";

const CAPS = { butt: 0, round: 1, square: 2 };
const JOINS = { miter: 0, round: 1, bevel: 2 };

/** What is not in the options stays as it is at the start of a page. */
export function setStroke(out: ContentWriter, options: StrokeOptions): void {
  const { stroke, strokeWidth = 1, dash, dashOffset = 0 } = options;
  const { cap = "butt", join = "miter", miterLimit } = options;

  if (stroke) {
    out.color(stroke, "stroke");
  }

  if (!(strokeWidth >= 0)) {
    throw new PdfError("invalid-use", `A line cannot be ${strokeWidth} wide`);
  }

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
    if (!(miterLimit >= 1)) {
      throw new PdfError("invalid-use", `The limit of a miter is 1 or more, not ${miterLimit}`);
    }

    out.op("M", miterLimit);
  }

  if (dash?.length) {
    if (dash.some(length => !(length >= 0)) || dash.every(length => length === 0)) {
      throw new PdfError("invalid-use", `Not lengths of dashes: ${dash.join(", ")}`);
    }

    out.value([...dash]).op("d", dashOffset);
  }
}
