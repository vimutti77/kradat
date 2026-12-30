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

/** What is at an end of a line. The names are those of PDF files (ISO 32000-1, table 176). */
export type LineEnd =
  /** Two lines that meet at the end */
  | "OpenArrow"
  /** A triangle with its tip at the end */
  | "ClosedArrow"
  /** An open arrow the other way round, whose tip is towards the line */
  | "ROpenArrow"
  /** A closed arrow the other way round, whose tip is towards the line */
  | "RClosedArrow"
  /** A circle around the end */
  | "Circle"
  /** A square around the end */
  | "Square"
  /** A square that stands on a corner, around the end */
  | "Diamond"
  /** A short line across the end */
  | "Butt"
  /** A short line across the end that leans to one side */
  | "Slash";

export interface OutlineOptions extends AnnotationOptions {
  /** The color of the line. Defaults to red, or to no line for an area with a `fill` */
  stroke?: Color;
  /** How wide the line is, in points. Defaults to 1 */
  strokeWidth?: number;
  /**
   * Lengths of dashes and of the gaps between them, in turns, such as `[4, 2]`. Without it, the
   * line has no gaps
   */
  dash?: readonly number[];
}

export interface LineAnnotationOptions extends OutlineOptions {
  /** What is where the line starts, such as `Circle`. Without it, there is nothing */
  start?: LineEnd;
  /** What is where the line ends, such as `ClosedArrow`. Without it, there is nothing */
  end?: LineEnd;
  /** The color inside of a closed `start` or `end`. Defaults to that of the line */
  fill?: Color;
}

export interface ShapeAnnotationOptions extends OutlineOptions {
  /** The color of the area. Without it, people see the page inside of the line */
  fill?: Color;
}

const LINE_COLOR = markupColor("Line");

/** The space that a line needs on each side of its points, as a multiple of its width: half of it is there */
const EDGE = 0.5;
/** Sharp corners are longer than the line is wide, up to 10 times (8.4.3.5) */
const CORNERS = 5;
/** Arrows are as large as the line is wide, and those at the end of a short one go beyond its start */
const ENDS = 10.5;

/** Draw a line that people can move and remove, unlike that of `drawLine()`. */
export function addLineAnnotation(
  page: PdfPage,
  line: Line,
  options: LineAnnotationOptions = {},
): PdfAnnotation<"Line"> {
  options = optionsOf(options, page.context);

  return addOpenLine(page, "Line", [toPoint(line.from), toPoint(line.to)], options);
}

/**
 * Draw a line with corners that people can move and remove, such as an arrow around something.
 *
 * @param points Where the line starts, its corners, and where it ends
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
    points.length < 2 ? new PdfError("invalid-use", "A line needs two points or more") : points,
    options,
  );
}

/**
 * Draw a rectangle that people can move and remove, unlike that of `drawRectangle()`.
 *
 * @param box Where it is, and how large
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
 * Draw a circle or an ellipse that people can move and remove.
 *
 * @param ellipse Its middle, and its `radius`, or its `radiusX` and `radiusY`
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
 * Draw an area with any number of corners that people can move and remove.
 *
 * @param points Its corners, three or more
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
    points.length < 3 ? new PdfError("invalid-use", "An area needs three corners or more") : points,
    options,
    CORNERS,
    () => ({ Vertices: numbersOf(page, points) }),
  );
}

/**
 * Draw what somebody wrote or drew by hand, which people can move and remove.
 *
 * @param lines The points of each line. One with a single point is a dot, and one without is left out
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
      ? new PdfError("invalid-use", "There is no line with a point in it")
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
  { fill, ...options }: LineAnnotationOptions,
): PdfAnnotation<T> {
  const { stroke = LINE_COLOR } = options;
  const start = wordOf(LINE_ENDS, options.start, "start of a line", page.context);
  const end = wordOf(LINE_ENDS, options.end, "end of a line", page.context);
  const hasEnds = start !== undefined || end !== undefined;

  return addShape(
    page,
    type,
    points,
    { ...options, stroke, fill: hasEnds ? (fill ?? stroke) : undefined },
    hasEnds ? ENDS : type === "Line" ? EDGE : CORNERS,
    () => ({
      [type === "Line" ? "L" : "Vertices"]:
        points instanceof PdfError ? undefined : numbersOf(page, points),
      LE: hasEnds ? [start, end].map(name => PdfName.of(name ?? "None")) : undefined,
    }),
  );
}

/**
 * Add a shape that viewers know how to draw.
 *
 * @param space How much space its line needs around the points, as a multiple of its width
 */
function addShape<T extends "Line" | "PolyLine" | "Square" | "Circle" | "Polygon" | "Ink">(
  page: PdfPage,
  type: T,
  points: readonly Point[] | PdfError,
  given: ShapeAnnotationOptions,
  space: number,
  entries: () => DictEntries = () => ({}),
): PdfAnnotation<T> {
  const { context, matrix } = page;
  const options = strokeOf(given, context);
  const { fill, stroke = fill ? undefined : LINE_COLOR, strokeWidth = 1, dash } = options;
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
      IC: fill && [...componentsOf(fill, context)],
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
