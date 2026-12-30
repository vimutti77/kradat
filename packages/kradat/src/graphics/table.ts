/** Draws tables, and divides them into pages. */

import type { LinkTarget } from "../annotations/target";
import { reportValue } from "../syntax/errors";
import { listFrom, optionsOf } from "../syntax/options";
import type { Canvas, Place } from "./canvas";
import type { Color } from "./color";
import { findNoPlace, PlaceError } from "./content";
import { acceptText } from "./draw-text";
import type { Gradient } from "./gradient";
import { toPoint } from "./matrix";
import type { Point } from "./matrix";
import { tagFor, takeSpace } from "./paint";
import {
  type CellContent,
  Cells,
  type PlacedCell,
  placeRows,
  Reports,
  sum,
  TOLERANCE,
} from "./table-cells";
import { type DrawnRow, drawRows, type TablePart } from "./table-look";
import { addTag, type PdfTag, type Tag } from "./tags";
import type { TextContent, TextOptions, TextStyle } from "./text-layout";
import { checkPlace } from "./values";

/** What a cell says. Without a text, it is empty. Numbers are as `String()` writes them */
export type TableText = TextContent | number | bigint | null | undefined;

/** How a line of a table looks. */
export interface TableLineStyle {
  /** The color of the line, or colors that go over into others. Defaults to that of the table */
  stroke?: Color | Gradient;
  /** How wide the line is, in points. Defaults to that of the table */
  strokeWidth?: number;
  /** Lengths of dashes and of the gaps between them, as for `drawLine()`. Without it, the line has no gaps */
  dash?: readonly number[];
}

/**
 * A line of a table: with `true` as the table has them, with `false` none, or one with a look of its
 * own.
 */
export type TableLine = boolean | TableLineStyle;

/**
 * How a cell looks, or all cells of a column, or those of the head or the foot. What it leaves out is as in what
 * is around it: a cell is as its column, the head or the foot, and these are as the table.
 */
export interface CellStyle extends Omit<TextStyle, "link"> {
  /**
   * Where the lines of the text are. Defaults to `left`, or to `right` for text from right to left
   */
  align?: "left" | "center" | "right" | "justify";
  /** Where the text or the drawing is if the row is higher. Defaults to `top` */
  verticalAlign?: "top" | "middle" | "bottom";
  /**
   * The color of the area. A gradient goes over all cells next to each other that have it. Without it,
   * the cell has the `stripe` of its row, or none
   */
  fill?: Color | Gradient;
  /** How high the row is at least, in points. Defaults to one line of text with its `padding` */
  minHeight?: number;
  /**
   * Which sides have a line, such as `{ bottom: true }`, or `true` or `false` for all of them. Cells next to
   * each other share a line: if both say something about it, it is the wider one. Without it, the lines
   * are those of the table
   */
  lines?: boolean | { top?: TableLine; right?: TableLine; bottom?: TableLine; left?: TableLine };
}

/** A cell with a look of its own. */
export interface TableCell extends CellStyle {
  /** What it says. Without it, the cell is empty */
  text?: TableText;
  /** Where a click on the text leads to, as for `drawText()`. Without it, it is no link */
  link?: LinkTarget;
  /**
   * Draws something in the cell, such as a picture. Positions count from the corner of the cell inside of
   * its padding, and `width` is the space from there to the other side. The row gets as high as the
   * drawing. For that, this is called more than once, so it should do nothing but draw on `cell`. Without it, there is only
   * the `text`
   */
  draw?: (cell: Canvas, width: number) => void;
  /** How many columns it takes. Defaults to 1. With `Infinity`, it takes all that there are */
  colSpan?: number;
  /** How many rows it takes. The rows below leave it out. Defaults to 1 */
  rowSpan?: number;
  /** What it is for screen readers. Defaults to `TH` in the head, and to that of its column elsewhere */
  tag?: "TH" | "TD";
}

/** The cells of a row, from the first column to the last one. Those at the end can be missing. */
export type TableRow = ReadonlyArray<TableText | TableCell>;

/** A column, with the look of its cells. */
export interface TableColumn extends CellStyle {
  /** In points. Defaults to what its cells need, or to its part of the width of the table */
  width?: number;
  /** `TH` if its cells are the titles of their rows, for screen readers. Defaults to `TD` */
  tag?: "TH" | "TD";
}

/** A table, and where to draw it. */
export interface PlacedTable extends Place {
  /**
   * Lists of cells: texts, numbers, or objects for cells with a look of their own. Or the `rest` of a table
   * on another page
   */
  rows: readonly TableRow[] | TableRest;
}

