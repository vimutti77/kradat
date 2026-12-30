/** The cells of a table: which columns and rows they take, how they look, and how much space they need. */

import { fontsFrom } from "../fonts/font";
import { type PdfError, type Reporter, reportValue, wordOf, type Words } from "../syntax/errors";
import type { Canvas } from "./canvas";
import { type Color, colorOf } from "./color";
import { type Gradient, isGradient } from "./gradient";
import type { Point } from "./matrix";
import { measure } from "./paint";
import type { CellStyle, DrawTableOptions, TableCell, TableRow, TableText } from "./table";
import {
  fitText,
  type TextContent,
  type TextContext,
  type TextLayout,
  type TextStyle,
  widthOfText,
} from "./text-layout";
import { textSizeOf } from "./values";

/** A cell in its place. Each column of a row has one, also where the table says nothing. */
export interface PlacedCell {
  cell: TableCell;
  column: number;
  colSpan: number;
  /** Not more than there are */
  rowSpan: number;
}

/** What is in a cell, or as much of it as there is space for */
export interface CellContent extends PlacedCell {
  tag: "TH" | "TD";
  fill: Color | Gradient | undefined;
  verticalAlign: CellStyle["verticalAlign"];
  layout: TextLayout;
  drawing: { draw: NonNullable<TableCell["draw"]>; width: number; height: number } | undefined;
  /** How high all of that is, with the space around it */
  needed: number;
  /** That, or how high its row is at least */
  height: number;
  /** Whether something had no space, and is left for the next page */
  isCut: boolean;
  /** What is wrong with it. Nobody has to hear it before it is drawn */
  reports: Report[];
}

type Report = Parameters<Reporter["report"]>;
type Look = CellStyle & { tag: "TH" | "TD" };

/** As many as in HTML. More are a mistake in the data, and would only take time */
const MAX_SPAN = 1000;

/** The width that drawings are tried with if nobody has said how wide their column is: an inch */
const TRIAL_WIDTH = 72;

/** Numbers are rounded, and that must not divide a line or a row */
export const TOLERANCE = 0.01;

const VERTICAL_ALIGNS: Words<NonNullable<CellStyle["verticalAlign"]>> = {
  top: true,
  middle: true,
  bottom: true,
};

const NOBODY: Reporter = { report: () => undefined };

const NOTHING: TableCell = {};

/** Tells about each mistake in a table once, and not for each cell and each page. */
export class Reports implements Reporter {
  private readonly told = new Set<string>();

  constructor(private readonly context: Reporter) {}

  report(error: PdfError, about: readonly string[], outcome?: string): void {
    if (!this.told.has(error.message)) {
      this.told.add(error.message);
      this.context.report(error, about, outcome);
    }
  }
}

/**
 * Find the columns and rows that cells take, row by row.
 *
 * @param count How many columns there are. Infinite if nobody knows it yet. Then the free columns at the
 *   end have no cells
 */
export function* placeRows(
  rows: readonly TableRow[],
  count: number,
  reporter: Reporter,
): Generator<PlacedCell[], undefined> {
  /** For each column, how many more rows the cell above takes */
  const taken: number[] = [];
  const isFree = (column: number): boolean => !(taken[column] > 0);

  for (const [i, source] of rows.entries()) {
    const row = isRow(source) ? source : [source];

    if (row !== source) {
      reportValue(reporter, "A row of a table is a list of cells", ". It is one cell instead");
    }

    const placed: PlacedCell[] = [];
    let next = 0;

    const place = (cell: TableCell): void => {
      while (!isFree(next)) {
        next++;
      }

      const column = next;
      const wanted = spanOf(cell.colSpan, "columns", reporter);
      // All columns that there are, are not more than those of the other rows
      const most = Math.min(
        count - column,
        wanted === Infinity && count === Infinity ? 1 : MAX_SPAN,
      );
      const rowSpan = Math.min(spanOf(cell.rowSpan, "rows", reporter), rows.length - i);

      do {
        taken[next++] = rowSpan;
      } while (next - column < Math.min(wanted, most) && isFree(next));

      placed.push({ cell, column, colSpan: next - column, rowSpan });
    };

    for (const cell of row) {
      place(toCell(cell, reporter));
    }

    for (let column = next; count < Infinity && column < count; column++) {
      if (isFree(column)) {
        next = column;
        place(NOTHING);
      }
    }

    yield placed;

    for (let column = 0; column < taken.length; column++) {
      taken[column]--;
    }
  }
}

const isRow = (row: unknown): row is TableRow => Array.isArray(row);

