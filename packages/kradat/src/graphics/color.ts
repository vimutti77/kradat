/** Colors, with components from 0 to 1. */

import { PdfError } from "../syntax/errors";

export type Color =
  /** As in CSS: `#f00` or `#ff0000` */
  | `#${string}`
  /** From 0 for black to 1 for white */
  | { gray: number }
  | { rgb: readonly [red: number, green: number, blue: number] }
  /** For printing: cyan, magenta, yellow and black ink */
  | { cmyk: readonly [cyan: number, magenta: number, yellow: number, black: number] };

/** The components of a color: one for gray, three for RGB, four for CMYK. */
export function componentsOf(color: Color): readonly number[] {
  if (typeof color === "string") {
    return parseHex(color);
  }

  const components = "gray" in color ? [color.gray] : "rgb" in color ? color.rgb : color.cmyk;

  if (components.some(value => !(value >= 0 && value <= 1))) {
    throw new PdfError(
      "invalid-use",
      `The components of a color go from 0 to 1, not ${components.join(", ")}`,
    );
  }

  return components;
}

function parseHex(color: string): number[] {
  const digits = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color)?.[1];

  if (digits === undefined) {
    throw new PdfError("invalid-use", `Not a color: ${color}. Write #rgb or #rrggbb`);
  }

  const value = parseInt(digits, 16);

  return digits.length === 3
    ? // Each digit stands for two
      [part((value >> 8) * 17), part(((value >> 4) & 15) * 17), part((value & 15) * 17)]
    : [part(value >> 16), part((value >> 8) & 255), part(value & 255)];
}

/** From 0 to 1. Rounded, because more digits only make files larger */
const part = (byte: number): number => Math.round((byte / 255) * 1e4) / 1e4;

/** The color of an array as annotations have it. Undefined for none. */
export function colorFrom(numbers: readonly number[] | undefined): Color | undefined {
  // Some files have more than there can be, and viewers take that for all of it
  const components = numbers?.map(value => Math.min(1, Math.max(0, value)));

  switch (components?.length) {
    case 1:
      return { gray: components[0] };
    case 3:
      return { rgb: [components[0], components[1], components[2]] };
    case 4:
      return { cmyk: [components[0], components[1], components[2], components[3]] };
    default:
      return undefined;
  }
}
