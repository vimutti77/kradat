/** Outlines of shapes, which are made of lines and curves only. */

import { type Box, Matrix, type Point } from "../graphics/matrix";
import { type PathOutput, readPath } from "../graphics/path";
import { areUsable, type LengthContext, lengthOf, numbersOf } from "./values";
import type { XmlElement } from "./xml";

/** Where a part of an outline goes to. A curve has two handles before that, and a closed line has nothing */
interface Step {
  command: "M" | "L" | "C" | "Z";
  points: readonly Point[];
}

export class Outline implements PathOutput {
  readonly steps: Step[] = [];

  /** Whether it can be written, wherever it was moved to */
  get isUsable(): boolean {
    return this.steps.every(({ points }) => points.every(({ x, y }) => areUsable(x, y)));
  }

  get isEmpty(): boolean {
    return this.steps.length === 0;
  }

  /** Whether there is something to fill. Viewers draw a thin line where a straight line is filled (8.5.3.3). */
  get hasArea(): boolean {
    let start: Point = { x: 0, y: 0 };
    let way: Point | undefined;

    for (const { command, points } of this.steps) {
      if (command === "M") {
        [start] = points;
        way = undefined;
        continue;
      }

      for (const point of points) {
        const next = minus(point, start);

        // Two ways from the start with different directions have an area between them
        if (
          way &&
          Math.abs(way.x * next.y - way.y * next.x) > 1e-9 * lengthOfWay(way) * lengthOfWay(next)
        ) {
          return true;
        }

        way ??= next.x !== 0 || next.y !== 0 ? next : undefined;
      }
    }

    return false;
  }

  private add(command: Step["command"], ...numbers: number[]): this {
    if (!areUsable(...numbers)) {
      throw new RangeError("Too large for a picture");
    }

    const points: Point[] = [];

    for (let i = 0; i < numbers.length; i += 2) {
      points.push({ x: numbers[i], y: numbers[i + 1] });
    }

    this.steps.push({ command, points });

    return this;
  }

  move(x: number, y: number): this {
    return this.add("M", x, y);
  }

  line(x: number, y: number): this {
    return this.add("L", x, y);
  }

  curve(x1: number, y1: number, x2: number, y2: number, x: number, y: number): this {
    return this.add("C", x1, y1, x2, y2, x, y);
  }

  close(): this {
    return this.add("Z");
  }

  transform(matrix: Matrix): Outline {
    const outline = new Outline();

    for (const { command, points } of this.steps) {
      outline.steps.push({ command, points: points.map(point => matrix.apply(point)) });
    }

    return outline;
  }

  /** As `drawPath()` takes it. */
  toString(): string {
    return this.steps
      .map(
        ({ command, points }) =>
          command + points.map(({ x, y }) => `${shorten(x)} ${shorten(y)}`).join(" "),
      )
      .join("");
  }

  /** Straight lines along it. Curves are divided into 32 of them, which is exact to a thousandth. */
  private *lines(): Generator<{ from: Point; to: Point; length: number }> {
    const line = (from: Point, to: Point) => ({
      ...{ from, to },
      length: Math.hypot(to.x - from.x, to.y - from.y),
    });
    let from: Point = { x: 0, y: 0 };
    let start = from;

    for (const { command, points } of this.steps) {
      const to = points.at(-1) ?? start;

      if (command === "M") {
        start = to;
      } else if (command === "C") {
        let last = from;

        for (let i = 1; i <= 32; i++) {
          const next = {
            x: curveAt("x", i / 32, from, points),
            y: curveAt("y", i / 32, from, points),
          };

          yield line(last, next);
          last = next;
        }
      } else {
        yield line(from, to);
      }

      from = to;
    }
  }

  get length(): number {
    return [...this.lines()].reduce((sum, { length }) => sum + length, 0);
  }