function spanOf(span: number | undefined, what: string, reporter: Reporter): number {
  if (span === undefined || (span >= 1 && (Number.isInteger(span) || span === Infinity))) {
    return span ?? 1;
  }

  const nearest = Math.max(1, Math.floor(span) || 1);

  reportValue(reporter, `A cell cannot take ${span} ${what}`, `. It takes ${nearest} instead`);

  return nearest;
}

function toCell(cell: TableText | TableCell, reporter: Reporter): TableCell {
  if (typeof cell !== "object" || cell === null || isList(cell)) {
    return { text: cell };
  }

  const prototype: unknown = Object.getPrototypeOf(cell);
  const isPlain = prototype === null || Object.getPrototypeOf(prototype) === null;

  // Databases give dates and decimal numbers as objects, which are no cells
  return isPlain || "text" in cell || "draw" in cell ? cell : { text: textOf(cell, reporter) };
}

const isList = (value: unknown): value is Exclude<TextContent, string> => Array.isArray(value);

const isWritable = (value: unknown): value is { toString(): string } =>
  value !== undefined && value !== null;

/** The text of a cell. Without TypeScript, it can be anything. */
function textOf(text: unknown, reporter: Reporter): TextContent {
  if (typeof text === "string" || isList(text)) {
    return text;
  }

  if (!isWritable(text)) {
    return "";
  }

  const written = text.toString();

  if (typeof text !== "number" && typeof text !== "bigint") {
    reportValue(
      reporter,
      `A cell of a table has a text or a number, not ${written}`,
      ". It is written like that",
    );
  }

  return written;
}

/** One style above others. What is undefined does not count, as for the parts of a text. */
function merge<T extends object>(first: T, ...styles: ReadonlyArray<Partial<T> | undefined>): T {
  const merged = { ...first };

  for (const style of styles) {
    for (const key in style) {
      if (style[key] !== undefined) {
        merged[key] = style[key];
      }
    }
  }

  return merged;
}

const textStyleOf = (style: CellStyle): TextStyle => {
  const { font, size, color, underline, strikethrough, letterSpacing, rise, features } = style;

  return { font, size, color, underline, strikethrough, letterSpacing, rise, features };
};

/** The cells of a table, with the widths of their columns. */
export class Cells {
  /** The space around what is in a cell */
  readonly padding: Point;
  widths: readonly number[] = [];
  private readonly table: CellStyle;
  /** The look of cells that say nothing about it, for each column */
  private readonly looks = { head: [] as Look[], body: [] as Look[] };

  constructor(
    private readonly canvas: Canvas,
    private readonly options: DrawTableOptions,
    private readonly reporter: Reporter,
  ) {
    const { size = 12, verticalAlign, minHeight, padding = {} } = options;
    const { x = 6, y = 4 } = typeof padding === "number" ? { x: padding, y: padding } : padding;

    this.table = this.valid({
      ...{ ...textStyleOf(options), size: textSizeOf(size, reporter) },
      ...{ verticalAlign, minHeight },
    });
    this.padding = { x: this.paddingOf(x), y: this.paddingOf(y) };
  }

  /** How many columns these rows have. */
  countOf(rows: readonly TableRow[]): number {
    let count = 0;

    for (const placed of placeRows(rows, Infinity, this.reporter)) {
      for (const { column, colSpan } of placed) {
        count = Math.max(count, column + colSpan);
      }
    }

    return count;
  }

  /**
   * Find out what a cell needs.
   *
   * @param space How much there is from its top to the end of the page
   * @param maxLines There is always space for a drawing and as many lines as this
   */
  layOut(place: PlacedCell, isHead: boolean, space = Infinity, maxLines?: number): CellContent {
    const { cell, column, colSpan, rowSpan } = place;
    const { draw } = cell;
    const { padding, widths } = this;
    const reports: Report[] = [];
    const reporter: Reporter = { report: (...report) => reports.push(report) };
    const look = this.lookOf(place, isHead, reporter);
    const { align, fill, minHeight = 0, tag, verticalAlign } = look;
    const width = sum(widths.slice(column, column + colSpan)) - 2 * padding.x;
    const height = maxLines === undefined ? space - 2 * padding.y + TOLERANCE : Infinity;
    const text = this.contentOf(cell, reporter);
    const layout = fitText(
      text,
      { ...this.textOptions(look), align, width, height, maxLines },
      this.contextFor(reporter),
    );
    const drawn = draw && {
      draw,
      width,
      height: measure(this.canvas, on => draw(on, width)).height,
    };
    const drawing = drawn && drawn.height <= height ? drawn : undefined;
    const lines = draw && isEmpty(text) ? 0 : layout.height;
    const needed = Math.max(lines, drawing?.height ?? 0) + 2 * padding.y;

    return {
      ...{ cell, column, colSpan, rowSpan, tag, fill, verticalAlign },
      ...{ layout, drawing, needed, reports },
      height: Math.max(needed, minHeight),
      isCut: layout.rest !== undefined || drawn !== drawing,
    };
  }

