/** Writes on an area what was there, such as "[Name]", after everything in it is gone. */

import { fieldSizeOf } from "../forms/field";
import { type Color, colorOf, isDark } from "../graphics/color";
import type { DrawingContext } from "../graphics/context";
import { drawGroup } from "../graphics/draw-group";
import { drawText } from "../graphics/draw-text";
import type { Point } from "../graphics/matrix";
import type { PdfTag } from "../graphics/tags";
import { layOut, type TextLayout } from "../graphics/text-layout";
import { PdfError, wordOf, type Words } from "../syntax/errors";
import type { Quad } from "../text/page-text";
import type { PdfPage } from "./page";
import type { RedactOptions } from "./redact";

type Side = NonNullable<RedactOptions["align"]>;

/** Where the text is on the way from the left end of an area to the right one */
const SIDES = { left: 0, center: 0.5, right: 1 } satisfies Words<Side>;

/** A text that is ready to be written on areas of any size */
export interface Label {
  text: string;
  layout: TextLayout;
  align: Side;
  size: number;
  /** Whether it can be larger than that */
  canGrow: boolean;
  /** Where the letters are in the layout, without the space between lines */
  top: number;
  height: number;
}

/** What it is laid out with if it has no size of its own. It is made larger or smaller for each area */
const SIZE = 12;
/** How much of an area it can fill, so that it does not touch the sides */
const ROOM = { width: 0.94, height: 0.86 };
/** Nobody can read text that is smaller */
const MIN_SIZE = 4;

/** Prepare the text, and tell what is wrong with it. Do that before anything is removed. */
export function labelOf(
  { text, font, fontSize: size, color, align }: RedactOptions,
  fill: Color | false,
  context: DrawingContext,
): Label | undefined {
  if (!text) {
    return undefined;
  }

  const wanted = fieldSizeOf(size, context);
  // Nobody knows what is behind it without a color
  const usual = fill !== false && isDark(fill, context) ? "#fff" : "#000";
  const side = wordOf(SIDES, align, "align of a text", context) ?? "left";
  const layout = layOut(
    text,
    {
      font,
      fontSize: wanted || SIZE,
      color: color === undefined ? usual : (colorOf(color, context) ?? usual),
      align: side,
    },
    context,
  );

  context.accept(layout);

  const ends = layout.lines.flatMap(({ baseline, fragments }) =>
    fragments.map(({ font: { metrics }, style }) => {
      const scale = style.fontSize / 1000;

      return [baseline - metrics.ascent * scale, baseline - metrics.descent * scale] as const;
    }),
  );
  const top = Math.min(...ends.map(([high]) => high));
  const height = Math.max(...ends.map(([, low]) => low)) - top;

  return ends.length > 0 && layout.width > 0 && height > 0
    ? { text, layout, align: side, size: wanted || SIZE, canGrow: wanted === 0, top, height }
    : undefined;
}

/** Write it on an area. If that has several parts, such as those of two lines, it is where it can be largest. */
export function drawLabel(
  page: PdfPage,
  quads: readonly Quad[],
  { text, layout, align, size, canGrow, top, height }: Label,
  tag: PdfTag | undefined,
): void {
  const places = quads.map(area => {
    const quad = onPage(area, page);
    const [a, b, , d] = quad;
    const scale = Math.min(
      (distance(a, b) * ROOM.width) / layout.width,
      (distance(a, d) * ROOM.height) / height,
    );

    return { quad, scale: canGrow ? scale : Math.min(scale, 1) };
  });
  const [{ quad, scale }] = places.sort((a, b) => b.scale - a.scale);
  const [a, b, c, d] = quad;

  // An area without a width or a height, on which nothing can be seen
  if (!(scale > 0)) {
    return;
  }

  if (size * scale < MIN_SIZE) {
    const message = `The text ${JSON.stringify(text)} only fits on the area with a font size of ${(size * scale).toFixed(1)}`;

    page.context.warn(
      new PdfError("invalid-use", message),
      [text],
      ". The text can be hard to read",
    );
  }

  // As much space at the side as above and below, but not more than there is
  const space = Math.min(
    ((1 - ROOM.width) / 2) * distance(a, b),
    ((1 - ROOM.height) / 2) * distance(a, d),
  );
  const at = SIDES[align] + (1 - 2 * SIDES[align]) * (space / distance(a, b));
  const [start, end] = [between(a, d, 0.5), between(b, c, 0.5)];

  drawGroup(
    page,
    {
      ...between(start, end, at),
      rotate: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
      scale,
    },
    group =>
      // That side of the lines is at `x`, because there is no `width`
      drawText(group, { layout, x: 0, y: -top - height / 2 }, tag && { tag }),
  );
}

/** What people see of an area: a box can go far beyond the page, and its middle too. */
function onPage(quad: Quad, { width, height }: PdfPage): Quad {
  const [a, b, c, d] = quad;
  const inside = ({ x, y }: Point): Point => ({
    x: Math.min(Math.max(x, 0), width),
    y: Math.min(Math.max(y, 0), height),
  });

  // Text that is turned is as far on the page as the one that was there
  return a.y === b.y && a.x === d.x ? [inside(a), inside(b), inside(c), inside(d)] : quad;
}

/** A point on the way from one to another, from 0 to 1. */
export const between = (from: Point, to: Point, part: number): Point => ({
  x: from.x + (to.x - from.x) * part,
  y: from.y + (to.y - from.y) * part,
});

const distance = (a: Point, b: Point): number => Math.hypot(b.x - a.x, b.y - a.y);
