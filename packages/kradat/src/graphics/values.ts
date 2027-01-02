/** What takes the place of values that cannot be. They often come from data, so production goes on. */

import type { Destination } from "../annotations/destination";
import type { LinkTarget } from "../annotations/target";
import { inFull, type Reporter, reportValue, whatIs, wordOf, type Words } from "../syntax/errors";
import { needKind, optionsOf } from "../syntax/options";
import { PdfRef } from "../syntax/values";
import type { Canvas, DrawPathOptions, PictureOptions, Place, StrokeOptions } from "./canvas";
import { type Color, colorOf } from "./color";
import { type Gradient, isGradient } from "./gradient";
import type { TextLinkStyle, TextOptions, TextStyle } from "./text-layout";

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
const ALIGNS: Words<NonNullable<TextOptions["align"]>> = {
  left: true,
  center: true,
  right: true,
  justify: true,
};
const FITS: Words<NonNullable<PictureOptions["fit"]>> = {
  contain: true,
  cover: true,
  stretch: true,
};

/** The rule for which parts are inside if outlines overlap */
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
  wordOf(FITS, fit, "fit of an image", canvas.context, ". Kradat uses contain instead") ??
  "contain";

export const alignOf = (align: TextOptions["align"], reporter: Reporter): TextOptions["align"] =>
  wordOf(ALIGNS, align, "align of a text", reporter);

/** A color or a gradient. Undefined for what is none, so that what is around it counts. */
export function fillOf(
  fill: Color | Gradient | undefined,
  reporter: Reporter,
): Color | Gradient | undefined {
  return fill === undefined || (fill !== null && isGradient(fill)) ? fill : colorOf(fill, reporter);
}

/**
 * How a text or a part of it looks, without the values that cannot be. What is around it counts for them,
 * as if nobody had given any.
 */
export function textStyleOf<T extends TextStyle>(given: T, reporter: Reporter): T {
  const style = optionsOf(given, reporter);

  return {
    ...style,
    fontSize: validSize(style.fontSize, reporter),
    color: fillOf(style.color, reporter),
    outline: style.outline && strokeOf(style.outline, reporter),
    letterSpacing: textNumberOf(style.letterSpacing, "letterSpacing", reporter),
    rise: textNumberOf(style.rise, "rise", reporter),
    link: linkOf(style.link, reporter),
  };
}

/**
 * Tell about a size that is with the place of something, where nothing looks at it. It is an option there,
 * and TypeScript does not say that to everybody.
 */
export function checkPlace(canvas: Canvas, place: Place): void {
  needKind(place, "object", "drawing with its x and y");

  const sizes = (["width", "height"] as const).filter(name => place[name] !== undefined);

  if (sizes.length > 0) {
    reportValue(
      canvas.context,
      `Pass the ${sizes.join(" and the ")} in the options, and not together with x and y`,
      ". Kradat ignores it there",
    );
  }
}

/** How links look. Undefined for what is no style, as if nobody had said anything. */
export function linkStyleOf(
  style: TextLinkStyle | undefined,
  reporter: Reporter,
): TextLinkStyle | undefined {
  // Without TypeScript, it can be anything
  const given: unknown = style;

  if (
    given === undefined ||
    given === "auto" ||
    given === false ||
    (typeof given === "object" && given !== null)
  ) {
    return style;
  }

  reportValue(
    reporter,
    `The linkStyle cannot be ${inFull(given)}, only "auto", false, or an object with a look`,
    ". Kradat ignores it",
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
    `The opacity goes from 0 to 1, and cannot be ${opacity}`,
    `. Kradat uses ${nearest} instead`,
  );

  return nearest;
}

/**
 * The options for a line, with a width and dashes that viewers can draw.
 *
 * @param usual How wide it is without a width that can be
 */