  /** How wide the columns have to be for these rows. */
  widthsOf(head: readonly TableRow[], body: readonly TableRow[]): number[] {
    const { columns = [], width } = this.options;
    const { reporter } = this;
    const count = Math.max(columns.length, this.countOf(head), this.countOf(body));
    const cells = [head, body].flatMap(rows =>
      [...placeRows(rows, count, NOBODY)].flat().map(place => ({ place, isHead: rows === head })),
    );
    /** Enough for a letter */
    const least = 2 * this.padding.x + (this.table.size ?? 12);
    const fixed = Array.from({ length: count }, (_, i) =>
      this.fixedWidth(columns[i]?.width, least),
    );
    const most = this.needs(cells, fixed, "lines");

    if (width === undefined) {
      return most;
    }

    if (!(width > 0 && width < Infinity)) {
      reportValue(
        reporter,
        `The width of a table has to be more than 0, not ${width}`,
        ". It is as wide as its cells need",
      );

      return most;
    }

    const isOpen = fixed.map(width => width === undefined);
    const left = width - sum(fixed.map(width => width ?? 0));
    const total = sum(most.filter((_, i) => isOpen[i]));

    if (total <= left) {
      return most.map((needed, i) => (isOpen[i] ? (needed / total) * left : needed));
    }

    const words = this.needs(cells, fixed, "words");

    if (sum(words) <= width) {
      return share(width, words, most);
    }

    const letters = words.map((needed, i) => (isOpen[i] ? Math.min(needed, least) : needed));

    if (sum(letters) <= width) {
      return share(width, letters, words);
    }

    reportValue(
      reporter,
      `A table with these columns has to be at least ${Math.ceil(sum(letters))} wide, not ${width}`,
      ". It is wider than it should be",
    );

    return letters;
  }

  /** What columns need to have all of a text on one line, or to have each word on one line. */
  private needs(
    cells: ReadonlyArray<{ place: PlacedCell; isHead: boolean }>,
    fixed: ReadonlyArray<number | undefined>,
    by: "lines" | "words",
  ): number[] {
    const widths = fixed.map(width => width ?? 0);
    /** Cells that take several columns, which can be wide enough already */
    const wide: Array<{ open: number[]; missing: () => number }> = [];

    for (const { place, isHead } of cells) {
      const { column, colSpan } = place;
      const taken = Array.from({ length: colSpan }, (_, i) => column + i);
      const open = taken.filter(i => fixed[i] === undefined);

      if (open.length === 0) {
        continue;
      }

      const needed = this.widthOf(place, isHead, by) + 2 * this.padding.x + TOLERANCE;

      if (colSpan === 1) {
        widths[column] = Math.max(widths[column], needed);
      } else {
        wide.push({ open, missing: () => needed - sum(taken.map(i => widths[i])) });
      }
    }

    for (const { open, missing } of wide) {
      const more = Math.max(0, missing()) / open.length;

      for (const i of open) {
        widths[i] += more;
      }
    }

    return widths;
  }

  private widthOf(place: PlacedCell, isHead: boolean, by: "lines" | "words"): number {
    const { cell } = place;
    const { draw } = cell;
    const options = this.textOptions(this.lookOf(place, isHead, NOBODY));
    const text = this.contentOf(cell, NOBODY);

    return Math.max(
      isEmpty(text) ? 0 : widthOfText(text, by, options, this.contextFor(NOBODY)),
      draw ? measure(this.canvas, on => draw(on, TRIAL_WIDTH)).width : 0,
    );
  }

  /** The width that the caller wants for a column, if something can be in it. */
  private fixedWidth(width: number | undefined, least: number): number | undefined {
    if (width === undefined || (width > 2 * this.padding.x && width < Infinity)) {
      return width;
    }

    const isNarrow = width >= 0 && width < Infinity;

    reportValue(
      this.reporter,
      `A column of a table cannot be ${width} wide${isNarrow ? " with its padding" : ""}`,
      isNarrow ? `. It is ${least} wide instead` : ". It is as wide as its cells need",
    );

    return isNarrow ? least : undefined;
  }

