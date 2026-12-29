/** Draws tables: how wide columns are, how high rows are, and which of them fit. */

import { PdfError } from "../syntax/errors";
import type { Canvas } from "./canvas";
import type { Color } from "./color";
import type { DrawingContext } from "./context";
import type { Point } from "./matrix";
import {
  layoutText,
  type TextContent,
  type TextLayout,
  type TextOptions,
  type TextStyle,
} from "./text-layout";

/** How a cell looks, or all cells of a column, or those of the head */
export interface CellStyle extends TextStyle {
  align?: TextOptions["align"];
  /** The color of the area */
  fill?: Color;
}

/** A cell with a look of its own. */
export interface TableCell extends CellStyle {
  text: TextContent;
  /** How many columns it goes over. Defaults to 1 */
  span?: number;
}

export type TableRow = ReadonlyArray<TextContent | TableCell>;

export interface TableColumn extends CellStyle {
  /** Defaults to what its texts need, or to its part of what the others leave */
  width?: number;
}

export interface TableOptions
  extends Point, TextStyle, Pick<TextOptions, "lineHeight" | "direction" | "linkStyle"> {
  /** Defaults to what the texts need */
  width?: number;
  /** Rows that do not fit into it are left out, and given back as `rest` */
  height?: number;
  columns?: readonly TableColumn[];
  /** The row above the others, which is also drawn above the `rest` */
  head?: TableRow;
  /** The head is bold, if there is no `font` for it and for the table */
  headStyle?: CellStyle;
  /** The space around the text of a cell. Defaults to `{ x: 6, y: 4 }` */
  padding?: number | Point;
  /** The color of every other row */
  stripe?: Color;
  /** Where to draw lines: between the rows, or around all cells. Defaults to `rows` */
  lines?: "rows" | "grid" | "none";
  /** The color of the lines. Defaults to a light gray */
  stroke?: Color;
  /** Defaults to 0.5 */
  strokeWidth?: number;
}

/** What was drawn, and where. */
export interface TableLayout {
  readonly width: number;
  readonly height: number;
  readonly columns: ReadonlyArray<{ readonly x: number; readonly width: number }>;
  /** Without the head */
  readonly rows: ReadonlyArray<{ readonly y: number; readonly height: number }>;
  /** What did not fit. Draw it on the next page */
  readonly rest: TableRest | undefined;
}

/** The rows of a table that did not fit. `drawTable()` goes on with them. */
export class TableRest {
  /** @internal */
  constructor(
    readonly rows: readonly TableRow[],
    /** @internal So that the columns have the same width on all pages, and are measured once */
    readonly measured: Measured,
    /** @internal How many rows are above, for their colors */
    readonly above: number,
  ) {}
}

interface Measured {
  /** What the table should have, for which the columns were measured */
  width: number | undefined;
  widths: readonly number[];
}

/** A row that is ready to be drawn */
interface Row {
  height: number;
  cells: Array<{
    cell: TableCell;
    column: number;
    span: number;
    fill: Color | undefined;
    layout: TextLayout;
  }>;
}

const isCell = (cell: TextContent | TableCell): cell is TableCell =>
  typeof cell === "object" && "text" in cell;

const toCell = (cell: TextContent | TableCell): TableCell => (isCell(cell) ? cell : { text: cell });

const spanOf = ({ span = 1 }: TableCell): number => (span >= 1 ? Math.floor(span) : 1);

/** How many columns a row has. A cell can go over all others, whatever their number is */
const countOf = (row: TableRow): number =>
  sum(row.map(cell => spanOf(toCell(cell))).map(span => (Number.isFinite(span) ? span : 1)));

