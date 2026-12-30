/** Draws the rows of a table: their areas, what is in the cells, and the lines. */

import type { Reporter } from "../syntax/errors";
import type { Canvas } from "./canvas";
import { type Color, colorOf } from "./color";
import { drawGroup } from "./draw-group";
import { drawPath, drawRectangle } from "./draw-shapes";
import { drawText } from "./draw-text";
import { type Gradient, isGradient } from "./gradient";
import type { Box, Point } from "./matrix";
import type { DrawTableOptions, TableLayout } from "./table";
import { type CellContent, sum } from "./table-cells";
import type { PdfTag, Tag } from "./tags";
import { strokeOf } from "./values";

/** A row that has its place */
export interface DrawnRow {
  contents: readonly CellContent[];
  y: number;
  height: number;
  isHead: boolean;
  isStriped: boolean;
}

/** What the rows of a page have in common */
interface Look {
  columns: TableLayout["columns"];
  /** Those of the cells. Others are decoration */
  tags: ReadonlyMap<CellContent, PdfTag>;
  padding: Point;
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
  const { columns, options } = look;

  if (rows.length === 0 || columns.length === 0) {
    return;
  }

  const { lines = "grid", stroke = "#ccc", strokeWidth = 0.5 } = options;
  const valid = (color: Color | Gradient) => (isGradient(color) ? color : colorOf(color, reporter));
  const stripe = options.stripe && valid(options.stripe);
  const areas = areasOf(rows, columns.length, stripe);

  drawFills(canvas, areas, rows, columns);

  for (const [i, { contents }] of rows.entries()) {
    for (const content of contents) {
      const { column, colSpan, rowSpan } = content;
      const box = boxOf(rows.slice(i, i + rowSpan), columns.slice(column, column + colSpan));

      drawContent(canvas, content, box, look);
    }
  }

  const path = lines === "none" ? "" : pathOf(areas, rows, columns, lines === "grid");

  if (path) {
    drawPath(canvas, path, {
      ...{ stroke: valid(stroke), strokeWidth: strokeOf({ strokeWidth }, reporter).strokeWidth },
      tag: "Artifact",
    });
  }
}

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

      for (const row of areas.slice(i, i + rowSpan)) {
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
  { padding, tags }: Look,
): void {
  const { drawing, layout, verticalAlign = "top" } = content;
  const tag: Tag = tags.get(content) ?? "Artifact";
  const free = Math.max(0, box.height - content.needed) * PLACES[verticalAlign];
  const place = { x: box.x + padding.x, y: box.y + padding.y + free, tag };

  if (layout.lines.some(({ fragments }) => fragments.length > 0)) {
    drawText(canvas, { layout, x: place.x, y: place.y }, { tag: place.tag });
  }

  if (drawing) {
    drawGroup(canvas, place, group => drawing.draw(group, drawing.width));
  }
}

/** How much of the free space is above */
const PLACES = { top: 0, middle: 0.5, bottom: 1 };

/** The lines between the rows, or around all cells. No line goes through a cell. */
function pathOf(
  areas: readonly Area[][],
  rows: readonly DrawnRow[],
  columns: TableLayout["columns"],
  isGrid: boolean,
): string {
  const path: string[] = [];
  const table = boxOf(rows, columns);

  if (isGrid) {
    const { x, y, width, height } = table;

    path.push(`M ${x} ${y} h ${width} v ${height} h ${-width} Z`);
  }

  for (const [i, { y }] of rows.entries()) {
    for (const [from, to] of i === 0
      ? []
      : runsOf(columns.length, column => isEdge(areas[i - 1][column], areas[i][column]))) {
      const { x, width } = boxOf([], columns.slice(from, to));

      path.push(`M ${x} ${y} h ${width}`);
    }
  }

  for (let column = 1; isGrid && column < columns.length; column++) {
    // Columns can go from right to left
    const x = Math.max(columns[column - 1].x, columns[column].x);

    for (const [from, to] of runsOf(rows.length, row =>
      isEdge(areas[row][column - 1], areas[row][column]),
    )) {
      const { y, height } = boxOf(rows.slice(from, to), []);

      path.push(`M ${x} ${y} v ${height}`);
    }
  }

  return path.join(" ");
}

const isEdge = (a: Area, b: Area): boolean => a.content !== b.content;

/** Where something is the case for several numbers in a row: the first one, and the one after the last. */
function runsOf(count: number, isPart: (i: number) => boolean): Array<[from: number, to: number]> {
  const runs: Array<[number, number]> = [];

  for (let i = 0; i < count; i++) {
    if (!isPart(i)) {
      continue;
    }

    const last = runs.at(-1);

    if (last?.[1] === i) {
      last[1]++;
    } else {
      runs.push([i, i + 1]);
    }
  }

  return runs;
}

/** The box that some rows and columns next to each other are in. */
const boxOf = (rows: readonly DrawnRow[], columns: TableLayout["columns"]): Box => ({
  x: Math.min(...columns.map(({ x }) => x)),
  y: rows[0]?.y ?? 0,
  width: sum(columns.map(({ width }) => width)),
  height: sum(rows.map(({ height }) => height)),
});
