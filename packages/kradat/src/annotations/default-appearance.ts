/** How viewers write text that people type, as `/DA` says it (ISO 32000-1, 12.7.3.3). */

import { type Color, colorFrom, componentsOf } from "../graphics/color";
import { ContentWriter } from "../graphics/content";
import { readContent } from "../graphics/read-content";
import type { Reporter } from "../syntax/errors";
import { PdfName, PdfString } from "../syntax/values";

export interface DefaultAppearance {
  /** The name of the font in the resources of the form */
  font: string | undefined;
  /** 0 to choose the size so that the text fits */
  size: number;
  color: Color;
}

export function readDefaultAppearance(source: PdfString | undefined): DefaultAppearance {
  const look: DefaultAppearance = { font: undefined, size: 0, color: "#000" };

  readContent(source?.bytes ?? new Uint8Array(0), (operator, operands) => {
    const numbers = operands.filter(operand => typeof operand === "number");

    if (operator === "Tf") {
      const [font] = operands;

      look.font = font instanceof PdfName ? font.text : undefined;
      look.size = Math.abs(numbers[0] ?? 0);
    } else if (["g", "rg", "k"].includes(operator)) {
      look.color = colorFrom(numbers.map(value => Math.min(1, Math.max(0, value)))) ?? look.color;
    }
  });

  return look;
}

export function writeDefaultAppearance(
  { font = "Helv", size, color }: DefaultAppearance,
  reporter: Reporter,
): PdfString {
  const { bytes } = new ContentWriter()
    .value(PdfName.of(font))
    .op("Tf", size)
    .color(componentsOf(color, reporter), "fill");

  // Viewers look for the operators, and some do so only within one line
  return new PdfString(bytes.subarray(0, -1).map(byte => (byte === 0x0a ? 0x20 : byte)));
}