export function drawTable(
  canvas: Canvas,
  context: DrawingContext,
  table: readonly TableRow[] | TableRest,
  options: TableOptions,
): TableLayout {
  const { x, y, height = Infinity, head } = options;
  const rows = table instanceof TableRest ? table.rows : table;
  const layouts = new Layouts(context, options);
  const known = table instanceof TableRest ? table.measured : undefined;
  const widths =
    known && known.width === options.width
      ? known.widths
      : layouts.widthsOf(head ? [head, ...rows] : rows, head !== undefined);
  const above = table instanceof TableRest ? table.above : 0;
  const width = sum(widths);
  const drawn: Array<Row & { y: number; isHead: boolean }> = [];
  let bottom = 0;
  const add = (row: Row, isHead: boolean): void => {
    drawn.push({ ...row, y: y + bottom, isHead });
    bottom += row.height;
  };
  let left: readonly TableRow[] = [];
  let isDivided = false;

  if (head) {
    add(layouts.rowOf(head, widths, true), true);
  }

  for (const [i, source] of rows.entries()) {
    const row = layouts.rowOf(source, widths, false);

    if (bottom + row.height <= height) {
      add(row, false);
      continue;
    }

    left = rows.slice(i);

    // One that is too high would never fit. But perhaps it does on the next page, if this is the end of one
    if (i === 0 && (table instanceof TableRest || height > canvas.height / 2)) {
      const parts = layouts.divide(source, widths, height - bottom);

      if (parts) {
        add(parts.row, false);
        left = [parts.rest, ...left.slice(1)];
        isDivided = true;
      }
    }

    break;
  }

  const body = drawn.filter(({ isHead }) => !isHead);
  const isNothing = body.length === 0 && left.length > 0;
  const columns = widths.map((width, i) => ({ x: x + sum(widths.slice(0, i)), width }));

  // A head alone says nothing
  if (!isNothing) {
    drawCells(canvas, drawn, columns, above, layouts.padding, options);
  }

  return {
    width,
    height: isNothing ? 0 : bottom,
    columns,
    rows: body.map(({ y, height }) => ({ y, height })),
    rest:
      left.length > 0
        ? new TableRest(
            left,
            { width: options.width, widths },
            above + body.length - (isDivided ? 1 : 0),
          )
        : undefined,
  };
}

/** Turns rows into texts that have their place. */
class Layouts {
  readonly padding: Point;

  constructor(
    private readonly context: DrawingContext,
    private readonly options: TableOptions,
  ) {
    const { padding = { x: 6, y: 4 } } = options;

    this.padding = typeof padding === "number" ? { x: padding, y: padding } : padding;

    if (!(this.padding.x >= 0 && this.padding.y >= 0)) {
      throw new PdfError("invalid-use", "The padding of a table cannot be less than 0");
    }
  }

  /** How wide the columns have to be for these rows. */
  widthsOf(rows: readonly TableRow[], hasHead: boolean): number[] {
    const { columns = [], width } = this.options;
    const count = rows.reduce((most, row) => Math.max(most, countOf(row)), columns.length);
    const needed = Array.from({ length: count }, (_, i) => columns[i]?.width ?? 0);

    const isOpen = needed.map((_, i) => columns[i]?.width === undefined);
    /** How wide the texts are that go over several columns */
    const wide: Array<{ open: number[]; missing: () => number }> = [];

    for (const [i, row] of rows.entries()) {
      for (const { cell, column, span } of placesOf(row, count)) {
        const taken = needed.map((_, i) => i).slice(column, column + span);
        const open = taken.filter(i => isOpen[i]);

        if (open.length > 0) {
          const { text, ...style } = this.styleOf(cell, column, hasHead && i === 0);
          const layout = layoutText(text, { ...style, width: undefined }, this.context);
          // A little more, so that no line ends because of how numbers are rounded
          const width = layout.width + 2 * this.padding.x + 0.01;

          if (span === 1) {
            needed[column] = Math.max(needed[column], width);
          } else {
            wide.push({ open, missing: () => width - sum(taken.map(i => needed[i])) });
          }
        }
      }
    }

    for (const { open, missing } of wide) {
      const more = Math.max(0, missing()) / open.length;

      for (const i of open) {
        needed[i] += more;
      }
    }

    return width === undefined ? needed : fit(needed, isOpen, width);
  }

  rowOf(row: TableRow, widths: readonly number[], isHead: boolean, height?: number): Row {
    const cells = placesOf(row, widths.length).map(({ cell, column, span }) => {
      const { text, fill, ...style } = this.styleOf(cell, column, isHead);
      const width = sum(widths.slice(column, column + span)) - 2 * this.padding.x;

      if (!(width > 0)) {
        throw new PdfError("invalid-use", "The table is too narrow for its columns");
      }

      return {
        ...{ cell, column, span, fill },
        layout: layoutText(text, { ...style, width, height }, this.context),
      };
    });

    return {
      cells,
      height: Math.max(0, ...cells.map(({ layout }) => layout.height)) + 2 * this.padding.y,
    };
  }

  /** The part of a row that fits, and what is left of it. */
  divide(
    row: TableRow,
    widths: readonly number[],
    height: number,
  ): { row: Row; rest: TableRow } | undefined {
    const part = this.rowOf(row, widths, false, height - 2 * this.padding.y);

    return part.cells.some(({ layout }) => layout.lines.length > 0)
      ? {
          row: part,
          rest: part.cells.map(({ cell, layout }) => ({ ...cell, text: layout.rest ?? "" })),
        }
      : undefined;
  }

