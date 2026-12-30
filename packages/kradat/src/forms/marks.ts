/** The signs in check boxes and radio buttons (ISO 32000-1, 12.7.4.2). */

import type { Canvas } from "../graphics/canvas";
import type { Color } from "../graphics/color";
import { drawEllipse, drawPath } from "../graphics/draw-shapes";
import { type Reporter, wordOf } from "../syntax/errors";
import { drawFrame, type Frame, innerBox } from "./frame";

/** The mark in a checkbox or a radio button that is on */
export type MarkStyle = "check" | "cross" | "circle" | "square" | "diamond" | "star";

/**
 * Files name a sign by its code in the font ZapfDingbats. The font itself is not needed, and
 * documents for years to come must not need it. So the signs are drawn, 100 wide and high.
 */
const SIGNS: Record<MarkStyle, readonly [code: string, path: string]> = {
  check: ["4", "M0 56L15 41L37 63L85 5L100 17L39 95Z"],
  cross: ["8", "M0 14L14 0L50 36L86 0L100 14L64 50L100 86L86 100L50 64L14 100L0 86L36 50Z"],
  circle: ["l", ""],
  square: ["n", "M0 0H100V100H0Z"],
  diamond: ["u", "M50 0L100 50L50 100L0 50Z"],
  star: ["H", "M50 0L62 36L100 36L69 59L81 95L50 73L19 95L31 59L0 36L38 36Z"],
};

const isStyle = (name: string): name is MarkStyle => Object.hasOwn(SIGNS, name);

/** The sign that somebody wants. Undefined for one that there is not */
export const markStyleOf = (
  style: MarkStyle | undefined,
  reporter: Reporter,
): MarkStyle | undefined => wordOf(SIGNS, style, "mark of a field", reporter);

export const codeOfMark = (style: MarkStyle): string => SIGNS[style][0];

export const markOfCode = (code: string | undefined): MarkStyle | undefined =>
  Object.keys(SIGNS)
    .filter(isStyle)
    .find(style => SIGNS[style][0] === code);

export interface MarkLook {
  style: MarkStyle;
  color: Color;
  /** 0 to fill the field */
  size: number;
  /** For radio buttons */
  isRound: boolean;
}

/** Draw a button, with its sign if it is on. */
export function drawButton(canvas: Canvas, frame: Frame, look: MarkLook, isOn: boolean): void {
  const { width, height } = innerBox(frame);
  const { style, color, isRound } = look;

  drawFrame(canvas, frame, isRound);

  if (!isOn) {
    return;
  }

  if (style === "circle") {
    drawEllipse(
      canvas,
      { x: frame.width / 2, y: frame.height / 2, radius: Math.min(width, height) / 4 },
      { fill: color },
    );

    return;
  }

  // The signs of the font are about as high as 7 tenths of its size
  const side = look.size ? look.size * 0.7 : Math.min(width, height) * 0.85;

  drawPath(canvas, SIGNS[style][1], {
    x: (frame.width - side) / 2,
    y: (frame.height - side) / 2,
    scale: side / 100,
    fill: color,
  });
}
