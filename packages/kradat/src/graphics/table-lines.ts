/** Finds out where a table has lines, and draws them. */

import { type Reporter, reportValue, wordOrFalseOf, type Words } from "../syntax/errors";
import { optionsOf } from "../syntax/options";
import type { Canvas, StrokeOptions } from "./canvas";
import type { Color } from "./color";
import { drawPath } from "./draw-shapes";
import { type Gradient, isGradient } from "./gradient";
import type { CellStyle, DrawTableOptions, TableLayout, TableLine } from "./table";
import type { DrawnRow } from "./table-look";
import { fillOf, strokeOf } from "./values";

/** How a line looks */
export interface LineLook {
  stroke: Color | Gradient;
  strokeWidth: number;
  dash?: readonly number[];
}

type Side = "top" | "right" | "bottom" | "left";

/** What cells say about their sides. Undefined for what the table decides */
export type CellLines = Partial<Record<Side, LineLook>>;

/** What is in a part of the table: nobody draws lines in it */
interface Part {
  lines?: CellLines;
}

interface LinesOfTable {
  rows: readonly DrawnRow[];
  columns: TableLayout["columns"];
  /** Where they are if the cells say nothing about it, and how they look */
  lines: DrawTableOptions["lines"];
  usual: LineLook;
}

/** Parts of a line that follow each other and look the same */
interface Run {
  line: LineLook;
  from: number;
  to: number;
}

const SIDES = ["top", "right", "bottom", "left"] as const;
const LINES: Words<Exclude<DrawTableOptions["lines"], false | undefined>> = {
  grid: true,
  rows: true,
  head: true,
};
const USUAL: LineLook = { stroke: "#ccc", strokeWidth: 0.5 };

/** Less than the thinnest line, which has a width of 0 (8.4.3.2) */
const NONE: LineLook = { stroke: "#000", strokeWidth: -1 };

/** The lines that a table has if its cells say nothing else. */
export function lineOfTable(
  { stroke, strokeWidth = USUAL.strokeWidth }: DrawTableOptions,
  reporter: Reporter,
): LineLook {
  return {
    stroke: fillOf(stroke, reporter) ?? USUAL.stroke,
    strokeWidth: strokeOf({ strokeWidth }, reporter, USUAL.strokeWidth).strokeWidth,
  };
}

/** What a cell says about its sides. What it leaves out is as the table has it. */
export function linesOfCell(
  lines: CellStyle["lines"],
  usual: LineLook,
  reporter: Reporter,
): CellLines | undefined {
  // Without TypeScript, it can be anything
  const given: unknown = lines;

  if (given === undefined) {
    return undefined;
  }

  if (typeof given !== "boolean" && (typeof given !== "object" || given === null)) {
    reportValue(
      reporter,
      `The lines of a cell have to be true, false, or an object such as { bottom: true }, and cannot be ${JSON.stringify(given)}`,
      ". Kradat ignores them",
    );

    return undefined;
  }

  const sides: Partial<Record<(typeof SIDES)[number], TableLine>> =
    typeof lines === "object"
      ? optionsOf(lines, reporter)
      : { top: lines, right: lines, bottom: lines, left: lines };
  const result: CellLines = {};

  for (const side of SIDES) {
    const line = sides[side];

    if (line !== undefined) {
      result[side] = lineOf(line, usual, reporter);
    }
  }

  return result;
}

function lineOf(line: TableLine, usual: LineLook, reporter: Reporter): LineLook {
  if (typeof line !== "object") {
    return line ? usual : NONE;
  }

  const {
    stroke,
    dash,
    strokeWidth = usual.strokeWidth,
  }: StrokeOptions = optionsOf(line, reporter);
  const valid = strokeOf({ dash, strokeWidth }, reporter, usual.strokeWidth);

  return {
    stroke: fillOf(stroke, reporter) ?? usual.stroke,
    ...valid,
  };
}

/**
 * Draw the lines of a table.
 *
 * @param areas The cell that has each column of each row. It can have several of them
 */
