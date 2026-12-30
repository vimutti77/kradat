/** What takes the place of values that cannot be. They often come from data, so production goes on. */

import type { LinkTarget } from "../annotations/target";
import { type Reporter, reportValue } from "../syntax/errors";
import { PdfRef } from "../syntax/values";
import type { StrokeOptions } from "./canvas";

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
  let result = options;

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

/** Where something leads to. Undefined for what is no such place, such as the address alone. */
export function targetOf(target: LinkTarget, reporter: Reporter): LinkTarget | undefined {
  if (isTarget(target)) {
    return target;
  }

  reportValue(
    reporter,
    'Not a place to lead to: it has to be like { url: "https://…" } or { page: pdf.pages[0] }',
    ". It is as without it",
  );

  return undefined;
}

/** The same for a text, which does not need a link. In data, that can be null or an empty text */
export const linkOf = (link: LinkTarget | undefined, reporter: Reporter): LinkTarget | undefined =>
  link ? targetOf(link, reporter) : undefined;

const isTarget = (target: LinkTarget | undefined): boolean =>
  !!target &&
  typeof target === "object" &&
  ("url" in target ? typeof target.url === "string" : target.page?.ref instanceof PdfRef);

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

/** The size of a text */
export function textSizeOf(size: number, reporter: Reporter): number {
  if (size > 0 && size < Infinity) {
    return size;
  }

  reportValue(
    reporter,
    `The size of text has to be more than 0, not ${size}`,
    ". It is 12 instead",
  );

  return 12;
}