export interface DrawTableOptions
  extends
    Omit<TextStyle, "link">,
    Pick<CellStyle, "verticalAlign" | "minHeight">,
    Pick<TextOptions, "lineHeight" | "direction" | "linkStyle"> {
  /** In points. Defaults to what the cells need, but not more than there is to the right side of the page */
  width?: number;
  /**
   * Rows that do not fit into it are left out, and given back as `rest`. Without it, all rows are drawn,
   * also below the end of the page
   */
  height?: number;
  /** The width of each column, and how its cells look. Defaults to columns that need no more */
  columns?: readonly TableColumn[];
  /** The rows above the others, on each page. Without it, there are none */
  head?: readonly TableRow[];
  /**
   * How the cells of the head look. Without it, their text is bold if neither the table nor the column
   * has a `font`
   */
  headStyle?: CellStyle;
  /**
   * The rows below all others, such as a total. They are there once, at the end. If they go to another
   * page, the last of the others goes with them, unless it is the only one on its page. Without it, there
   * are none
   */
  foot?: readonly TableRow[];
  /**
   * How the cells of the foot look. Without it, their text is bold if neither the table nor the column
   * has a `font`
   */
  footStyle?: CellStyle;
  /** Whether the foot is at the end of each page, as the head is above each. Defaults to false */
  repeatFoot?: boolean;
  /** The space around what is in a cell, in points. Defaults to `{ x: 6, y: 4 }` */
  padding?: number | Partial<Point>;
  /** The color of every other row. Without it, they have none */
  stripe?: Color | Gradient;
  /**
   * Where to draw lines: around all cells, only between the rows, only below the head, or nowhere with
   * `false`. Cells can have others. Defaults to `grid`
   */
  lines?: "grid" | "rows" | "head" | false;
  /** The color of the lines. Defaults to a light gray */
  stroke?: Color | Gradient;
  /** How wide the lines are, in points. Defaults to 0.5 */
  strokeWidth?: number;
  /**
   * Whether the end of a page can divide a row, or rows that share a cell. Defaults to false: only what is
   * too high for a page is divided, and everything else goes to the next page as a whole
   */
  splitRows?: boolean;
  /**
   * What the table is for screen readers. Defaults to `Table`. With `Artifact`, nobody hears any of it
   */
  tag?: Tag;
}

/** What was drawn, and where. */
export interface TableLayout {
  /** In points */
  readonly width: number;
  /** Of the rows on this page, the head and the foot, in points */
  readonly height: number;
  /** Where the columns are */
  readonly columns: ReadonlyArray<{ readonly x: number; readonly width: number }>;
  /** Where the rows are, without those of the head and the foot */
  readonly rows: ReadonlyArray<{ readonly y: number; readonly height: number }>;
  /** What did not fit. Draw it on the next page. Undefined if that was all */
  readonly rest: TableRest | undefined;
}

/** The rows of a table that did not fit. `drawTable()` goes on with them. */
export class TableRest {
  /** @internal */
  constructor(
    /** What is left. The first row can be what is left of one */
    readonly rows: readonly TableRow[],
    /** @internal */
    readonly state: TableState,
  ) {}
}

/** What the next page has to know of those before it */
export interface TableState {
  /** So that the columns have the same width on all pages, and are measured once */
  widths: readonly number[];
  /** The width of the table that these are for, and how much space there was to the right side of the page */
  width: number | undefined;
  room: number;
  /** How many rows are above, for their colors */
  above: number;
  /** Undefined for decoration */
  tag: PdfTag | undefined;
  /** Those of cells that go on */
  cellTags: ReadonlyMap<TableCell, PdfTag | undefined>;
  /** Whether the first row is what is left of one, and so has a tag already */
  isInRow: boolean;
  /** Whether nothing of the first row had a place, in all of the space that there was */
  hadNoSpace: boolean;
  reports: Reports;
}

/** What did not fit on a page */
interface Left {
  rows: readonly TableRow[];
  /** The cells in it that began on this page */
  goingOn: ReadonlyMap<TableCell, CellContent>;
  isInRow: boolean;
}

/** The end of a page in the middle of a row */
interface RowPart {
  contents: CellContent[];
  height: number;
}

/** Rows below each other, as high as their cells need. */
class RowStack {
  readonly rows: CellContent[][] = [];
  heights: number[] = [];
  /** Cells that go on below the last row, and the row that they begin in */
  open: Array<{ content: CellContent; from: number }> = [];

