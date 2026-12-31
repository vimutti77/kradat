import { PdfError, reportValue } from "../syntax/errors";
import { optionsOf, textFrom } from "../syntax/options";
import { type PdfRef, PdfStream } from "../syntax/values";
import type {
  Canvas,
  DrawingTarget,
  DrawLineOptions,
  DrawPathOptions,
  DrawRectangleOptions,
  Ellipse,
  Line,
  ShapeOptions,
  StrokeOptions,
} from "./canvas";
import type { Color } from "./color";
import { ContentWriter, PlaceError } from "./content";
import { type Gradient, isGradient, PlacedGradient } from "./gradient";
import { type Box, boxAround, Matrix, type Point, toBox, toLength, toPoint } from "./matrix";
import { decoration, LEFT_OUT, newTarget, paint, runDraw } from "./paint";
import { PathWriter } from "./path";
import { isPattern, type Pattern, patternDict } from "./pattern";
import { fadeAs, setColor, setStroke } from "./stroke";
import { cornerRadiusOf, fillRuleOf, strokeOf } from "./values";

export const NO_RADIUS = "An ellipse needs a radius, or both radiusX and radiusY";

/**
 * Draw a rectangle, which can have rounded corners.
 *
 * @param box The position and the size of the rectangle
 * @example
 * k.drawRectangle(page, { x: 40, y: 40, width: 200, height: 80 }, { fill: "#eee" });
 */
export function drawRectangle(canvas: Canvas, box: Box, options: DrawRectangleOptions = {}): void {
  const { radius: wanted, ...look } = optionsOf(options, canvas.context);
  const { x, y, width, height } = toBox(box);
  const radius = cornerRadiusOf(wanted, canvas.context);

  paint(canvas, "shape", { x, y, ...look }, target =>
    drawShape(canvas, target, look, path => path.rectangle(x, y, width, height, radius)),
  );
}

/** The box around an ellipse. Undefined without a radius: TypeScript does not say that to everybody. */
export function boxOfEllipse(ellipse: Ellipse): Box | undefined {
  const { x, y } = toPoint(ellipse);
  const { radius, radiusX = radius, radiusY = radius }: EllipseRadius = ellipse;
  const [across, down] = [toLength(radiusX), toLength(radiusY)];

  return across === undefined || down === undefined
    ? undefined
    : { x: x - across, y: y - down, width: 2 * across, height: 2 * down };
}

interface EllipseRadius {
  radius?: number;
  radiusX?: number;
  radiusY?: number;
}

/**
 * Draw a circle or an ellipse.
 *
 * @param ellipse The center, and the `radius`, or `radiusX` and `radiusY`
 * @example
 * k.drawEllipse(page, { x: 100, y: 100, radius: 40 }, { fill: "#eee" });
 */
export function drawEllipse(canvas: Canvas, ellipse: Ellipse, options: ShapeOptions = {}): void {
  options = optionsOf(options, canvas.context);

  const box = boxOfEllipse(ellipse);

  if (!box) {
    reportValue(canvas.context, NO_RADIUS, LEFT_OUT);

    return;
  }

  const { x, y } = toPoint(ellipse);

  paint(canvas, "shape", { x, y, ...options }, target =>
    drawShape(canvas, target, options, path => path.ellipse(x, y, box.width / 2, box.height / 2)),
  );
}

/**
 * Draw a line from one point to another.
 *
 * @example
 * k.drawLine(page, { from: { x: 40, y: 90 }, to: { x: 240, y: 90 } }, { stroke: "#999" });
 */
export function drawLine(canvas: Canvas, line: Line, options: DrawLineOptions = {}): void {
  options = optionsOf(options, canvas.context);

  const { context } = canvas;
  const [from, to] = [toPoint(line.from), toPoint(line.to)];

  paint(canvas, "shape", options, target => {
    const known = strokeOf(options, context);
    const { stroke = "#000", strokeWidth } = known;
    const box = grow(boxAround([from, to]), strokeWidth);
    const color = isGradient(stroke) ? context.gradients.place(stroke, box) : stroke;

    setStroke(
      canvas,
      target,
      known,
      color instanceof PlacedGradient ? fadeAs(canvas, target, color) : (color ?? "#000"),
    );
    new PathWriter(target.out, dotOf(known)).move(from.x, from.y).line(to.x, to.y).end();
    target.out.op("S");

    return box;
  });
}

/**
 * Draw an SVG path, such as `M 0 0 L 10 0 L 5 8 Z`.
 *
 * @param path The value of the attribute `d` of a `<path>`
 */
export function drawPath(canvas: Canvas, path: string, options: DrawPathOptions = {}): void {
  options = optionsOf(options, canvas.context);

  const { x = 0, y = 0, scale = 1 } = options;
  const outline = outlineOf(canvas, textFrom(path, "path of a shape", canvas.context));

  paint(canvas, "shape", { ...options, x, y }, target => {
    const matrix = Matrix.scale(scale).andThen(Matrix.translate(x, y));

    if (x !== 0 || y !== 0 || scale !== 1) {
      target.out.transform(matrix);
    }

    const inside = { ...target, matrix: matrix.andThen(target.matrix) };
    const box = drawShape(canvas, inside, options, outline);

    return box && matrix.applyToBox(box);
  });
}