  private styleOf(cell: TableCell, column: number, isHead: boolean) {
    const { options } = this;
    const { width: _, ...ofColumn } = options.columns?.[column] ?? {};
    const { font, size, color, underline, strikethrough, letterSpacing, rise, features } = options;
    const { lineHeight, direction, linkStyle, link } = options;
    const ofHead = { ...(font ? {} : { font: "Helvetica-Bold" as const }), ...options.headStyle };
    const { span: _span, ...ofCell } = cell;

    return {
      ...{ font, size, color, underline, strikethrough, letterSpacing, rise, features },
      ...{ lineHeight, direction, linkStyle, link },
      ...ofColumn,
      ...(isHead && ofHead),
      ...ofCell,
    };
  }
}

/** Which columns the cells of a row take. */
function placesOf(
  row: TableRow,
  count: number,
): Array<{ cell: TableCell; column: number; span: number }> {
  let column = 0;

  return row.map(source => {
    const cell = toCell(source);
    const place = { cell, column, span: Math.min(spanOf(cell), count - column) };

    column += place.span;

    return place;
  });
}

/** Give each column its part of the width. Narrow ones get what they need first. */
function fit(needed: readonly number[], isOpen: readonly boolean[], width: number): number[] {
  const widths = [...needed];
  const open = widths.flatMap((_, i) => (isOpen[i] ? [i] : []));
  let left = width - sum(widths.filter((_, i) => !isOpen[i]));
  const total = sum(open.map(i => widths[i]));

  if (total <= left) {
    for (const i of open) {
      widths[i] = total > 0 ? (widths[i] / total) * left : left / open.length;
    }

    return widths;
  }

  open.sort((a, b) => widths[a] - widths[b]);

  for (const [done, i] of open.entries()) {
    widths[i] = Math.min(widths[i], left / (open.length - done));
    left -= widths[i];
  }

  return widths;
}

function drawCells(
  canvas: Canvas,
  rows: ReadonlyArray<Row & { y: number; isHead: boolean }>,
  columns: TableLayout["columns"],
  above: number,
  padding: Point,
  options: TableOptions,
): void {
  const { x, stripe, lines = "rows", stroke = "#ccc", strokeWidth = 0.5 } = options;
  const width = widthOf(columns);
  const heads = rows.filter(({ isHead }) => isHead).length;

  for (const [i, { cells, y, height }] of rows.entries()) {
    if (stripe && i >= heads && (above + i - heads) % 2 === 1) {
      canvas.drawRectangle({ x, y, width, height, fill: stripe });
    }

    // Cells next to each other in one piece, because viewers show the page between two areas
    for (let from = 0, to = 0; from < cells.length; from = to) {
      const { column, fill } = cells[from];

      while (to < cells.length && cells[to].fill === fill) {
        to++;
      }

      const { column: last, span } = cells[to - 1];
      const taken = columns.slice(column, last + span);

      if (fill && taken.length > 0) {
        canvas.drawRectangle({ x: taken[0].x, y, width: widthOf(taken), height, fill });
      }
    }
  }

  for (const { cells, y } of rows) {
    for (const { column, layout } of cells) {
      canvas.drawText(layout, { x: columns[column].x + padding.x, y: y + padding.y });
    }
  }

  const path: string[] = [];

  if (lines !== "none") {
    for (const { y } of rows.slice(1)) {
      path.push(`M ${x} ${y} h ${width}`);
    }
  }

  if (lines === "grid") {
    const [first] = rows;
    const last = rows[rows.length - 1];

    path.push(`M ${x} ${first.y} h ${width} V ${last.y + last.height} h ${-width} Z`);

    for (const [i, { x }] of columns.entries()) {
      // No line goes through a cell that is wider
      for (const { cells, y, height } of i === 0 ? [] : rows) {
        if (!cells.some(({ column, span }) => column < i && column + span > i)) {
          path.push(`M ${x} ${y} v ${height}`);
        }
      }
    }
  }

  if (path.length > 0) {
    canvas.drawPath(path.join(" "), { stroke, strokeWidth });
  }
}

const widthOf = (columns: TableLayout["columns"]): number => sum(columns.map(({ width }) => width));

const sum = (numbers: readonly number[]): number =>
  numbers.reduce((total, number) => total + number, 0);