  get height(): number {
    return sum(this.heights);
  }

  /** Add a row if there is space for it, and for the cells that end in it. */
  add(row: CellContent[], space: number): boolean {
    const at = this.rows.length;
    const single = row.filter(({ rowSpan }) => rowSpan === 1);
    const spanning = [...this.open, ...this.spanningIn(row)];
    const ending = spanning.filter(({ content, from }) => from + content.rowSpan === at + 1);
    const heights = [...this.heights, Math.max(0, ...single.map(({ height }) => height))];

    for (const { content, from } of ending) {
      const more = Math.max(0, content.height - sum(heights.slice(from))) / content.rowSpan;

      for (let i = from; i <= at; i++) {
        heights[i] += more;
      }
    }

    if (
      sum(heights) > space + TOLERANCE ||
      [...single, ...ending.map(({ content }) => content)].some(({ isCut }) => isCut)
    ) {
      return false;
    }

    this.rows.push(row);
    this.heights = heights;
    this.open = spanning.filter(item => !ending.includes(item));

    return true;
  }

  /** Add as much of a row as there is space for. All cells of several rows stay open. */
  addPart({ contents, height }: RowPart): void {
    this.open.push(...this.spanningIn(contents));
    this.rows.push(contents);
    this.heights.push(height);
  }

  /** How high the rows are from this one on. */
  heightFrom(row: number): number {
    return sum(this.heights.slice(row));
  }

  private spanningIn(row: CellContent[]) {
    return row
      .filter(({ rowSpan }) => rowSpan > 1)
      .map(content => ({ content, from: this.rows.length }));
  }
}

/**
 * Draw a table. Gives where its rows and columns are, and the `rest` that did not fit into
 * `height`.
 *
 * @example
 * k.drawTable(page, { rows: [["Tea", 2.5], ["Cake", 4]], x: 40, y: 40 }, { head: [["", "Price"]] });
 */
export function drawTable(
  canvas: Canvas,
  table: PlacedTable,
  options: DrawTableOptions = {},
): TableLayout {
  options = optionsOf(options, canvas.context);

  checkPlace(canvas, table);

  return new TablePage(canvas, table, options).draw();
}

/** The tag for a table. Undefined for decoration, and where nothing has tags. */
function tagForTable(canvas: Canvas, given?: Tag): PdfTag | undefined {
  const { context, current, group } = canvas;
  const { tags, autoTag } = context;
  const above = group ? group.tag : tags?.root;
  const tag = tags?.known(given);

  if (tag === undefined && !autoTag && above === tags?.root) {
    return undefined;
  }

  // In a group for a table, there can be a title above it
  const isInTable = above?.name === "Table" || above?.name === "TBody";

  return tagFor(canvas, "group", current, { tag: tag ?? (isInTable ? undefined : "Table") });
}

/** As much of a table as fits on a page. */
class TablePage {
  private readonly source: readonly TableRow[];
  /** What the page before says, if there is one */
  private readonly last: TableState | undefined;
  private readonly reports: Reports;
  private readonly cells: Cells;
  /** How much space there is */
  private readonly height: number;
  private readonly rows: DrawnRow[] = [];
  /** How much of the space the rows take */
  private used = 0;
  /** How many rows the head has, and how high they are */
  private head = { count: 0, height: 0 };
  private foot = new RowStack();
  /** How much of the space the rows cannot have, because the foot is on each page */
  private reserved = 0;
  /** The last rows that belong together: how many they are, and how high */
  private lastGroup = { count: 0, height: 0 };

  constructor(
    private readonly canvas: Canvas,
    private readonly table: PlacedTable,
    private readonly options: DrawTableOptions,
  ) {
    const { rows } = table;
    const isRest = rows instanceof TableRest;
    const { height = Infinity } = options;

    this.source = isRest ? rows.rows : listFrom(rows, "rows of a table", canvas.context);
    this.last = isRest ? rows.state : undefined;
    this.reports = this.last?.reports ?? new Reports(canvas.context);
    this.cells = new Cells(canvas, toPoint(table).x, options, this.reports);
    this.height = Number.isNaN(height) ? Infinity : height;

    if (Number.isNaN(height)) {
      reportValue(this.reports, "The height of a table cannot be NaN", ". It has all of its rows");
    }
  }

