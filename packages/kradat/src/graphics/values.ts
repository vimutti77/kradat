/** What takes the place of values that cannot be. They often come from data, so production goes on. */

import { type Reporter, reportValue, wordOf, type Words } from "../syntax/errors";
import type { Canvas, DrawPathOptions, PictureOptions, Place, StrokeOptions } from "./canvas";
import type { TextLinkStyle } from "./text-layout";

/** The numbers that files have for them (tables 54 and 55) */
export const CAPS = { butt: 0, round: 1, square: 2 } satisfies Words<
  NonNullable<StrokeOptions["cap"]>
>;
export const JOINS = { miter: 0, round: 1, bevel: 2 } satisfies Words<
  NonNullable<StrokeOptions["join"]>
>;

const FILL_RULES: Words<NonNullable<DrawPathOptions["fillRule"]>> = {
  nonzero: true,
  evenodd: true,
};
const FITS: Words<NonNullable<PictureOptions["fit"]>> = {
  contain: true,
  cover: true,
  stretch: true,
};

/** What is inside where outlines are in each other */
export const fillRuleOf = (
  rule: DrawPathOptions["fillRule"],
  name: "fillRule" | "clipRule",
  reporter: Reporter,
): DrawPathOptions["fillRule"] => wordOf(FILL_RULES, rule, name, reporter);

/**
 * What to do with a picture that has other proportions than its place. It takes the canvas, because the
 * package for SVG files does not see the context of it.
 */
export const fitOf = (
  canvas: Canvas,
  fit: PictureOptions["fit"],
): NonNullable<PictureOptions["fit"]> =>
  wordOf(FITS, fit, "fit of a picture", canvas.context, ". It is contain instead") ?? "contain";

/**
 * Tell about a size that is with the place of something, where nothing looks at it. It is an option there,
 * and TypeScript does not say that to everybody.
 */
export function checkPlace(canvas: Canvas, place: Place): void {
  const sizes = (["width", "height"] as const).filter(name => place[name] !== undefined);

  if (sizes.length > 0) {
    reportValue(
      canvas.context,
      `Give the ${sizes.join(" and the ")} in the options, and not with x and y`,
      ". It does nothing there",
    );
  }
}

/** How links look. Undefined for what is no style, as if nobody had said anything. */
export function linkStyleOf(
  style: TextLinkStyle | undefined,
  reporter: Reporter,
): TextLinkStyle | undefined {
  // Without TypeScript, it can be anything
  const given: unknown = style ?? undefined;

  if (given === undefined || given === "auto" || given === false || typeof given === "object") {
    return style ?? undefined;
  }

  reportValue(
    reporter,
    `The linkStyle cannot be ${JSON.stringify(given)}, only "auto", false, or an object with a look`,
    ". It is as without it",
  );

  return undefined;
}

export function opacityOf(opacity: number | undefined, reporter: Reporter): number | undefined {
  if (opacity === undefined || (opacity >= 0 && opacity <= 1)) {
    return opacity;
  }

  const nearest = opacity < 0 ? 0 : 1;

  reportValue(
    reporter,
    `The opacity goes from 0 to 1, not ${opacity}`,
    `. It is ${nearest} instead`,
  );

  return nearest;
}

/** The options for a line, with a width and dashes that viewers can draw. */
export function strokeOf<T extends StrokeOptions>(options: T, reporter: Reporter): T {
  const { strokeWidth = 1, miterLimit = 10, dash } = options;
  const cap = wordOf(CAPS, options.cap, "cap of a line", reporter);
  const join = wordOf(JOINS, options.join, "join of a line", reporter);
  let result = cap === options.cap && join === options.join ? options : { ...options, cap, join };

  if (!(strokeWidth >= 0)) {
    reportValue(reporter, `A line cannot be ${strokeWidth} wide`, ". It is 1 wide instead");
    result = { ...result, strokeWidth: 1 };
  }

  if (!(miterLimit >= 1 && miterLimit < Infinity)) {
    reportValue(
      reporter,
      `The limit of a miter is 1 or more, not ${miterLimit}`,
      ". It is 10 instead",
    );
    result = { ...result, miterLimit: undefined };
  }

  if (
    dash?.length &&
    (dash.some(item => !(item >= 0 && item < Infinity)) || dash.every(item => item === 0))
  ) {
    reportValue(reporter, `Not lengths of dashes: ${dash.join(", ")}`, ". The line has no gaps");
    result = { ...result, dash: undefined };
  }

  return result;
}

/** A number for the look of a text. Without it if it cannot be. */
export function textNumberOf(
  value: number | undefined,
  name: string,
  reporter: Reporter,
  least = -Infinity,
): number | undefined {
  if (value === undefined || (value >= least && Math.abs(value) < Infinity)) {
    return value;
  }

  reportValue(reporter, `The ${name} of text cannot be ${value}`, ". It is as without it");

  return undefined;
}

/** A date that can be written. `new Date("")` is none. */
export function dateOf(
  date: Date | undefined,
  reporter: Reporter,
  outcome = ". It is as without it",
): Date | undefined {
  if (date === undefined || !Number.isNaN(date.getTime())) {
    return date;
  }

  reportValue(reporter, "Not a date: it does not say when that is", outcome);

  return undefined;
}

/**
 * The size of a text.
 *
 * @param instead What it is without one that can be. 0 is that of form fields that find it themselves
 */
export function textSizeOf(size: number, reporter: Reporter, instead = 12): number {
  if (size > 0 && size < Infinity) {
    return size;
  }

  reportValue(
    reporter,
    `The size of text has to be more than 0, not ${size}`,
    `. It is ${instead || "auto"} instead`,
  );

  return instead;
}
