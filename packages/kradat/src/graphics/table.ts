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

/**
 * The content of a cell. Without a text, the cell is empty. Numbers appear as `String()` writes
 * them
 */
export type TableText = TextContent | number | bigint | null | undefined;

/** The look of a line of a table */
export interface TableLineStyle {
  /** The color of the line, or a gradient. Defaults to that of the table */
  stroke?: Color | Gradient;
  /** The width of the line, in points. Defaults to that of the table */
  strokeWidth?: number;
  /**
   * The dash pattern: the lengths of dashes and gaps in turns, as for `drawLine()`. Without it, the
   * line is solid
   */
  dash?: readonly number[];
}

/**
 * A line of a table: `true` for the look that the table sets, `false` for no line, or an object
 * with its own look.
 */
export type TableLine = boolean | TableLineStyle;

/**
 * The look of a cell, or of all cells in a column, the head or the foot. A cell takes the settings
 * that you leave out from its column, the head or the foot, and these take them from the table.
 */
export interface CellStyle extends Omit<TextStyle, "link"> {
  /**
   * The horizontal alignment of the text. Defaults to `left`, or to `right` for right-to-left text
   */
  align?: "left" | "center" | "right" | "justify";
  /** The vertical alignment of the text or the drawing, if the row is higher. Defaults to `top` */
  verticalAlign?: "top" | "middle" | "bottom";
  /**
   * The color of the area. A gradient covers all cells next to each other that have it. Without it,
   * the cell has the `stripe` of its row, or no color
   */
  fill?: Color | Gradient;
  /** The minimum height of the row, in points. Defaults to one line of text with its `padding` */
  minHeight?: number;
  /**
   * The sides that have a line, such as `{ bottom: true }`. Use `true` or `false` for all sides.
   * Cells next to each other share a line: if both set it, the wider one is drawn. Without it, the
   * cell has the lines of the table
   */
  lines?: boolean | { top?: TableLine; right?: TableLine; bottom?: TableLine; left?: TableLine };
}

/** A cell with its own look */
export interface TableCell extends CellStyle {
  /** The text of the cell. Without it, the cell is empty */
  text?: TableText;
  /** Makes the text a link, as for `drawText()`. Without it, the text is not a link */
  link?: LinkTarget;
  /**
   * Draws the content of the cell, such as a picture. Positions are measured from the corner of the
   * cell, inside its padding, and `width` is the space inside it. The row becomes as high as the
   * drawing. Kradat calls this function more than once, so it should only draw on `cell`, and
   * change nothing else. Without it, there is only the `text`
   */
  draw?: (cell: Canvas, width: number) => void;
  /**
   * The number of columns that the cell covers. Defaults to 1. With `Infinity`, it covers all
   * remaining columns
   */
  colSpan?: number;
  /** The number of rows that the cell covers. Leave it out in the rows below. Defaults to 1 */
  rowSpan?: number;
  /**
   * The tag for screen readers. Defaults to `TH` in the head, and to the tag of its column
   * elsewhere
   */
  tag?: "TH" | "TD";
}

/**
 * The cells of a row, from the first column to the last. You can leave out empty cells at the end.
 */
export type TableRow = ReadonlyArray<TableText | TableCell>;

/** A column, with the look of its cells */
export interface TableColumn extends CellStyle {
  /**
   * The width in points. Defaults to what its cells need, or to its share of the width of the table
   */
  width?: number;
  /**
   * The tag for screen readers. Use `TH` if the cells are the headers of their rows. Defaults to
   * `TD`
   */
  tag?: "TH" | "TD";
}

/** A table, and where to draw it */
export interface PlacedTable extends Place {
  /**
   * The rows, as lists of cells: texts, numbers, or objects for cells with their own look. To
   * continue a table on another page, pass its `rest`
   */
  rows: readonly TableRow[] | TableRest;
}

