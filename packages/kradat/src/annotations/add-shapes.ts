import type { PdfPage } from "../document/page";
import type { Ellipse, Line } from "../graphics/canvas";
import { type Color, componentsOf } from "../graphics/color";
import { drawGroup } from "../graphics/draw-group";
import { boxOfEllipse, NO_RADIUS } from "../graphics/draw-shapes";
import {
  type Box,
  boxAround,
  Matrix,
  type Point,
  toBox,
  toPoint,
  toPoints,
} from "../graphics/matrix";
import { strokeOf } from "../graphics/values";
import { PdfError, wordOf } from "../syntax/errors";
import { listFrom, optionsOf } from "../syntax/options";
import { type DictEntries, PdfDict, PdfName } from "../syntax/values";
import { addComment, type AnnotationOptions, numbersOf } from "./add-annotation";
import { PdfAnnotation } from "./annotation";
import { markupColor } from "./markup";
import { LINE_ENDS, scaleOf, shapeOf } from "./shapes";

/** The shape at an end of a line. The names are those of PDF files (ISO 32000-1, table 176). */
export type LineEnd =
  /** An open arrow: two lines that meet at the end */
  | "OpenArrow"
  /** A closed arrow: a triangle with its tip at the end */
  | "ClosedArrow"
  /** A reversed open arrow, whose tip points towards the line */
  | "ROpenArrow"
  /** A reversed closed arrow, whose tip points towards the line */
  | "RClosedArrow"
  /** A circle around the end */
  | "Circle"
  /** A square around the end */
  | "Square"
  /** A diamond around the end */
  | "Diamond"
  /** A short line across the end */
  | "Butt"
  /** A short, slanted line across the end */
  | "Slash";

export interface OutlineOptions extends AnnotationOptions {
  /** The color of the line. Defaults to red, or to no line for an area with a `fill` */
  stroke?: Color;
  /** The width of the line, in points. Defaults to 1 */
  strokeWidth?: number;
  /**
   * The dash pattern: the lengths of dashes and gaps in turns, such as `[4, 2]`. Without it, the
   * line is solid
   */
  dash?: readonly number[];
}

export interface LineAnnotationOptions extends OutlineOptions {
  /** The shape at the start of the line, such as `Circle`. Without it, there is none */
  start?: LineEnd;
  /** The shape at the end of the line, such as `ClosedArrow`. Without it, there is none */
  end?: LineEnd;
  /** The color inside a closed `start` or `end`. Defaults to the color of the line */
  fill?: Color;
}

export interface ShapeAnnotationOptions extends OutlineOptions {
  /** The color of the area. Without it, the area is transparent */
  fill?: Color;
}

const LINE_COLOR = markupColor("Line");

/** The space that a line needs on each side of its points, as a multiple of its width: half of it is there */
const EDGE = 0.5;
/** Sharp corners are longer than the line is wide, up to 10 times (8.4.3.5) */
const CORNERS = 5;
/** Arrows are as large as the line is wide, and those at the end of a short one go beyond its start */
const ENDS = 10.5;

/** Add a line that people can move and remove, unlike a line of `drawLine()` */
export function addLineAnnotation(
  page: PdfPage,
  line: Line,
  options: LineAnnotationOptions = {},
): PdfAnnotation<"Line"> {
  options = optionsOf(options, page.context);

  return addOpenLine(page, "Line", [toPoint(line.from), toPoint(line.to)], options);
}

/**
 * Add a line with several parts that people can move and remove, such as an arrow around something.
 *
 * @param points The start of the line, its corners, and its end
 */
export function addPolyLineAnnotation(
  page: PdfPage,
  points: readonly Point[],
  options: LineAnnotationOptions = {},
): PdfAnnotation<"PolyLine"> {
  options = optionsOf(options, page.context);
  points = toPoints(points);

  return addOpenLine(
    page,
    "PolyLine",
    points.length < 2 ? new PdfError("invalid-use", "A line needs at least two points") : points,
    options,
  );
}

/**
 * Add a rectangle that people can move and remove, unlike a rectangle of `drawRectangle()`.
 *
 * @param box The position and the size of the rectangle
 */
export function addRectangleAnnotation(
  page: PdfPage,
  box: Box,
  options: ShapeAnnotationOptions = {},
): PdfAnnotation<"Square"> {
  options = optionsOf(options, page.context);

  return addShape(page, "Square", cornersOf(toBox(box)), options, EDGE);
}

/**
 * Add a circle or an ellipse that people can move and remove.
 *
 * @param ellipse The center, and the `radius`, or `radiusX` and `radiusY`
 */
export function addEllipseAnnotation(
  page: PdfPage,
  ellipse: Ellipse,
  options: ShapeAnnotationOptions = {},
): PdfAnnotation<"Circle"> {
  options = optionsOf(options, page.context);

  const box = boxOfEllipse(ellipse);

  return addShape(
    page,
    "Circle",
    box ? cornersOf(box) : new PdfError("invalid-use", NO_RADIUS),
    options,
    EDGE,
  );
}