  private paddingOf(padding: number): number {
    if (padding >= 0 && padding < Infinity) {
      return padding;
    }

    reportValue(this.reporter, `The padding of a table cannot be ${padding}`, ". It is 0 instead");

    return 0;
  }

  private lookOf({ cell, column }: PlacedCell, isHead: boolean, reporter: Reporter): Look {
    const looks = isHead ? this.looks.head : this.looks.body;
    const look = (looks[column] ??= this.lookOfColumn(column, isHead));
    const {
      text: _,
      draw: _draw,
      link: _link,
      colSpan: _colSpan,
      rowSpan: _rowSpan,
      ...own
    } = cell;

    return Object.keys(own).length > 0 ? merge<Look>(look, this.valid(own, reporter)) : look;
  }

  private lookOfColumn(column: number, isHead: boolean): Look {
    const { columns, headStyle } = this.options;
    const { width: _, tag = "TD", ...own } = columns?.[column] ?? {};
    const look = merge<CellStyle>(this.table, this.valid(own));

    if (!isHead) {
      return { ...look, tag };
    }

    // Nobody knows which font is the bold one of another
    const bold: CellStyle = look.font ? {} : { font: "Helvetica-Bold" };

    return { ...merge<CellStyle>(look, bold, headStyle && this.valid(headStyle)), tag: "TH" };
  }

  /** A style without what cannot be. */
  private valid<T extends CellStyle>(style: T, reporter = this.reporter): T {
    const { color, fill, minHeight } = style;
    const colorFor = (color: Color | Gradient | undefined) =>
      color && !isGradient(color) ? colorOf(color, reporter) : color;
    const verticalAlign = wordOf(
      VERTICAL_ALIGNS,
      style.verticalAlign,
      "verticalAlign of a cell",
      reporter,
    );
    const fonts = fontsFrom(style.font, reporter);
    const valid = {
      ...{ ...style, color: colorFor(color), fill: colorFor(fill), verticalAlign },
      // Without one, the head has another font than the rows
      font: fonts.length > 0 ? fonts : undefined,
    };

    if (minHeight === undefined || (minHeight >= 0 && minHeight < Infinity)) {
      return valid;
    }

    reportValue(
      reporter,
      `A row of a table cannot be ${minHeight} high`,
      ". It is as high as its cells need",
    );

    return { ...valid, minHeight: undefined };
  }

  private contentOf(cell: TableCell, reporter: Reporter): TextContent {
    const { link } = cell;
    const text = textOf(cell.text, reporter);

    if (!link) {
      return text;
    }

    // The look of links comes before that of the table, but not before that of the cell
    const own = { ...textStyleOf(this.valid(cell, reporter)), link };

    return (typeof text === "string" ? [text] : text).map(run =>
      typeof run === "string" ? { ...own, text: run } : merge({ ...own, text: run.text }, run),
    );
  }

  private textOptions(look: CellStyle) {
    const { lineHeight, direction, linkStyle } = this.options;

    return { ...textStyleOf(look), lineHeight, direction, linkStyle };
  }

  private contextFor(reporter: Reporter): TextContext {
    const { plugins, linkStyle, stopsAtMissing } = this.canvas.context;

    return {
      plugins,
      linkStyle,
      stopsAtMissing,
      report: (...report) => reporter.report(...report),
    };
  }
}

const isEmpty = (text: TextContent): boolean =>
  typeof text === "string"
    ? text === ""
    : text.every(run => (typeof run === "string" ? run : run.text) === "");

/**
 * Divide a width among columns. Those that need little get it, and the others the same part of what is
 * left, but at least what they have to have.
 */
function share(width: number, least: readonly number[], most: readonly number[]): number[] {
  const widths = [...most];
  let open = widths.map((_, i) => i);
  let left = width;

  // At least one column is settled each time, as in the flexible boxes of CSS
  while (open.length > 0) {
    const part = left / open.length;
    const inside = (i: number): number => Math.min(most[i], Math.max(least[i], part));
    const missing = left - sum(open.map(inside));
    const settled = open.filter(i =>
      missing < -TOLERANCE ? least[i] > part : missing > TOLERANCE ? most[i] < part : true,
    );

    const done = new Set(settled);

    for (const i of settled) {
      widths[i] = inside(i);
      left -= widths[i];
    }

    open = open.filter(i => !done.has(i));
  }

  return widths;
}

export const sum = (numbers: readonly number[]): number =>
  numbers.reduce((total, number) => total + number, 0);
