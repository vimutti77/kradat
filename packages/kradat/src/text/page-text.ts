import type { PdfFont } from "../fonts/read-font";
import { type Box, boxAround, type Point } from "../graphics/matrix";
import { type FindOptions, findText } from "./find-text";
import { cleanText, clustersOf, isBlank, joinText } from "./letters";
import { type PlacedGlyph, sizeOf } from "./read-glyphs";
import { type GlyphLine, LARGE_GAP, type LineGlyph, linesOf } from "./text-lines";

/** The corners of text at any angle: top left, top right, bottom right and bottom left */
export type Quad = readonly [Point, Point, Point, Point];

/** A part of a page: a box, or what `find()` gives */
export type Area = Box | { readonly quads: readonly Quad[] };

export const quadsOf = (area: Area): readonly Quad[] => {
  if ("quads" in area) {
    return area.quads;
  }

  const { x, y, width, height } = area;

  return [
    [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ],
  ];
};

/** A part of a line with the same look, and without large gaps, such as those of a table. */
export interface PageTextSpan {
  /** The words in it */
  readonly text: string;
  /** Where it is on the page */
  readonly box: Box;
  /** Its corners, for text that is turned */
  readonly quad: Quad;
  /** The name of the font, such as "Arial-BoldMT" */
  readonly fontName: string;
  /** In points, as shown */
  readonly fontSize: number;
}

/** A line of the text of a page. */
export interface PageTextLine {
  /** The words in it */
  readonly text: string;
  /** Where it is on the page */
  readonly box: Box;
  /** Its corners, for text that is turned */
  readonly quad: Quad;
  /** Its parts, each with one look, from left to right */
  readonly spans: readonly PageTextSpan[];
}

/** Text that was found. */
export interface TextMatch {
  /** What was found, as it is on the page */
  readonly text: string;
  /** The box around all of it */
  readonly box: Box;
  /** Where it is, with a part for each line that it is on */
  readonly quads: readonly Quad[];
}

/** Options of `page.readText()`. */
export interface ReadTextOptions {
  /**
   * Whether to look for columns of text, and to read one after the other. With `false`, all text at
   * the same height is one line, which is right for tables and takes the least time.
   *
   * What takes too much effort to find out is read as a table. `searchEffortLimit` says how much that
   * is, in pieces of text to look at. A higher one finds columns on more pages with very large tables,
   * but can take seconds. Defaults to 50,000, which is enough for nearly all pages
   */
  columns?: boolean | { searchEffortLimit?: number };
}

/** The text that a page shows, in the order that people read it. */
export class PageText {
  /** @internal */
  readonly glyphLines: readonly GlyphLine[];
  private lazyLines: readonly PageTextLine[] | undefined;

  /** @internal */
  constructor(glyphs: readonly PlacedGlyph[], effortLimit?: number) {
    this.glyphLines = linesOf(glyphs, effortLimit);
  }

  /** All of the text, with a line break between the lines. */
  get text(): string {
    // Not from `lines`, which also find out where everything is
    return this.glyphLines.map(({ glyphs }) => textOf(glyphs)).join("\n");
  }

  toString(): string {
    return this.text;
  }

  /** The lines, in the order that people read them. */
  get lines(): readonly PageTextLine[] {
    return (this.lazyLines ??= this.glyphLines.map(({ glyphs }) => ({
      text: textOf(glyphs),
      ...placeOf(glyphs),
      spans: spansOf(glyphs),
    })));
  }

  /**
   * The text in a part of the page. What has its middle in there belongs to it.
   *
   * @param area A box, or what `find()` and `quads` of a highlight give
   */
  textIn(area: Area): string {
    const quads = quadsOf(area);

    return this.glyphLines
      .map(({ glyphs }) =>
        textOf(
          // Signs on a letter can stand out of it, and belong to it anyway
          clustersOf(glyphs)
            .filter(([letter]) => quads.some(quad => isIn(quad, letter)))
            .flat(),
        ),
      )
      .filter(Boolean)
      .join("\n");
  }

  /**
   * Find a text, or all that a regular expression matches.
   *
   * A text is also found if it goes on in the next line, and with other quotation marks or dashes.
   * Capital letters make no difference, unless `matchCase` is set. A regular expression sees the
   * text as in `text`, with the line breaks.
   *
   * @param query The text, or a regular expression
   */
  find(query: string | RegExp, options: FindOptions = {}): TextMatch[] {
    return findText(this.glyphLines, query, options).map(parts => ({
      text: parts.map(textOf).join("\n"),
      box: boxAround(parts.flatMap(part => quadOf(part))),
      quads: parts.map(quadOf),
    }));
  }
}