  draw(): TableLayout {
    const { canvas, cells, last, options, source } = this;
    const { foot = [], head = [], repeatFoot = false, width } = options;
    const { x, y } = toPoint(this.table);
    const widths = this.knownWidths ?? cells.widthsOf({ head, body: source, foot });

    cells.widths = widths;
    this.add(this.stackOf(head, "head"), "head");
    this.head = { count: this.rows.length, height: this.used };
    this.foot = this.stackOf(foot, "foot");
    this.reserved = repeatFoot ? this.foot.height : 0;

    const left = this.addFoot(this.fill());
    const { body, rows } = this;
    // A head alone says nothing
    const isNothing = left !== undefined && body.length === 0;
    const noPlace = findNoPlace([x, y]);
    const columns = this.placesOf(widths);
    let tag = last?.tag;
    let tags: ReadonlyMap<CellContent, PdfTag> = new Map();

    // The next page goes on with the same rows
    if (isNothing && last) {
      return {
        ...{ width: sum(widths), height: 0, columns, rows: [] },
        rest: new TableRest(source, {
          ...last,
          ...{ widths, width, room: cells.room },
          hadNoSpace: !this.hasSpaceFor(source),
        }),
      };
    }

    if (noPlace !== undefined) {
      this.reports.report(new PlaceError(noPlace), ["table"], ". The table is left out");
    } else if (!isNothing) {
      // Before anything is drawn, so that nothing is left of it if there is an error
      for (const { layout, reports } of rows.flatMap(({ contents }) => contents)) {
        reports.forEach(report => this.reports.report(...report));
        acceptText(canvas, layout);
      }

      tag ??= tagForTable(canvas, options.tag);
      tags = this.addTags(tag, left === undefined);
      drawRows(canvas, rows, { columns, tags, cells, options }, this.reports);
      takeSpace(canvas, { x, y, width: sum(widths), height: this.used });
    }

    return {
      width: sum(widths),
      height: isNothing ? 0 : this.used,
      columns,
      rows: body.map(({ y, height }) => ({ y, height })),
      rest:
        left &&
        new TableRest(left.rows, {
          ...{ widths, width, room: cells.room },
          ...{ tag, reports: this.reports, isInRow: left.isInRow },
          above: (last?.above ?? 0) + body.length - (left.isInRow ? 1 : 0),
          cellTags: new Map([...left.goingOn].map(([cell, content]) => [cell, tags.get(content)])),
          hadNoSpace: !this.hasSpaceFor(left.rows),
        }),
    };
  }

  /** The columns of the page before, if they are right for this one too */
  private get knownWidths(): readonly number[] | undefined {
    const { cells, last } = this;
    const { foot = [], head = [], width } = this.options;

    return last &&
      Object.is(last.width, width) &&
      [head, foot].every(rows => cells.countOf(rows) <= last.widths.length) &&
      // A page can be narrower than the one before
      (width !== undefined || cells.room >= Math.min(last.room, sum(last.widths)) - TOLERANCE)
      ? last.widths
      : undefined;
  }

  /** Rows that are always as high as they need to be. */
  private stackOf(rows: readonly TableRow[], part: TablePart): RowStack {
    const { cells, reports } = this;
    const stack = new RowStack();

    for (const row of placeRows(rows, cells.widths.length, reports)) {
      stack.add(
        row.map(place => cells.layOut(place, part)),
        Infinity,
      );
    }

    return stack;
  }

  private add({ rows, heights }: RowStack, part: TablePart = "body"): void {
    const above = (this.last?.above ?? 0) + this.rows.length - this.head.count;

    for (const [i, contents] of rows.entries()) {
      this.rows.push({
        contents,
        y: this.table.y + this.used,
        height: heights[i],
        part,
        isStriped: part === "body" && (above + i) % 2 === 1,
      });
      this.used += heights[i];
    }
  }

  /** Add rows that have to stay together. */
  private addGroup(stack: RowStack): void {
    this.add(stack);
    this.lastGroup = { count: stack.rows.length, height: stack.height };
  }

  private get body(): DrawnRow[] {
    return this.rows.filter(({ part }) => part === "body");
  }

