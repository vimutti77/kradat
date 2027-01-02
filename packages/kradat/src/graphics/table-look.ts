/** Draws the rows of a table: their areas, what is in the cells, and the lines. */

import type { Reporter } from "../syntax/errors";
import type { Canvas } from "./canvas";
import type { Color } from "./color";
import { drawGroup } from "./draw-group";
import { drawRectangle } from "./draw-shapes";
import { drawText } from "./draw-text";
import { type Gradient, isGradient } from "./gradient";
import type { Box, Point } from "./matrix";
import { drawInside } from "./paint";
import type { DrawTableOptions, TableLayout } from "./table";
import { type CellContent, type Cells, sum } from "./table-cells";
import { drawLines } from "./table-lines";
import type { PdfTag, Tag } from "./tags";
import { fillOf } from "./values";

/** A row that has its place */
export interface DrawnRow {
  contents: readonly CellContent[];
  y: number;
  height: number;
  part: TablePart;
  isStriped: boolean;
}

/** Where a row is: above the others on each page, one of them, or at the end */
export type TablePart = "head" | "body" | "foot";

/** What the rows of a page have in common */
interface Look {
  columns: TableLayout["columns"];
  /** Those of the cells. Others are decoration */
  tags: ReadonlyMap<CellContent, PdfTag>;
  cells: Pick<Cells, "padding" | "line">;
  options: DrawTableOptions;
}

/** What is in a column of a row */
interface Area {
  content: CellContent;
  fill: Color | Gradient | undefined;
  /** The same for areas that look the same */
  look: string | Gradient | undefined;
}

export function drawRows(
  canvas: Canvas,
  rows: readonly DrawnRow[],
  look: Look,
  reporter: Reporter,
): void {
  const { cells, columns, options } = look;

  if (rows.length === 0 || columns.length === 0) {
    return;
  }

  const areas = areasOf(rows, columns.length, fillOf(options.stripe, reporter));

  drawFills(canvas, areas, rows, columns);

  for (const [i, { contents }] of rows.entries()) {
    for (const content of contents) {
      const { column, colSpan, rowSpan } = content;
      const box = boxOf(rowsOf(rows, i, rowSpan), columns.slice(column, column + colSpan));

      drawContent(canvas, content, box, look);
    }
  }

  drawLines(
    canvas,
    areas.map(row => row.map(({ content }) => content)),
    { rows, columns, lines: options.lines, usual: cells.line },
    reporter,
  );
}

/** The rows of a cell that are on this page. The next ones can be on another page, and here is the foot. */
const rowsOf = (rows: readonly DrawnRow[], from: number, rowSpan: number): DrawnRow[] =>
  rows.slice(from, from + rowSpan).filter(({ part }) => part === rows[from].part);

/** Find out which cell is where, for each column of each row. */
function areasOf(
  rows: readonly DrawnRow[],
  count: number,
  stripe: Color | Gradient | undefined,
): Area[][] {
  const areas = rows.map(() => new Array<Area>(count));

  for (const [i, { contents, isStriped }] of rows.entries()) {
    for (const content of contents) {
      const { column, colSpan, rowSpan } = content;
      const fill = content.fill ?? (isStriped ? stripe : undefined);
      // Colors can be the same without being the same object
      const look = fill && !isGradient(fill) ? JSON.stringify(fill) : fill;

      for (const row of areas.slice(i, i + rowsOf(rows, i, rowSpan).length)) {
        row.fill({ content, fill, look }, column, column + colSpan);
      }
    }
  }

  return areas;
}

/**
 * Draw the colors behind the cells. Cells next to each other are drawn as one area, because viewers show
 * the page between two areas that touch.
 */
function drawFills(
  canvas: Canvas,
  areas: readonly Area[][],
  rows: readonly DrawnRow[],
  columns: TableLayout["columns"],
): void {
  const isDrawn = areas.map(row => row.map(({ fill }) => fill === undefined));

  for (const [i, row] of areas.entries()) {
    for (const [from, { fill, look }] of row.entries()) {
      if (!fill || isDrawn[i][from]) {
        continue;
      }

      const isSame = (row: number, column: number): boolean =>
        !isDrawn[row][column] && areas[row][column].look === look;
      let to = from + 1;
      let end = i + 1;

      while (to < row.length && isSame(i, to)) {
        to++;
      }

      const taken = columns.slice(from, to);

      while (end < areas.length && taken.every((_, column) => isSame(end, from + column))) {
        end++;
      }

      isDrawn.slice(i, end).forEach(row => row.fill(true, from, to));
      drawRectangle(canvas, boxOf(rows.slice(i, end), taken), { fill, tag: "Artifact" });
    }
  }
}

function drawContent(
  canvas: Canvas,
  content: CellContent,
  box: Box,
  { cells: { padding }, tags }: Look,
): void {
  const { drawing, layout, verticalAlign = "top" } = content;
  const tag: Tag = tags.get(content) ?? "Artifact";
  const free = Math.max(0, box.height - content.needed) * PLACES[verticalAlign];
  const place = { x: box.x + padding.x, y: box.y + padding.y + free, tag };

  if (layout.lines.some(({ fragments }) => fragments.length > 0)) {
    drawText(canvas, { layout, x: place.x, y: place.y }, { tag: place.tag });
  }

  if (drawing) {
    drawGroup(canvas, place, group =>
      drawInside(group, drawing.width, on => drawing.draw(on, drawing.width)),
    );
  }
}

/** How much of the free space is above */
const PLACES = { top: 0, middle: 0.5, bottom: 1 };

/** The box that some rows and columns next to each other are in. */
const boxOf = (rows: readonly DrawnRow[], columns: TableLayout["columns"]): Box => ({
  x: Math.min(...columns.map(({ x }) => x)),
  y: rows[0]?.y ?? 0,
  width: sum(columns.map(({ width }) => width)),
  height: sum(rows.map(({ height }) => height)),
});