export function strokeOf<T extends StrokeOptions>(given: T, reporter: Reporter, usual = 1): T {
  const options = optionsOf(given, reporter);
  const { strokeWidth = 1, miterLimit = 10, dash, dashOffset = 0 } = options;
  const cap = wordOf(CAPS, options.cap, "cap of a line", reporter);
  const join = wordOf(JOINS, options.join, "join of a line", reporter);
  let result = cap === options.cap && join === options.join ? options : { ...options, cap, join };

  if (!(strokeWidth >= 0 && strokeWidth < Infinity)) {
    reportValue(
      reporter,
      `The strokeWidth of a line cannot be ${strokeWidth}`,
      `. Kradat uses ${usual} instead`,
    );
    result = { ...result, strokeWidth: usual };
  }

  if (!(miterLimit >= 1 && miterLimit < Infinity)) {
    reportValue(
      reporter,
      `The miterLimit of a line is 1 or more, and cannot be ${miterLimit}`,
      ". Kradat uses 10 instead",
    );
    result = { ...result, miterLimit: undefined };
  }

  if (!Number.isFinite(dashOffset)) {
    reportValue(
      reporter,
      `The dashOffset of a line cannot be ${dashOffset}`,
      ". Kradat starts with the first dash",
    );
    result = { ...result, dashOffset: undefined };
  }

  if (dash !== undefined && !areDashes(dash)) {
    reportValue(
      reporter,
      `The dash of a line has to be a list of lengths, and cannot be ${Array.isArray(dash) ? dash.join(", ") : whatIs(dash)}`,
      ". Kradat draws a solid line",
    );
    result = { ...result, dash: undefined };
  }

  return result;
}

/** Without TypeScript, it can be anything */
const areDashes = (dash: readonly number[]): boolean =>
  Array.isArray(dash) &&
  dash.every(item => typeof item === "number" && item >= 0 && item < Infinity) &&
  (dash.length === 0 || dash.some(item => item > 0));

/** How round corners are. Any number that is too large makes them as round as they can be */
export function cornerRadiusOf(radius: number | undefined, reporter: Reporter): number | undefined {
  if (radius === undefined || radius >= 0) {
    return radius;
  }

  reportValue(
    reporter,
    `The radius of a corner cannot be ${radius}`,
    ". Kradat draws no round corners",
  );

  return undefined;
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

  reportValue(reporter, `The ${name} of text cannot be ${value}`, ". Kradat ignores it");

  return undefined;
}

/** Where something leads to. Undefined for what is no such place, such as the address alone. */
export function targetOf(
  target: LinkTarget,
  reporter: Reporter,
  outcome = ". Kradat ignores it",
): LinkTarget | undefined {
  // Without TypeScript, it can be anything. An empty address would be a link that does nothing
  const { url, ...place }: { url?: unknown } & Destination = Object(target);
  const hasUrl = typeof url === "string" && url !== "";
  const hasPage = place.page?.ref instanceof PdfRef;

  if (hasUrl && place.page === undefined) {
    return target;
  }

  if (hasPage && url === undefined) {
    // The others ask whether there is a `url`, also if it is undefined
    return "url" in target ? place : target;
  }

  reportValue(
    reporter,
    hasUrl && hasPage
      ? "A target cannot have both a url and a page"
      : 'This is not a target. Use { url: "https://…" } or { page: pdf.pages[0] }',
    outcome,
  );

  return undefined;
}

/** The same for a text, which does not need a link. Only `undefined` says that it has none. */
export const linkOf = (link: LinkTarget | undefined, reporter: Reporter): LinkTarget | undefined =>
  link === undefined ? undefined : targetOf(link, reporter);

/** A date that can be written. `new Date("")` is none. */
export function dateOf(
  date: Date | undefined,
  reporter: Reporter,
  outcome = ". Kradat ignores it",
): Date | undefined {
  // Without TypeScript, it can be anything, and dates of another window are no `Date` here
  if (
    date === undefined ||
    (typeof date?.getTime === "function" && !Number.isNaN(date.getTime()))
  ) {
    return date;
  }

  reportValue(reporter, "This is not a valid date", outcome);

  return undefined;
}

/**
 * The size of a text.
 *
 * @param instead What it is without one that can be. 0 is that of form fields that find it themselves
 */
export const textSizeOf = (size: number, reporter: Reporter, instead = 12): number =>
  validSize(size, reporter, `. Kradat uses ${instead || "auto"} instead`) ?? instead;

/** Undefined for what is no size, which is told. */
export function validSize(
  size: number | undefined,
  reporter: Reporter,
  outcome = ". Kradat ignores it",
): number | undefined {
  if (size === undefined || (typeof size === "number" && size > 0 && size < Infinity)) {
    return size;
  }

  reportValue(
    reporter,
    `The fontSize has to be more than 0, and cannot be ${typeof size === "number" ? size : whatIs(size)}`,
    outcome,
  );

  return undefined;
}