/** How long a line without a length has to be for viewers that would leave out its ends. */
const dotOf = ({ cap, strokeWidth = 1 }: StrokeOptions): number =>
  cap === "round" || cap === "square" ? Math.max(strokeWidth / 1000, 1e-4) : 0;

/** What writes the path of an SVG, or as much of it as can be read. */
function outlineOf({ context }: Canvas, path: string): (writer: PathWriter) => void {
  // With a gradient, it is written more than once
  let isKnown = false;

  return writer => {
    try {
      writer.svg(path);
    } catch (error) {
      if (!(error instanceof PdfError) || error instanceof PlaceError) {
        throw error;
      }

      if (!isKnown) {
        isKnown = true;
        context.report(
          error,
          [error.message],
          ". Kradat draws the path up to there, as browsers do",
        );
      }
    }
  };
}

/** Draw the area and the line of an outline (8.5.3). Gives the box that it is in, if there is anything. */
function drawShape(
  canvas: Canvas,
  target: DrawingTarget,
  given: ShapeOptions & { fillRule?: "nonzero" | "evenodd" },
  outline: (path: PathWriter) => void,
): Box | undefined {
  const { out, resources } = target;
  const { context } = canvas;
  const { gradients } = context;
  const options = strokeOf(given, context);
  const { strokeWidth } = options;
  const evenOdd = fillRuleOf(options.fillRule, "fillRule", context) === "evenodd" ? "*" : "";
  // Colors come before the outline, and a gradient has to know where that is
  const placeIn = (color: Color | Gradient | undefined, line = 0) =>
    color && isGradient(color) ? gradients.place(color, grow(boxOf(outline), line)) : color;
  const area = options.fill ?? (options.stroke ? undefined : "#000");
  const stroke = placeIn(options.stroke, strokeWidth ?? 1);
  let fill =
    area && isPattern(area)
      ? addPattern(canvas, area, target.matrix, boxOf(outline))
      : placeIn(area);

  if (fill instanceof PlacedGradient) {
    // A gradient has no edge of its own, so it needs a frame (8.7.4.2)
    const frame = new PathWriter(out.op("q"));

    outline(frame);

    // Without a frame, it would go over all of the page
    if (frame.isEmpty) {
      return undefined;
    }

    out.op(`W${evenOdd}`).op("n");
    out.transform(fill.matrix);

    fadeAs(canvas, target, fill, Matrix.identity);
    out.op("sh", `/${resources.nameOf("Shading", fill.ref)}`).op("Q");

    if (!stroke) {
      return frame.box;
    }

    fill = undefined;
  }

  if (!fill && !stroke) {
    return boxOf(outline);
  }

  const path = new PathWriter(out, stroke ? dotOf(options) : 0);

  if (fill) {
    setColor(canvas, target, fill, "fill");
  }

  if (stroke instanceof PlacedGradient) {
    // The line fades alone. And in one step, Chrome draws a line with a gradient below the area
    if (fill) {
      outline(path);
      out.op(path.isEmpty ? "n" : `f${evenOdd}`);
      fill = undefined;
    }

    setStroke(canvas, target, options, fadeAs(canvas, target, stroke));
  } else if (stroke) {
    setStroke(canvas, target, options, stroke);
  }

  outline(path);
  path.end();

  if (path.isEmpty) {
    return undefined;
  }

  out.op(fill && stroke ? `B${evenOdd}` : fill ? `f${evenOdd}` : "S");

  return stroke ? grow(path.box, strokeWidth) : path.box;
}

/**
 * Draw what a pattern repeats. Undefined if its size makes that impossible.
 *
 * @param toContent From the units of the shape to those that the content around it starts with. The
 *   pattern is in those (8.7.3.1)
 */
function addPattern(
  canvas: Canvas,
  pattern: Pattern,
  toContent: Matrix,
  shape: Box,
): PdfRef | undefined {
  const { context } = canvas;
  const { pattern: draw, width, height, x = 0, y = 0 } = optionsOf(pattern, context);

  if (typeof draw !== "function") {
    reportValue(
      context,
      "A pattern needs a function that draws it",
      ". Kradat leaves the pattern out",
    );

    return undefined;
  }

  if (!(width > 0 && height > 0 && width < Infinity && height < Infinity)) {
    const message = `A pattern cannot be ${width} × ${height}`;

    context.report(
      new PdfError("invalid-use", message),
      [message],
      ". Kradat leaves the pattern out",
    );

    return undefined;
  }

  if (canvas.group?.extent) {
    // Only the shape counts for that, and nothing would use the pattern
    return undefined;
  }

  const matrix = Matrix.translate(shape.x + x, shape.y + y).andThen(toContent);
  const target = newTarget();
  const dict = patternDict(pattern, matrix, target.resources.dict);
  const above = canvas.group;

  // One of them stands for all the others, also if it is outside of the page itself
  canvas.group = decoration(target, Matrix.identity, { x: 0, y: 0, width, height });

  try {
    runDraw(canvas, draw);
  } finally {
    canvas.group = above;
  }

  return context.objects.add(new PdfStream(dict, target.out.bytes));
}

function boxOf(outline: (path: PathWriter) => void): Box {
  const path = new PathWriter(new ContentWriter());

  outline(path);

  return path.box;
}

/** The box with the half of a line around it that is outside. */
const grow = ({ x, y, width, height }: Box, line = 1): Box => ({
  x: x - line / 2,
  y: y - line / 2,
  width: width + line,
  height: height + line,
});
