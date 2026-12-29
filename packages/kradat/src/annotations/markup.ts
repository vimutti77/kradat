/** Draws lines and areas that mark text (ISO 32000-1, 12.5.6.10). */

import type { Canvas } from "../graphics/canvas";
import type { Color } from "../graphics/color";
import { drawLine, drawPath } from "../graphics/draw-shapes";
import type { Point } from "../graphics/matrix";
import { type Reporter, reportValue } from "../syntax/errors";
import type { Quad } from "../text/page-text";

/** How text is marked. The names are those of PDF files (ISO 32000-1, 12.5.6.10). */
export type MarkupStyle =
  /** With a color behind the letters */
  | "Highlight"
  /** With a line below */
  | "Underline"
  /** With a line through the letters */
  | "StrikeOut"
  /** With a line below that goes up and down, as for spelling mistakes */
  | "Squiggly";

const STYLES: readonly string[] = [
  "Highlight",
  "Underline",
  "StrikeOut",
  "Squiggly",
] satisfies MarkupStyle[];

export function markupStyleOf(style: MarkupStyle = "Highlight", reporter: Reporter): MarkupStyle {
  if (STYLES.includes(style)) {
    return style;
  }

  reportValue(
    reporter,
    `There is no style "${style}", only ${STYLES.join(", ")}`,
    ". It is Highlight instead",
  );

  return "Highlight";
}

export interface MarkupLook {
  style: string;
  color?: Color;
  opacity?: number;
}

export const markupColor = (style: string): Color =>
  style === "Highlight" ? "#ffe100" : "#e00000";

/** Where lines go: 0 is the top of the text, and 1 the bottom */
const LINE_AT: Record<string, number> = { Underline: 0.93, Squiggly: 0.93, StrikeOut: 0.6 };

export function drawMarkup(canvas: Canvas, quads: readonly Quad[], look: MarkupLook): void {
  const { style, color = markupColor(style), opacity } = look;

  for (const quad of quads) {
    const [topLeft, topRight, , bottomLeft] = quad;
    const width = Math.hypot(topRight.x - topLeft.x, topRight.y - topLeft.y);
    const height = Math.hypot(bottomLeft.x - topLeft.x, bottomLeft.y - topLeft.y);
    /** A point of the text: 0 to 1 from left to right, and from top to bottom */
    const at = (along: number, down: number): Point => ({
      x: topLeft.x + along * (topRight.x - topLeft.x) + down * (bottomLeft.x - topLeft.x),
      y: topLeft.y + along * (topRight.y - topLeft.y) + down * (bottomLeft.y - topLeft.y),
    });

    if (style === "Highlight") {
      // The letters stay as dark as they are
      drawPath(canvas, `${pathOf(quad)} Z`, { fill: color, opacity, blend: "Multiply" });
      continue;
    }

    const line = LINE_AT[style] ?? 1;
    const stroke = { stroke: color, strokeWidth: height * 0.06, opacity };

    if (style === "Squiggly") {
      const steps = Math.max(2, Math.round(width / (height * 0.12)));
      const points = Array.from({ length: steps + 1 }, (_, i) =>
        at(i / steps, line + (i % 2 === 0 ? 0.04 : -0.04)),
      );

      drawPath(canvas, pathOf(points), stroke);
    } else {
      drawLine(canvas, { from: at(0, line), to: at(1, line), ...stroke });
    }
  }
}

export const pathOf = (points: readonly Point[]): string =>
  points.map(({ x, y }, i) => `${i === 0 ? "M" : "L"} ${x} ${y}`).join(" ");
