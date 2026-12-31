import type { PdfPage } from "../document/page";
import type { PdfFont } from "../fonts/read-font";
import { type Box, boxAround, type Matrix, type Point, toBox } from "../graphics/matrix";
import { PdfError, type Reporter, reportValue } from "../syntax/errors";
import { reporterOf } from "../syntax/options";
import { findInLines, type FindTextOptions } from "./find-text";
import { cleanText, clustersOf, isBlank, joinText } from "./letters";
import { type PlacedGlyph, sizeOf } from "./read-glyphs";
import {
  type GlyphLine,
  LARGE_GAP,
  type LineGlyph,
  linesOf,
  type LinesOptions,
} from "./text-lines";

/** The corners of text at any angle: top left, top right, bottom right and bottom left */
export type Quad = readonly [Readonly<Point>, Readonly<Point>, Readonly<Point>, Readonly<Point>];

/** An area of a page: a box, or a match of `findText()` */
export type Area = Box | { readonly quads: readonly Quad[] };

const NOWHERE: Box = { x: NaN, y: NaN, width: NaN, height: NaN };

/** Without TypeScript, it can be anything */
const isQuads = (given: unknown): given is readonly Quad[] =>
  Array.isArray(given) &&
  given.every(
    quad =>
      Array.isArray(quad) &&
      quad.length === 4 &&
      quad.every(point => typeof point?.x === "number" && typeof point.y === "number"),
  );

/** How a page was turned and cropped when somebody read its text: from the shown page to its content */
interface View {
  /** Weak, because apps keep the texts of many files, which would keep all of these files in memory */
  page: WeakRef<PdfPage>;
  matrix: Matrix;
  /** Who hears of what is wrong, also when the page is not in memory anymore */
  reporter: Reporter;
}

/** Where matches are from. By their boxes and corners, because apps copy matches */
const views = new WeakMap<object, View>();

/**
 * The corners of an area. One that is none has a place that is none, which its caller tells about.
 *
 * @param page Where the area is. If it was turned or cropped since a match was found, the text is somewhere else now
 */
export const quadsOf = (area: Area, page?: PdfPage, now = page?.matrix): readonly Quad[] => {
  const isBox = typeof area !== "object" || area === null || !("quads" in area);
  const move = moveOf(isBox ? area : area.quads, page, now);

  if (!isBox && isQuads(area.quads)) {
    return move ? area.quads.map(quad => moved(quad, move)) : area.quads;
  }

  const { x, y, width, height } = toBox(isBox ? area : NOWHERE);
  const corners: Quad = [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height },
  ];

  return [move ? moved(corners, move) : corners];
};

const moved = ([a, b, c, d]: Quad, move: Matrix): Quad => [
  move.apply(a),
  move.apply(b),
  move.apply(c),
  move.apply(d),
];

/** From where a match was on its page to where it is now. Undefined if it is in the same place */
function moveOf(
  place: unknown,
  page: PdfPage | undefined,
  now: Matrix | undefined,
): Matrix | undefined {
  const before = place instanceof Object ? views.get(place) : undefined;

  if (!before || !page || before.page.deref() !== page || !now?.inverse) {
    return undefined;
  }

  const numbers = now.toArray();
  const isSame = before.matrix.toArray().every((value, i) => value === numbers[i]);

  // Without a change, the numbers stay exactly as they are
  return isSame ? undefined : before.matrix.andThen(now.inverse);
}

/** Make sure that an area is not from another page, such as what `findText()` has found there. */
export function checkArea(page: PdfPage | undefined, area: Area): void {
  const { page: own }: { page?: unknown } = Object(area);

  // Data of apps often has a number there, which says nothing to Kradat
  if (own instanceof Object && own !== page) {
    throw new PdfError("foreign-object", "The area is on another page");
  }
}

/**
 * A part of a line with the same look, and without wide gaps such as those between the cells of a
 * table.
 */
export interface PageTextSpan {
  /** The text of the span */
  readonly text: string;
  /** The position on the page */
  readonly box: Readonly<Box>;
  /** The corners, for rotated text */
  readonly quad: Quad;
  /** The name of the font, such as "Arial-BoldMT" */
  readonly fontName: string;
  /** The font size in points, as shown */
  readonly fontSize: number;
}

/** A line of the text of a page */
export interface PageTextLine {
  /** The text of the line */
  readonly text: string;
  /** The position on the page */
  readonly box: Readonly<Box>;
  /** The corners, for rotated text */
  readonly quad: Quad;
  /** The parts of the line with the same look, in reading order */
  readonly spans: readonly PageTextSpan[];
}