  /**
   * End the page with the foot, if it belongs there.
   *
   * @param left What is left without it. Gives that, or more if the foot needs the space
   */
  private addFoot(left: Left | undefined): Left | undefined {
    const { canvas, body, foot, height, last, lastGroup, options, source } = this;
    const isPage = height > canvas.height / 2;

    if (foot.rows.length === 0 || (left && (!options.repeatFoot || body.length === 0))) {
      return left;
    }

    // If each page has one, there is space for it already
    if ((options.repeatFoot && body.length > 0) || this.used + foot.height <= height + TOLERANCE) {
      this.add(foot, "foot");

      return left;
    }

    // Nothing is above it, and the next page has no more space either
    if (body.length === 0 && last && (last.hadNoSpace || isPage)) {
      reportValue(
        this.reports,
        `A height of ${height} has no space for the foot of the table`,
        ". It is drawn, and goes further down",
      );
      this.add(foot, "foot");

      return left;
    }

    // At least one row goes with it to the next page, if that leaves another one here
    const count =
      body.length > lastGroup.count || (last === undefined && !isPage) ? lastGroup.count : 0;

    if (count > 0) {
      this.rows.splice(-count);
      this.used -= lastGroup.height;
    }

    return { rows: source.slice(source.length - count), goingOn: new Map(), isInRow: false };
  }

  /** Put as many rows below the head as there is space for. Gives what is left. */
  private fill(): Left | undefined {
    const { canvas, cells, height, last, options, reserved, source } = this;
    const { splitRows = false } = options;
    const placed = placeRows(source, cells.widths.length, this.reports);
    // On the next page, there can be more space than at the end of this one
    const isPage = last !== undefined || height > canvas.height / 2;
    /** Rows that belong together, because they share cells */
    let stack = new RowStack();
    /** How many rows are above them */
    let above = 0;

    for (const row of placed) {
      const space = height - reserved - this.used;
      const free = space - stack.height;
      const contents = row.map(place => cells.layOut(place, "body", free));

      if (stack.add(contents, space)) {
        if (stack.open.length === 0) {
          this.addGroup(stack);
          above += stack.rows.length;
          stack = new RowStack();
        }

        continue;
      }

      const isFirst = above === 0 && stack.rows.length === 0;
      // What is too high for a page has to be divided somewhere
      const canDivide = splitRows || (above === 0 && isPage);
      let part: RowPart | undefined;

      if (canDivide && (splitRows || isFirst)) {
        part = this.partOf(contents, stack, free, isFirst && isPage);
      }

      // There was no space on the page before, or this is all that a page has
      if (!part && isFirst && last && (last.hadNoSpace || height > canvas.height / 2)) {
        part = this.leastOf(row);
      }

      if (!part && (stack.rows.length === 0 || !canDivide)) {
        return { rows: source.slice(above), goingOn: new Map(), isInRow: false };
      }

      const { count, ...left } = this.divide(stack, part, row, placed);

      this.addGroup(stack);
      left.rows = [...left.rows, ...source.slice(above + count)];

      return left.rows.length > 0 ? left : undefined;
    }

    return undefined;
  }

  /**
   * As much of a row as there is space for.
   *
   * @param isNeeded Whether it cannot go to the next page, because there is not more space. If it can,
   *   all of its cells have to begin here
   */
  private partOf(
    contents: CellContent[],
    stack: RowStack,
    free: number,
    isNeeded: boolean,
  ): RowPart | undefined {
    const isComplete = fits(contents, free);

    if (
      isNeeded
        ? !canBegin(contents, free)
        : isComplete ||
          !contents.every(
            ({ cell, drawing, layout, needed }) =>
              layout.lines.length > 0 && (!cell.draw || drawing) && needed <= free + TOLERANCE,
          )
    ) {
      return undefined;
    }

    const fromAbove = stack.open.map(({ content, from }) => {
      const space = stack.heightFrom(from);

      return this.cells.layOut(content, "body", space + free).needed - space;
    });
    const own = contents.map(({ height, needed }) => (isComplete ? height : needed));

    return { contents, height: Math.min(free, Math.max(...own, ...fromAbove)) };
  }

  /** A line of each cell, although there is no space. Otherwise, there would be new pages forever. */
  private leastOf(row: readonly PlacedCell[]): RowPart {
    const contents = row.map((place): CellContent => ({
      ...this.cells.layOut(place, "body", Infinity, 1),
      // The bottom can be below the end of the page
      verticalAlign: "top",
    }));

    reportValue(
      this.reports,
      `A height of ${this.height} has no space for a row of the table`,
      ". It is drawn, and goes further down",
    );

    return { contents, height: Math.max(...contents.map(({ needed }) => needed)) };
  }