  /** Finds the places on the line that are so far from its start, and where it goes there in degrees. */
  walk(): (distance: number) => (Point & { angle: number }) | undefined {
    const lines = [...this.lines()].filter(({ length }) => length > 0);
    const starts: number[] = [];
    let sum = 0;

    for (const { length } of lines) {
      starts.push(sum);
      sum += length;
    }

    return distance => {
      const i = starts.findLastIndex(start => start <= distance);

      if (i < 0 || distance > sum) {
        return undefined;
      }

      const { from, to, length } = lines[i];
      const share = (distance - starts[i]) / length;

      return {
        x: from.x + (to.x - from.x) * share,
        y: from.y + (to.y - from.y) * share,
        angle: (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI,
      };
    };
  }

  /** The smallest box around it, without the width of its line. Undefined if there is nothing. */
  get box(): Box | undefined {
    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
    let from: Point = { x: 0, y: 0 };
    let start = from;
    const add = ({ x, y }: Point): void => {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    };

    for (const [i, { command, points }] of this.steps.entries()) {
      const to = points.at(-1) ?? start;

      // A move that nothing comes after is not a part of it
      if (command !== "M") {
        add(from);
        add(to);
      }

      if (command === "C") {
        for (const at of [...turnsOf("x", from, points), ...turnsOf("y", from, points)]) {
          add({ x: curveAt("x", at, from, points), y: curveAt("y", at, from, points) });
        }
      }

      start = command === "M" ? to : start;
      from = to;

      if (i === 0 && this.steps.length === 1) {
        add(to);
      }
    }

    return left > right
      ? undefined
      : { x: left, y: top, width: right - left, height: bottom - top };
  }
}

/** Hundred times finer than a printer. More digits only make files larger */
const shorten = (value: number): number => Math.round(value * 1e5) / 1e5 || 0;

/** A place on a curve, on one axis */
function curveAt(axis: "x" | "y", at: number, from: Point, points: readonly Point[]): number {
  const [first, second, to] = points;

  return (
    (1 - at) ** 3 * from[axis] +
    3 * (1 - at) ** 2 * at * first[axis] +
    3 * (1 - at) * at ** 2 * second[axis] +
    at ** 3 * to[axis]
  );
}

/** Where a curve turns back on one axis: there, its derivative is 0 */
function turnsOf(axis: "x" | "y", from: Point, points: readonly Point[]): number[] {
  const [a, b, c, d] = [from, ...points].map(point => point[axis]);
  const [square, linear, rest] = [d - a + 3 * (b - c), 2 * (a - 2 * b + c), b - a];
  const root = Math.sqrt(linear ** 2 - 4 * square * rest);
  const turns =
    Math.abs(square) < 1e-9
      ? [-rest / linear]
      : [(-linear + root) / (2 * square), (-linear - root) / (2 * square)];

  // Not a number if it does not turn back
  return turns.filter(at => at > 0 && at < 1);
}

/** How far the handles of a curve are from its ends to look like a quarter of a circle */
const CIRCLE = 0.5522847498;

/** The outline that a path says, up to the first mistake in it. Undefined if there is none. */
export function outlineOfPath(path: string): Outline | undefined {
  const outline = new Outline();

  try {
    readPath(path, outline);
  } catch {
    // What comes before that is drawn, as the standard asks for
  }

  return outline.isEmpty ? undefined : outline;
}

/** The outline of an element. Undefined if it is not a shape, or has no size. */
export function outlineOf(element: XmlElement, context: LengthContext): Outline | undefined {
  const { name, attributes } = element;
  const length = (key: string, side?: "width" | "height"): number | undefined =>
    lengthOf(attributes.get(key), context, side);
  const outline = new Outline();

  try {
    switch (name) {
      case "path":
        return outlineOfPath(attributes.get("d") ?? "");
      case "rect":
        addRectangle(outline, {
          x: length("x", "width") ?? 0,
          y: length("y", "height") ?? 0,
          width: length("width", "width") ?? 0,
          height: length("height", "height") ?? 0,
          radiusX: length("rx", "width"),
          radiusY: length("ry", "height"),
        });
        break;
      case "circle":
      case "ellipse": {
        const [radiusX, radiusY] = [
          name === "circle" ? length("r") : length("rx", "width"),
          name === "circle" ? length("r") : length("ry", "height"),
        ].map(radius => (radius !== undefined && radius >= 0 ? radius : undefined));

        addEllipse(
          outline,
          { x: length("cx", "width") ?? 0, y: length("cy", "height") ?? 0 },
          // One of them is enough
          radiusX ?? radiusY ?? 0,
          radiusY ?? radiusX ?? 0,
        );
        break;
      }
      case "line":
        outline
          .move(length("x1", "width") ?? 0, length("y1", "height") ?? 0)
          .line(length("x2", "width") ?? 0, length("y2", "height") ?? 0);
        break;
      case "polyline":
      case "polygon": {
        const numbers = numbersOf(attributes.get("points"));

        for (let i = 0; i + 1 < numbers.length; i += 2) {
          outline[i === 0 ? "move" : "line"](numbers[i], numbers[i + 1]);
        }

        if (name === "polygon" && !outline.isEmpty) {
          outline.close();
        }

        break;
      }
      default:
        return undefined;
    }
  } catch {
    // The same goes for other shapes
  }

  return outline.isEmpty ? undefined : outline;
}

function addRectangle(
  outline: Outline,
  {
    x,
    y,
    width,
    height,
    ...radii
  }: Box & { radiusX: number | undefined; radiusY: number | undefined },
): void {
  if (!(width > 0 && height > 0)) {
    return;
  }

  // One that is missing or wrong is as large as the other one
  const [givenX, givenY] = [radii.radiusX, radii.radiusY].map(radius =>
    radius !== undefined && radius >= 0 ? radius : undefined,
  );
  const rx = Math.min(givenX ?? givenY ?? 0, width / 2);
  const ry = Math.min(givenY ?? givenX ?? 0, height / 2);
  const [right, bottom] = [x + width, y + height];

  if (rx === 0 || ry === 0) {
    outline.move(x, y).line(right, y).line(right, bottom).line(x, bottom).close();

    return;
  }

  const [kx, ky] = [rx * (1 - CIRCLE), ry * (1 - CIRCLE)];

  outline
    .move(x + rx, y)
    .line(right - rx, y)
    .curve(right - kx, y, right, y + ky, right, y + ry)
    .line(right, bottom - ry)
    .curve(right, bottom - ky, right - kx, bottom, right - rx, bottom)
    .line(x + rx, bottom)
    .curve(x + kx, bottom, x, bottom - ky, x, bottom - ry)
    .line(x, y + ry)
    .curve(x, y + ky, x + kx, y, x + rx, y)
    .close();
}

function addEllipse(outline: Outline, { x, y }: Point, rx: number, ry: number): void {
  if (!(rx > 0 && ry > 0)) {
    return;
  }

  const [kx, ky] = [rx * CIRCLE, ry * CIRCLE];

  outline
    .move(x + rx, y)
    .curve(x + rx, y + ky, x + kx, y + ry, x, y + ry)
    .curve(x - kx, y + ry, x - rx, y + ky, x - rx, y)
    .curve(x - rx, y - ky, x - kx, y - ry, x, y - ry)
    .curve(x + kx, y - ry, x + rx, y - ky, x + rx, y)
    .close();
}

/** The angles that a line has at each of its corners, in degrees, for arrows and other marks (11.6). */
export function cornersOf(outline: Outline): Array<Point & { angle: number }> {
  const corners: Array<{
    at: Point;
    into?: Point;
    out?: Point;
    isEnd?: boolean;
    /** The first corner of what ends here and is closed */
    closes?: number;
  }> = [];
  let start = 0;
  let from: Point = { x: 0, y: 0 };

  for (const { command, points } of outline.steps) {
    if (command === "M") {
      if (corners.length > 0) {
        corners[corners.length - 1].isEnd = true;
      }

      start = corners.length;
      from = points[0];
      corners.push({ at: from });
      continue;
    }

    const to = points.at(-1) ?? corners[start].at;
    // Handles can be where the curve starts or ends, and then the next one says where it goes to
    const stops = [from, ...points.slice(0, -1), to];
    const next = stops.find(point => !isSame(point, from));
    const last = stops.findLast(point => !isSame(point, to));

    corners[corners.length - 1].out ??= next && minus(next, from);
    corners.push({ at: to, into: last && minus(to, last) });

    if (command === "Z") {
      corners[corners.length - 1].out = corners[start].out;
      corners[corners.length - 1].closes = start;
      start = corners.length - 1;
    }

    from = to;
  }

  // Parts without a length go on in the direction of those before them, or else after them
  for (const [i, corner] of corners.entries()) {
    const before = corners[i - 1]?.isEnd ? undefined : corners[i - 1];

    corner.into ??= before?.out ?? before?.into;

    if (!corner.isEnd) {
      corner.out ??= corner.into;
    }

    if (corner.closes !== undefined) {
      corners[corner.closes].into ??= corner.into;
    }
  }

  for (let i = corners.length - 2; i >= 0; i--) {
    corners[i].out ??= corners[i].isEnd ? undefined : corners[i + 1].out;
  }

  return corners.map(({ at, into, out }) => {
    const [a, b] = [into ?? out, out ?? into].map(way => {
      const length = Math.hypot(way?.x ?? 0, way?.y ?? 0) || 1;

      return { x: (way?.x ?? 0) / length, y: (way?.y ?? 0) / length };
    });
    const sum = { x: a.x + b.x, y: a.y + b.y };
    // The middle between both. For a line that goes straight back, that is to its side
    const way = Math.hypot(sum.x, sum.y) < 1e-9 ? { x: 0 - a.y, y: a.x } : sum;

    return { ...at, angle: (Math.atan2(way.y, way.x) * 180) / Math.PI };
  });
}

const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const lengthOfWay = ({ x, y }: Point): number => Math.hypot(x, y);
const isSame = (a: Point, b: Point): boolean => a.x === b.x && a.y === b.y;