export function drawLines(
  canvas: Canvas,
  areas: ReadonlyArray<readonly Part[]>,
  { rows, columns, lines: wanted, usual }: LinesOfTable,
  reporter: Reporter,
): void {
  // From the left to the right, also if people read it the other way
  const isMirrored = columns.length > 1 && columns[0].x > columns[1].x;
  const across = isMirrored ? columns.toReversed() : columns;
  const cells = isMirrored ? areas.map(row => row.toReversed()) : areas;
  const lines =
    wordOrFalseOf(LINES, wanted, "lines of a table", reporter, ". Kradat uses grid instead") ??
    "grid";
  const isGrid = lines === "grid";
  const last = { row: rows.length, column: columns.length };
  const looks = [usual];
  /** The same object for all lines that look the same, so that they are drawn as one */
  const known = (line: LineLook | undefined): LineLook | undefined => {
    const same = line && looks.find(look => isSame(look, line));

    if (line && !same) {
      looks.push(line);
    }

    return same ?? line;
  };

  /** What the table has between two rows. The first and the last ones are its own sides */
  const between = (row: number): LineLook | undefined => {
    const isInside = row > 0 && row < last.row;
    const isLine =
      isGrid ||
      (isInside &&
        (lines === "rows" ||
          (lines === "head" && rows[row - 1].part === "head" && rows[row].part !== "head")));

    return isLine ? usual : undefined;
  };
  /** For the top of each row, and the bottom of the last one: the line that each column has there */
  const flat = Array.from({ length: last.row + 1 }, (_, row) =>
    across.map((_, column) =>
      known(
        lineBetween(cells[row - 1]?.[column], "bottom", cells[row]?.[column], "top", between(row)),
      ),
    ),
  );
  /** For the left side of each column, and the right one of the last: the line that each row has there */
  const upright = Array.from({ length: last.column + 1 }, (_, column) =>
    rows.map((_, row) =>
      known(
        lineBetween(
          ...([cells[row][column - 1], "right", cells[row][column], "left"] as const),
          isGrid ? usual : undefined,
        ),
      ),
    ),
  );
  const ys = [...rows.map(({ y }) => y), rows[last.row - 1].y + rows[last.row - 1].height];
  const xs = [
    ...across.map(({ x }) => x),
    across[last.column - 1].x + across[last.column - 1].width,
  ];
  const paths = new Map<LineLook, string[]>();
  const add = (line: LineLook, path: string): void => {
    const known = paths.get(line);

    if (known) {
      known.push(path);
    } else {
      paths.set(line, [path]);
    }
  };

  /** How much longer a line is at a corner, where only one other line begins. Otherwise, there is a dent */
  const corner = (row: number, column: number): number => {
    const [above, below] = [upright[column][row - 1], upright[column][row]];

    return above && below ? 0 : ((above ?? below)?.strokeWidth ?? 0) / 2;
  };

  for (const [row, line] of flat.entries()) {
    for (const { line: look, from, to } of runsOf(line)) {
      const start = line[from - 1] ? 0 : corner(row, from);
      const stop = line[to] ? 0 : corner(row, to);

      add(look, `M ${xs[from] - start} ${ys[row]} H ${xs[to] + stop}`);
    }
  }

  for (const [column, line] of upright.entries()) {
    for (const { line: look, from, to } of runsOf(line)) {
      add(look, `M ${xs[column]} ${ys[from]} V ${ys[to]}`);
    }
  }

  // Wide ones are above the others
  for (const [line, path] of [...paths].sort(([a], [b]) => a.strokeWidth - b.strokeWidth)) {
    drawPath(canvas, path.join(" "), { ...line, tag: "Artifact" });
  }
}

/** The line that two cells share. What they say themselves counts more than what the table has. */
function lineBetween(
  first: Part | undefined,
  side: Side,
  second: Part | undefined,
  otherSide: Side,
  usual: LineLook | undefined,
): LineLook | undefined {
  // No line goes through a cell
  if (first === second) {
    return undefined;
  }

  const [one, other] = [first?.lines?.[side], second?.lines?.[otherSide]];
  const wider = one && other && other.strokeWidth > one.strokeWidth ? other : (one ?? other);
  const line = wider ?? usual;

  return line === NONE ? undefined : line;
}

const isSame = (a: LineLook, b: LineLook): boolean =>
  a === b ||
  (a.strokeWidth === b.strokeWidth &&
    String(a.dash ?? "") === String(b.dash ?? "") &&
    // Each gradient goes over what has it, so two of them are never the same
    (a.stroke === b.stroke ||
      (!isGradient(a.stroke) &&
        !isGradient(b.stroke) &&
        JSON.stringify(a.stroke) === JSON.stringify(b.stroke))));

/** Where the same line goes on. */
function runsOf(lines: ReadonlyArray<LineLook | undefined>): Run[] {
  const runs: Run[] = [];

  for (const [i, line] of lines.entries()) {
    const last = runs.at(-1);

    if (line && last?.to === i && last.line === line) {
      last.to++;
    } else if (line) {
      runs.push({ line, from: i, to: i + 1 });
    }
  }

  return runs;
}
