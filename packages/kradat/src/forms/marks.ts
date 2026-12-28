/** The signs in check boxes and radio buttons (ISO 32000-1, 12.7.4.2). */

import { Font } from "../fonts/font";
import type { Canvas } from "../graphics/canvas";
import type { Color } from "../graphics/color";
import { layoutText } from "../graphics/text-layout";
import { drawFrame, type Frame, innerBox } from "./frame";

export type MarkStyle = "check" | "cross" | "circle" | "square" | "diamond" | "star";

/** Files name a sign by its code in the font ZapfDingbats */
const SIGNS: Record<MarkStyle, readonly [code: string, char: string]> = {
  check: ["4", "\u2714"],
  cross: ["8", "\u2718"],
  circle: ["l", "\u25cf"],
  square: ["n", "\u25a0"],
  diamond: ["u", "\u25c6"],
  star: ["H", "\u2605"],
};

const isStyle = (name: string): name is MarkStyle => Object.hasOwn(SIGNS, name);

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
    canvas.drawEllipse({
      x: frame.width / 2,
      y: frame.height / 2,
      radius: Math.min(width, height) / 4,
      fill: color,
    });

    return;
  }

  const font = Font.standard("ZapfDingbats");
  const sample = layoutText(SIGNS[style][1], { font, size: 100, color });
  // The signs are about as high as 7 tenths of the font size
  const size = look.size || Math.min(height / 0.8, (100 * width) / sample.width);
  const layout = layoutText(SIGNS[style][1], { font, size, color });

  canvas.drawText(layout, {
    x: (frame.width - layout.width) / 2,
    y: frame.height / 2 + size * 0.35,
    baseline: true,
  });
}
