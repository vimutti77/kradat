/** Takes the parts of paths out that are in a region (ISO 32000-1, 8.5.2). */

import type { PdfValue } from "../syntax/values";
import { ContentWriter } from "./content";
import type { Matrix, Point } from "./matrix";
import type { Region } from "./region";

/** An operator that makes a path */
export interface PathStep {
  operator: string;
  operands: readonly PdfValue[];
}

/** What a path is for: areas can be cut off, and lines can have gaps. Some are for both */
export type PathKind = "line" | "area" | "both";

/** Curves are divided so many times to find out which parts of them are outside */
const MAX_DIVISIONS = 6;

/**
 * A path without what is in a region. Undefined if nothing of it is in there. Areas stay closed, with straight lines
 * where something is missing, and in lines there is a gap.
 */
export function cutPath(
  steps: readonly PathStep[],
  matrix: Matrix,
  region: Region,
  kind: PathKind,
): Uint8Array | undefined {
  const cutter = new PathCutter(matrix, region, kind);

  steps.forEach(step => cutter.add(step));
  cutter.finish();

  return cutter.isCut ? cutter.out.bytes : undefined;
}

class PathCutter {
  readonly out = new ContentWriter();
  isCut = false;
  /** Where the path is, and where this part of it began */
  private at: Point = { x: 0, y: 0 };
  private first: Point = { x: 0, y: 0 };
  /** Whether the operators that are left are here, too */
  private isHere = false;
  /** Whether this part of the path has something in what is left, and whether something of it is missing */
  private isStarted = false;
  private isBroken = false;

  constructor(
    private readonly matrix: Matrix,
    private readonly region: Region,
    private readonly kind: PathKind,
  ) {}

  add({ operator, operands }: PathStep): void {
    const { at } = this;
    const number = (index: number): number => {
      const value = operands[index];

      return typeof value === "number" ? value : 0;
    };
    const point = (index: number): Point => ({ x: number(index * 2), y: number(index * 2 + 1) });

    switch (operator) {
      case "m":
        this.begin(point(0));
        break;
      case "l":
        this.line(point(0));
        break;
      case "c":
        this.curve([at, point(0), point(1), point(2)], 0);
        break;
      case "v":
        this.curve([at, at, point(0), point(1)], 0);
        break;
      case "y":
        this.curve([at, point(0), point(1), point(1)], 0);
        break;
      case "h":
        this.close();
        break;
      case "re":
        this.rectangle(point(0), number(2), number(3));
        break;
      default:
    }
  }

  /** Areas are closed at the end, also without an operator for it. */
  finish(): void {
    if (this.kind === "area" && this.isBroken) {
      this.line(this.first);
    }
  }

  private begin(point: Point): void {
    this.finish();
    this.at = point;
    this.first = point;
    this.isHere = false;
    this.isStarted = false;
    this.isBroken = false;
  }

  private line(to: Point): void {
    const from = this.at;
    const [start, end] = [from, to].map(point => this.matrix.apply(point));
    const { region } = this;

    // What goes through the region tells nothing about what is in there. That it ends in there does
    if (!region.contains([start]) && !region.contains([end])) {
      this.draw(from, to, "l", [to]);

      return;
    }

    const between = (part: number): Point => ({
      x: from.x + (to.x - from.x) * part,
      y: from.y + (to.y - from.y) * part,
    });

    for (const [a, b] of region.outside(start, end)) {
      this.draw(a === 0 ? from : between(a), b === 1 ? to : between(b), "l", [
        b === 1 ? to : between(b),
      ]);
    }

    this.leave(to);
  }

  private curve(points: readonly [Point, Point, Point, Point], divisions: number): void {
    const [from, , , to] = points;
    const { region } = this;
    // A curve is always between its points
    const places = points.map(point => this.matrix.apply(point));

    if (!region.touches(places)) {
      this.draw(from, to, "c", points.slice(1));
    } else if (divisions < MAX_DIVISIONS && !region.contains(places)) {
      const [a, b, c, d] = points;
      const [ab, bc, cd] = [middle(a, b), middle(b, c), middle(c, d)];
      const [abc, bcd] = [middle(ab, bc), middle(bc, cd)];
      const half = middle(abc, bcd);

      this.curve([a, ab, abc, half], divisions + 1);
      this.curve([half, bcd, cd, d], divisions + 1);
    } else {
      this.leave(to);
    }
  }

  private close(): void {
    const { at, first } = this;

    if (this.isBroken || this.region.contains([this.matrix.apply(at)])) {
      this.line(first);
    }

    // Closing a line with a gap would draw something there
    if (this.isStarted && !(this.isBroken && this.kind === "line")) {
      this.out.op("h");
    }

    this.isBroken = false;
    this.begin(first);
  }

  private rectangle({ x, y }: Point, width: number, height: number): void {
    const { matrix, region } = this;
    const [first, ...others] = [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ];
    const corners = [first, ...others].map(corner => matrix.apply(corner));

    this.begin(first);

    if (region.contains(corners)) {
      this.isCut = true;
    } else if (corners.some(corner => region.contains([corner]))) {
      // Where it ends can tell something, such as the bar of a chart
      others.forEach(corner => this.line(corner));
      this.close();
    } else {
      this.write("re", x, y, width, height);
    }

    this.begin(first);
  }

  /** Keep a part that is outside. */
  private draw(from: Point, to: Point, operator: string, points: readonly Point[]): void {
    if (!this.isHere || from.x !== this.at.x || from.y !== this.at.y) {
      this.write(this.isStarted && this.kind !== "line" ? "l" : "m", from.x, from.y);
    }

    this.write(operator, ...points.flatMap(({ x, y }) => [x, y]));
    this.at = to;
    this.isHere = true;
    this.isStarted = true;
  }

  /** Go on without what is in the region. */
  private leave(to: Point): void {
    this.isCut = true;
    this.isBroken = true;

    if (this.at.x !== to.x || this.at.y !== to.y) {
      this.at = to;
      this.isHere = false;
    }
  }

  private write(operator: string, ...numbers: number[]): void {
    numbers.forEach(number => this.out.value(number));
    this.out.op(operator);
  }
}

const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