const textOf = (glyphs: readonly LineGlyph[]): string => cleanText(joinText(glyphs)).trim();

/** Whether the middle of a letter is in an area. Spaces without a glyph go along with others */
function isIn(quad: Quad, item: LineGlyph): boolean {
  if (!item.glyph) {
    return true;
  }

  const [a, , c] = quadOf([item]);
  const [x, y] = [(a.x + c.x) / 2, (a.y + c.y) / 2];
  // It is on the same side of all edges
  const sides = quad.map((from, i) => {
    const to = quad[(i + 1) % 4];

    return (to.x - from.x) * (y - from.y) - (to.y - from.y) * (x - from.x);
  });

  return sides.every(side => side >= 0) || sides.every(side => side <= 0);
}

function placeOf(glyphs: readonly LineGlyph[]): { box: Box; quad: Quad } {
  const quad = quadOf(glyphs);

  return { box: boxAround(quad), quad };
}

function spansOf(glyphs: readonly LineGlyph[]): PageTextSpan[] {
  const spans: Array<{ font: PdfFont; size: number; glyphs: LineGlyph[] }> = [];
  let isApart = false;

  for (const item of glyphs) {
    const last = spans.at(-1);
    const { glyph } = item;

    if (!glyph) {
      if (item.end - item.start > (last?.size ?? 0) * LARGE_GAP) {
        isApart = true;
      } else {
        last?.glyphs.push(item);
      }

      continue;
    }

    const size = sizeOf(glyph);

    if (!isApart && last?.font === glyph.font && Math.abs(last.size - size) < 0.01) {
      last.glyphs.push(item);
    } else {
      spans.push({ font: glyph.font, size, glyphs: [item] });
      isApart = false;
    }
  }

  return spans.map(({ font, size, glyphs }) => ({
    text: cleanText(joinText(glyphs)),
    ...placeOf(glyphs),
    fontName: font.name,
    fontSize: size,
  }));
}

/** How far letters go up and down, as parts of the font size. */
function heightOf({ metrics, vertical }: PdfFont): [up: number, down: number] {
  if (vertical) {
    return [0.5, -0.5];
  }

  const [up, down] = [metrics.ascent / 1000, metrics.descent / 1000];

  // Fonts can have any numbers there
  return up - down > 0.4 && up - down < 2 && up > 0 ? [up, Math.min(down, 0)] : [0.8, -0.2];
}

/** The corners around glyphs of one line. */
function quadOf(glyphs: readonly LineGlyph[]): Quad {
  const isShown = ({ glyph }: LineGlyph) => glyph !== undefined && !isBlank(glyph.text);
  // Spaces only count if there is nothing else
  const first = (glyphs.find(isShown) ?? glyphs.find(({ glyph }) => glyph))?.glyph;

  if (!first) {
    const none = { x: 0, y: 0 };

    return [none, none, none, none];
  }

  // Away from the first glyph: along the text, and up from the line it stands on
  const { alongX, alongY } = first;
  const onlySpaces = isBlank(first.text);
  let [start, end, top, bottom] = [Infinity, -Infinity, -Infinity, Infinity];
  let { font } = first;
  let [ascent, descent] = heightOf(font);

  for (const item of glyphs) {
    const { glyph } = item;

    if (!glyph || !(onlySpaces || isShown(item))) {
      continue;
    }

    if (glyph.font !== font) {
      ({ font } = glyph);
      [ascent, descent] = heightOf(font);
    }

    const [x, y] = [glyph.x - first.x, glyph.y - first.y];
    const along = x * alongX + y * alongY;
    const up = x * alongY - y * alongX;
    const width = glyph.dx * alongX + glyph.dy * alongY;
    const size = sizeOf(glyph);

    start = Math.min(start, along, along + width);
    end = Math.max(end, along, along + width);
    top = Math.max(top, up + ascent * size);
    bottom = Math.min(bottom, up + descent * size);
  }

  const point = (along: number, up: number): Point => ({
    x: first.x + along * alongX + up * alongY,
    y: first.y + along * alongY - up * alongX,
  });

  return [point(start, top), point(end, top), point(end, bottom), point(start, bottom)];
}
