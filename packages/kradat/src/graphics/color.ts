/** Colors, with components from 0 to 1. */

import { inFull, type Reporter, reportValue } from "../syntax/errors";

export type Color =
  /** As in CSS: `#f00` or `#ff0000` */
  | `#${string}`
  /** From 0 for black to 1 for white */
  | { readonly gray: number }
  | { readonly rgb: readonly [red: number, green: number, blue: number] }
  /** For printing: cyan, magenta, yellow and black ink */
  | { readonly cmyk: readonly [cyan: number, magenta: number, yellow: number, black: number] };

/**
 * The components of a color: one for gray, three for RGB, four for CMYK. Colors often come from data, so
 * one that cannot be is no reason to stop.
 */
export function componentsOf(color: Color, reporter: Reporter): readonly number[] {
  return validComponents(color, reporter, ". Kradat uses black instead") ?? [0, 0, 0];
}

/**
 * The same color, or the nearest one that there is. Undefined if nobody can say which one is meant, so
 * that the color around it counts.
 *
 * @param outcome What happens then, to tell it
 */
export function colorOf(
  color: Color,
  reporter: Reporter,
  outcome = ". Kradat ignores it",
): Color | undefined {
  let isWrong = false;

  const components = validComponents(
    color,
    {
      report: (...report) => {
        isWrong = true;
        reporter.report(...report);
      },
    },
    outcome,
  );

  return isWrong ? colorFrom(components) : color;
}

/**
 * @param color Without TypeScript, it can be anything
 * @param outcome What happens if it is none, to tell it
 */
function validComponents(
  color: unknown,
  reporter: Reporter,
  outcome: string,
): readonly number[] | undefined {
  const components = typeof color === "string" ? parseHex(color) : partsOf(color);

  if (!components) {
    const given = typeof color === "string" ? color : inFull(color);

    reportValue(reporter, `This is not a color: ${given}. Write #rgb or #rrggbb`, outcome);

    return undefined;
  }

  if (components.every(value => value >= 0 && value <= 1)) {
    return components;
  }

  reportValue(
    reporter,
    `The parts of a color go from 0 to 1, and cannot be ${components.join(", ")}`,
    ". Kradat uses the nearest numbers instead",
  );

  return components.map(nearest);
}

/** The components of an object. Undefined if it is none, or has too few or too many of them. */
function partsOf(color: unknown): readonly number[] | undefined {
  const { gray, rgb, cmyk } = (color ?? {}) as Partial<Record<"gray" | "rgb" | "cmyk", unknown>>;
  const [parts, count] =
    gray === undefined ? (rgb === undefined ? [cmyk, 4] : [rgb, 3]) : [[gray], 1];

  return Array.isArray(parts) &&
    parts.length === count &&
    parts.every((part): part is number => typeof part === "number")
    ? parts
    : undefined;
}

/** Whether white is easier to read on a color than black. */
export function isDark(color: Color, reporter: Reporter): boolean {
  const components = componentsOf(color, reporter);
  // The light that the inks leave (10.3.5)
  const [red, green = red, blue = red] =
    components.length === 4
      ? components.slice(0, 3).map(ink => 1 - Math.min(1, ink + components[3]))
      : components;

  // How bright it is as gray (10.3.3)
  return 0.3 * red + 0.59 * green + 0.11 * blue < 0.5;
}

/** The components of gray or RGB as those of CMYK, with as much black ink as possible (10.3.3 and 10.3.4). */
export function toInk([red, green = red, blue = red]: readonly number[]): number[] {
  const white = Math.max(red, green, blue);

  return [white - red, white - green, white - blue, 1 - white].map(round);
}

function parseHex(color: string): number[] | undefined {
  const digits = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color)?.[1];

  if (digits === undefined) {
    return undefined;
  }

  const value = parseInt(digits, 16);

  return digits.length === 3
    ? // Each digit stands for two
      [part((value >> 8) * 17), part(((value >> 4) & 15) * 17), part((value & 15) * 17)]
    : [part(value >> 16), part((value >> 8) & 255), part(value & 255)];
}

/** A number from 0 to 1 */
const nearest = (value: number): number => Math.min(1, Math.max(0, value || 0));

/** More digits only make files larger */
const round = (value: number): number => Math.round(value * 1e4) / 1e4;

/** From 0 to 1 */
const part = (byte: number): number => round(byte / 255);

/** The color of an array as annotations have it. Undefined for none. */
export function colorFrom(numbers: readonly number[] | undefined): Color | undefined {
  // Some files have more than there can be, and viewers take that for all of it
  const components = numbers?.map(nearest);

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

/** Gray and CMYK in RGB, in the simple way that viewers do it as well (10.3). */
export function toRgb(components: readonly number[]): number[] {
  switch (components.length) {
    case 1:
      return [components[0], components[0], components[0]];
    case 4:
      return components.slice(0, 3).map(ink => 1 - Math.min(1, ink + components[3]));
    default:
      return [...components];
  }
}