/**
 * Add a polygon that people can move and remove: an area with any number of corners.
 *
 * @param points The corners, three or more
 */
export function addPolygonAnnotation(
  page: PdfPage,
  points: readonly Point[],
  options: ShapeAnnotationOptions = {},
): PdfAnnotation<"Polygon"> {
  options = optionsOf(options, page.context);
  points = toPoints(points);

  return addShape(
    page,
    "Polygon",
    points.length < 3
      ? new PdfError("invalid-use", "An area needs at least three corners")
      : points,
    options,
    CORNERS,
    () => ({ Vertices: numbersOf(page, points) }),
  );
}

/**
 * Add lines that somebody wrote or drew by hand. People can move and remove them.
 *
 * @param lines The points of each line. A line with a single point is a dot, and a line without
 * points is left out
 */
export function addInkAnnotation(
  page: PdfPage,
  lines: ReadonlyArray<readonly Point[]>,
  options: OutlineOptions = {},
): PdfAnnotation<"Ink"> {
  options = optionsOf(options, page.context);

  // People can touch a screen without drawing anything
  const drawn = listFrom(lines, "lines", page.context)
    .map(points => toPoints(listFrom(points, "points of a line", page.context)))
    .filter(points => points.length > 0);

  return addShape(
    page,
    "Ink",
    drawn.length === 0
      ? new PdfError("invalid-use", "A drawing needs at least one line with a point")
      : drawn.flat(),
    options,
    EDGE,
    () => ({ InkList: drawn.map(points => numbersOf(page, points)) }),
  );
}

function addOpenLine<T extends "Line" | "PolyLine">(
  page: PdfPage,
  type: T,
  points: readonly Point[] | PdfError,
  options: LineAnnotationOptions,
): PdfAnnotation<T> {
  const { fill, stroke = LINE_COLOR } = options;
  const start = wordOf(LINE_ENDS, options.start, "start of a line", page.context);
  const end = wordOf(LINE_ENDS, options.end, "end of a line", page.context);
  const hasEnds = start !== undefined || end !== undefined;

  return addShape(
    page,
    type,
    points,
    options,
    hasEnds ? ENDS : type === "Line" ? EDGE : CORNERS,
    () => ({
      [type === "Line" ? "L" : "Vertices"]:
        points instanceof PdfError ? undefined : numbersOf(page, points),
      LE: hasEnds ? [start, end].map(name => PdfName.of(name ?? "None")) : undefined,
    }),
    { stroke, fill: hasEnds ? (fill ?? stroke) : undefined },
  );
}

/**
 * Add a shape that viewers know how to draw.
 *
 * @param options Another annotation can be these. A copy of it with "..." would lose who wrote it
 * @param space How much space its line needs around the points, as a multiple of its width
 */
function addShape<T extends "Line" | "PolyLine" | "Square" | "Circle" | "Polygon" | "Ink">(
  page: PdfPage,
  type: T,
  points: readonly Point[] | PdfError,
  options: OutlineOptions,
  space: number,
  entries: () => DictEntries = () => ({}),
  { fill, stroke = fill ? undefined : LINE_COLOR }: ShapeAnnotationOptions = options,
): PdfAnnotation<T> {
  const { context, matrix } = page;
  const { strokeWidth = 1, dash } = strokeOf(options, context);
  const width = stroke ? strokeWidth : 0;
  // Files have lengths in the units of the page, which are larger than a point on some
  const unit = scaleOf(matrix);

  return addComment(
    page,
    PdfAnnotation<T>,
    type,
    points instanceof PdfError ? points : around(points, width * space),
    options,
    () => ({
      // Without a line, viewers would draw a black one
      C: stroke ? [...componentsOf(stroke, context)] : [],
      IC: fill ? [...componentsOf(fill, context)] : undefined,
      BS: new PdfDict({
        W: width * unit,
        S: PdfName.of(dash?.length ? "D" : "S"),
        D: dash?.length ? dash.map(length => length * unit) : undefined,
      }),
      ...entries(),
    }),
    (look, { annotation: { dict }, box, opacity }) => {
      const toLook = matrix.inverse?.andThen(Matrix.translate(-box.x, -box.y));
      const draw = toLook && shapeOf(dict, toLook);

      if (draw) {
        drawGroup(look, { opacity }, draw);
      }
    },
  );
}

const cornersOf = ({ x, y, width, height }: Box): Point[] => [
  { x, y },
  { x: x + width, y: y + height },
];

/** The box around points, with some space on all sides. */
function around(points: readonly Point[], space: number): Box {
  const { x, y, width, height } = boxAround(points);

  return { x: x - space, y: y - space, width: width + 2 * space, height: height + 2 * space };
}