/** A match: text that was found. */
export interface TextMatch {
  /** The text of the match, as it is on the page */
  readonly text: string;
  /** The box around the whole match */
  readonly box: Readonly<Box>;
  /** The areas of the match, one for each line */
  readonly quads: readonly Quad[];
}

/** A letter with its signs */
interface Letter {
  readonly glyphs: readonly LineGlyph[];
  /** The middle of the letter, without its signs. A space that is only a gap has none */
  readonly middle: Point | undefined;
}

/** Where texts are from. Not a property, because that would show in the console */
const pages = new WeakMap<PageText, View>();

/** The text that a page shows, in reading order */
export class PageText {
  /** @internal */
  readonly glyphLines: readonly GlyphLine[];
  private lazyLines: readonly PageTextLine[] | undefined;
  private lazyLetters: ReadonlyArray<readonly Letter[]> | undefined;

  /** @internal */
  constructor(page: PdfPage, glyphs: readonly PlacedGlyph[], options: LinesOptions) {
    this.glyphLines = linesOf(glyphs, options);
    const { context, matrix } = page;

    pages.set(this, { page: new WeakRef(page), matrix, reporter: reporterOf(context.given) });
  }

  /** The whole text, with a line break between the lines */
  get text(): string {
    // Not from `lines`, which also find out where everything is
    return this.glyphLines.map(({ glyphs }) => textOf(glyphs)).join("\n");
  }

  /** The lines, in reading order */
  get lines(): readonly PageTextLine[] {
    return (this.lazyLines ??= this.glyphLines.map(({ glyphs }) => ({
      text: textOf(glyphs),
      ...placeOf(glyphs),
      spans: spansOf(glyphs),
    })));
  }

  /**
   * The letters of each line. They are kept, because apps can ask for the text in hundreds of areas,
   * such as the cells of a table.
   *
   * @internal
   */
  get letterLines(): ReadonlyArray<readonly Letter[]> {
    return (this.lazyLetters ??= this.glyphLines.map(({ glyphs }) =>
      clustersOf(glyphs).map(letter => ({ glyphs: letter, middle: middleOf(letter[0]) })),
    ));
  }
}

/**
 * Extract the text in an area of the page. This includes all text whose middle is inside the area.
 *
 * @param area A box, a match of `findText()`, or the `quads` of a highlight
 */
export function extractTextIn(text: PageText, area: Area): string {
  const view = pages.get(text);
  const page = view?.page.deref();

  checkArea(page, area);

  const quads = quadsOf(area, page, view?.matrix);
  const isNowhere = quads.flat().some(({ x, y }) => Number.isNaN(x + y));

  if (isNowhere) {
    reportValue(
      view?.reporter ?? reporterOf(),
      "This is not an area of a page",
      ". There is no text in it",
    );
  }

  return text.letterLines
    .map(letters =>
      textOf(
        letters
          // Signs on a letter can stand out of it, and belong to it anyway. Gaps go along with others
          .filter(({ middle }) => !middle || quads.some(quad => isIn(quad, middle)))
          .flatMap(({ glyphs }) => glyphs),
      ),
    )
    .filter(Boolean)
    .join("\n");
}

/**
 * Find something in the text of a page, see `findText()`.
 *
 * @param more What else each match has
 */
export function matchesIn<T extends object>(
  text: PageText,
  query: string | RegExp,
  options: FindTextOptions,
  more: T,
): Array<TextMatch & T> {
  const view = pages.get(text);

  return findInLines(text.glyphLines, query, options).map(parts => {
    const box = boxAround(parts.flatMap(part => quadOf(part)));
    const quads = parts.map(quadOf);

    if (view) {
      views.set(box, view).set(quads, view);
    }

    return { text: parts.map(textOf).join("\n"), box, quads, ...more };
  });
}

const textOf = (glyphs: readonly LineGlyph[]): string => cleanText(joinText(glyphs)).trim();

function middleOf(item: LineGlyph): Point | undefined {
  if (!item.glyph) {
    return undefined;
  }

  const [a, , c] = quadOf([item]);

  return { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 };
}

/** Whether a point is on the same side of all edges of an area. */
function isIn(quad: Quad, { x, y }: Point): boolean {
  let isLeft = true;
  let isRight = true;

  for (let i = 0; i < 4; i++) {
    const [from, to] = [quad[i], quad[(i + 1) % 4]];
    const side = (to.x - from.x) * (y - from.y) - (to.y - from.y) * (x - from.x);

    isLeft &&= side >= 0;
    isRight &&= side <= 0;
  }

  return isLeft || isRight;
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