  /**
   * End a page below some rows that belong together, or in the middle of one.
   *
   * @param part What there is of the row, if the page ends in it
   * @param placed The rows below
   */
  private divide(
    stack: RowStack,
    part: RowPart | undefined,
    row: readonly PlacedCell[],
    placed: Iterator<PlacedCell[], undefined>,
  ): Left & { count: number } {
    const at = stack.rows.length;

    if (part) {
      stack.addPart(part);
    }

    const open = stack.open.map(({ content, from }) => {
      const contents = stack.rows[from];
      const shown = {
        ...this.cells.layOut(content, "body", stack.heightFrom(from)),
        verticalAlign: content.verticalAlign,
      };

      contents[contents.indexOf(content)] = shown;

      return { content: shown, end: from + shown.rowSpan };
    });
    const single = (part?.contents ?? [])
      .filter(({ rowSpan }) => rowSpan === 1)
      .map(content => ({ content, end: at + 1 }));
    const isInRow =
      part !== undefined &&
      [...single, ...open].some(({ content, end }) => end === at + 1 && content.isCut);
    /** The first row of the next page */
    const next = part && !isInRow ? at + 1 : at;
    const left = [...(isInRow ? single : []), ...open].filter(({ end }) => end > next);

    if (left.length === 0) {
      return { rows: [], goingOn: new Map(), isInRow, count: next };
    }

    const goingOn = new Map<TableCell, CellContent>();
    const below = isInRow ? [] : ((next === at ? row : placed.next().value) ?? []);
    const cells = [
      ...left.map(({ content, end }) => {
        const cell = restOf(content, end - next);

        goingOn.set(cell, content);

        return { column: content.column, cell };
      }),
      ...below.map(({ cell, column, colSpan, rowSpan }) => ({
        column,
        cell: { ...cell, colSpan, rowSpan },
      })),
    ].sort((a, b) => a.column - b.column);

    return { rows: [cells.map(({ cell }) => cell)], goingOn, isInRow, count: next + 1 };
  }

  /** Whether something of the first row fits on a page like this one, if there are no others. */
  private hasSpaceFor(rows: readonly TableRow[]): boolean {
    const { cells, foot, head, height, reports, reserved } = this;
    const [row] = placeRows(rows, cells.widths.length, reports);
    const space = height - head.height - reserved;

    return row
      ? canBegin(
          row.map(place => cells.layOut(place, "body", space)),
          space,
        )
      : // Only the foot is left
        head.height + foot.height <= height + TOLERANCE;
  }

  private placesOf(widths: readonly number[]): TableLayout["columns"] {
    const { x } = this.table;
    const { direction } = this.options;
    let used = 0;

    // The first column is on the side where people begin to read
    return widths.map(width => {
      used += width;

      return { x: direction === "rtl" ? x + sum(widths) - used : x + used - width, width };
    });
  }

  /**
   * Give a tag to each row and cell. Those that go on have one already, and the head and the foot are only
   * read once.
   */
  private addTags(table: PdfTag | undefined, isEnd: boolean): Map<CellContent, PdfTag> {
    const { body, last, rows } = this;
    const tags = new Map<CellContent, PdfTag>();

    if (!table) {
      return tags;
    }

    const isRead = ({ part }: DrawnRow): boolean =>
      part === "body" || (part === "head" ? !last?.tag : isEnd);

    for (const drawn of rows.filter(isRead)) {
      const isKnown = last?.tag && last.isInRow && drawn === body[0];
      // Also without a cell of its own, if those above take all columns
      const row = isKnown ? undefined : addTag(table, "TR");
      const scope = drawn.part === "head" ? "Column" : "Row";

      for (const content of drawn.contents) {
        const { cell, tag: name, colSpan, rowSpan } = content;
        const tag =
          last?.cellTags.get(cell) ?? (row && addTag(row, { name, scope, colSpan, rowSpan }));

        if (tag) {
          tags.set(content, tag);
        }
      }
    }

    return tags;
  }
}

/** Whether all that is in the cells has space. */
const fits = (contents: readonly CellContent[], space: number): boolean =>
  contents.every(({ isCut, needed }) => !isCut && needed <= space + TOLERANCE);

/** Whether there is space for something in one of the cells, so that less is left. */
const canBegin = (contents: readonly CellContent[], space: number): boolean =>
  fits(contents, space) ||
  contents.some(
    ({ drawing, layout: { lines, rest }, needed }) =>
      needed <= space + TOLERANCE &&
      (drawing !== undefined || (rest ? lines.length > 0 : lines.some(({ text }) => text !== ""))),
  );

/** What is left of a cell for the next page. */
const restOf = ({ cell, colSpan, drawing, layout }: CellContent, rowSpan: number): TableCell => ({
  ...cell,
  ...{ text: layout.rest, draw: drawing ? undefined : cell.draw, minHeight: 0, colSpan, rowSpan },
});