export interface DrawTableOptions
  extends
    Omit<TextStyle, "link">,
    Pick<CellStyle, "verticalAlign" | "minHeight">,
    Pick<TextOptions, "lineHeight" | "direction" | "linkStyle"> {
  /** The width in points. Defaults to what the cells need, up to the right side of the page */
  width?: number;
  /**
   * The space for the table. Rows that do not fit come back as `rest`. Without it, all rows are
   * drawn, even beyond the end of the page
   */
  height?: number;
  /**
   * The width of each column, and the look of its cells. Defaults to columns that are as wide as
   * their content
   */
  columns?: readonly TableColumn[];
  /** The header rows, which are repeated on each page. Without it, there are none */
  head?: readonly TableRow[];
  /**
   * The look of the head. Without it, the text is bold if neither the table nor the column has a
   * `font`
   */
  headStyle?: CellStyle;
  /**
   * The rows at the end of the table, such as a total. They appear once. If they move to another
   * page, the last row moves with them, unless it is the only one on its page. Without it, there
   * are none
   */
  foot?: readonly TableRow[];
  /**
   * The look of the foot. Without it, the text is bold if neither the table nor the column has a
   * `font`
   */
  footStyle?: CellStyle;
  /**
   * Whether to repeat the foot at the end of each page, as the head is repeated at the top.
   * Defaults to false
   */
  repeatFoot?: boolean;
  /** The space around the content of a cell, in points. Defaults to `{ x: 6, y: 4 }` */
  padding?: number | Partial<Point>;
  /** The color of every other row. Without it, there is none */
  stripe?: Color | Gradient;
  /**
   * The lines of the table: `grid` for lines around all cells, `rows` for lines between the rows,
   * `head` for a single line below the head, or `false` for none. Cells can have their own lines.
   * Defaults to `grid`
   */
  lines?: "grid" | "rows" | "head" | false;
  /** The color of the lines. Defaults to a light gray */
  stroke?: Color | Gradient;
  /** The width of the lines, in points. Defaults to 0.5 */
  strokeWidth?: number;
  /**
   * Whether to split rows at the end of a page. Defaults to false: a row moves to the next page as
   * a whole, together with rows that share a cell with it. Only rows that are too high for a page
   * are split
   */
  splitRows?: boolean;
  /**
   * The tag for screen readers. Defaults to `Table`. With `Artifact`, screen readers skip the table
   */
  tag?: Tag;
}

/** The part of the table that was drawn, and its positions */
export interface TableLayout {
  /** The width in points */
  readonly width: number;
  /** The height of the rows on this page with the head and the foot, in points */
  readonly height: number;
  /** The positions of the columns */
  readonly columns: ReadonlyArray<{ readonly x: number; readonly width: number }>;
  /** The positions of the rows, without the head and the foot */
  readonly rows: ReadonlyArray<{ readonly y: number; readonly height: number }>;
  /** The rows that did not fit. Draw them on the next page. Undefined if all rows are drawn */
  readonly rest: TableRest | undefined;
}

/** The rows of a table that did not fit. Pass them to `drawTable()` to continue the table. */
export class TableRest {
  /** @internal */
  constructor(
    /** The rows that are left. The first one can be the rest of a row that was split */
    readonly rows: readonly TableRow[],
    /** @internal */
    readonly state: TableState,
  ) {
    rowsOnly.set(rows, state);
  }
}

/**
 * What was said about the space for the rows of a rest. Callers can pass only these, as a new table with other options.
 * But a row that is higher than each page would go to the next page forever then.
 */
const rowsOnly = new WeakMap<object, Pick<TableState, "hadNoSpace">>();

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
 * Draw a table. Returns the positions of its rows and columns, and the `rest` that did not fit into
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
  /** The same if a caller has passed only the rows that it left */
  private readonly before: Pick<TableState, "hadNoSpace"> | undefined;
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
    this.before = this.last ?? rowsOnly.get(this.source);
    this.reports = this.last?.reports ?? new Reports(canvas.context);
    this.cells = new Cells(canvas, toPoint(table).x, options, this.reports);
    this.height = Number.isNaN(height) ? Infinity : height;

    if (Number.isNaN(height)) {
      reportValue(this.reports, "The height of a table cannot be NaN", ". Kradat draws all rows");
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
      this.reports.report(new PlaceError(noPlace), ["table"], ". Kradat leaves the table out");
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
    const { before, body, canvas, foot, height, lastGroup, options, source } = this;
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
    if (body.length === 0 && before && (before.hadNoSpace || isPage)) {
      reportValue(
        this.reports,
        `A height of ${height} has no space for the foot of the table`,
        ". Kradat draws it anyway, beyond the height",
      );
      this.add(foot, "foot");

      return left;
    }

    // At least one row goes with it to the next page, if that leaves another one here
    const count =
      body.length > lastGroup.count || (before === undefined && !isPage) ? lastGroup.count : 0;

    if (count > 0) {
      this.rows.splice(-count);
      this.used -= lastGroup.height;
    }

    return { rows: source.slice(source.length - count), goingOn: new Map(), isInRow: false };
  }

  /** Put as many rows below the head as there is space for. Gives what is left. */
  private fill(): Left | undefined {
    const { before, canvas, cells, height, options, reserved, source } = this;
    const { splitRows = false } = options;
    const placed = placeRows(source, cells.widths.length, this.reports);
    // On the next page, there can be more space than at the end of this one
    const isPage = before !== undefined || height > canvas.height / 2;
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
      if (!part && isFirst && before && (before.hadNoSpace || height > canvas.height / 2)) {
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
      ". Kradat draws it anyway, beyond the height",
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
