/** Parts of a page, and what is in them. */

import type { Quad } from "../text/page-text";
import { type Box, boxAround, type Matrix, type Point } from "./matrix";

/** Things that only touch each other have nothing in common, also after rounding */
const TOLERANCE = 0.01;

/**
 * Which parts of the rows between two heights of a picture belong to something. The picture goes from 0 to 1
 * in both directions, beginning at the top left.
 */
export type Rows = (top: number, bottom: number) => ReadonlyArray<readonly [number, number]>;

export class Region {
  private readonly box: Box;
  private readonly parts: ReadonlyArray<{ quad: Quad; box: Box }>;

  constructor(quads: readonly Quad[]) {
    this.box = boxAround(quads.flat());
    this.parts = quads.map(quad => ({ quad, box: boxAround(quad) }));
  }

  /** Whether a part of a shape without dents is in here. Two points are a line. */
  touches(points: readonly Point[]): boolean {
    return this.near(points).some(({ quad }) => overlaps(quad, points));
  }

  /** The parts that have something of a shape without dents. */
  partsAt(points: readonly Point[]): Quad[] {
    return this.near(points)
      .map(({ quad }) => quad)
      .filter(quad => overlaps(quad, points));
  }

  /** Whether all of a shape is in one of the parts. */
  contains(points: readonly Point[]): boolean {
    return this.near(points).some(({ quad }) => points.every(point => isIn(quad, point)));
  }

  /** The parts that a shape can be in. Most of a page is far away from all of them, so this has to be fast. */
  private near(points: readonly Point[]): typeof this.parts {
    if (points.length === 0) {
      return [];
    }

    const box = boxAround(points);

    return isNear(this.box, box) ? this.parts.filter(part => isNear(part.box, box)) : [];
  }

  /** The parts of a line that are outside, from 0 where it begins to 1 where it ends. */
  outside(from: Point, to: Point): Array<[number, number]> {
    let left: Array<[number, number]> = [[0, 1]];

    for (const { quad } of this.near([from, to])) {
      const [enter, leave] = crossing(quad, from, to);

      if (enter < leave) {
        left = left.flatMap(([start, end]) =>
          (
            [
              [start, Math.min(end, enter)],
              [Math.max(start, leave), end],
            ] as Array<[number, number]>
          ).filter(([a, b]) => b - a > 1e-6),
        );
      }
    }

    return left;
  }

  /** What is in here of a picture that is drawn with a matrix into the square from 0 to 1. */
  rowsOf(matrix: Matrix): Rows {
    const toPicture = matrix.inverse;
    const corners = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ].map(corner => matrix.apply(corner));
    // Pictures have their first row at the top, where y is 1
    const shapes = toPicture
      ? this.near(corners).map(({ quad }) =>
          quad.map(point => toPicture.apply(point)).map(({ x, y }) => ({ x, y: 1 - y })),
        )
      : [];

    return (top, bottom) =>
      shapes.flatMap(shape => {
        const [from, to] = widthBetween(shape, top, bottom);

        return from < to ? [[from, to] as const] : [];
      });
  }
}

const isNear = (a: Box, b: Box): boolean =>
  a.x <= b.x + b.width + TOLERANCE &&
  b.x <= a.x + a.width + TOLERANCE &&
  a.y <= b.y + b.height + TOLERANCE &&
  b.y <= a.y + a.height + TOLERANCE;

/** The sides of a shape: a point on each, and the direction away from it */
const sidesOf = (points: readonly Point[]): Array<{ at: Point; x: number; y: number }> =>
  points.flatMap((at, i) => {
    const next = points[(i + 1) % points.length];
    const [x, y] = [next.x - at.x, next.y - at.y];
    const length = Math.hypot(x, y);

    return length > 1e-9 ? [{ at, x: y / length, y: -x / length }] : [];
  });

/** Two shapes without dents have nothing in common if there is a line between them, along one of their sides. */
const overlaps = (first: readonly Point[], second: readonly Point[]): boolean =>
  [...sidesOf(first), ...sidesOf(second)].every(({ x, y }) => {
    const [a, b] = [first, second].map(points => points.map(point => point.x * x + point.y * y));

    return (
      Math.min(...a) < Math.max(...b) - TOLERANCE && Math.min(...b) < Math.max(...a) - TOLERANCE
    );
  });

/** How far a point is outside of each side. The corners can go around in both directions. */
function distances(quad: Quad, { x, y }: Point): number[] {
  const sides = sidesOf(quad);
  const middle = {
    x: quad.reduce((sum, point) => sum + point.x, 0) / 4,
    y: quad.reduce((sum, point) => sum + point.y, 0) / 4,
  };
  const from = (side: { at: Point; x: number; y: number }, point: Point) =>
    (point.x - side.at.x) * side.x + (point.y - side.at.y) * side.y;

  return sides.map(side => (from(side, middle) > 0 ? -1 : 1) * from(side, { x, y }));
}

const isIn = (quad: Quad, point: Point): boolean =>
  distances(quad, point).every(distance => distance <= TOLERANCE);

/** Where a line enters a part, and where it leaves it. */
function crossing(quad: Quad, from: Point, to: Point): [number, number] {
  const [starts, ends] = [distances(quad, from), distances(quad, to)];
  let [enter, leave] = [0, 1];

  for (const [i, start] of starts.entries()) {
    const end = ends[i];

    if (start > 0 && end > 0) {
      return [1, 0];
    }

    if (start > 0) {
      enter = Math.max(enter, start / (start - end));
    } else if (end > 0) {
      leave = Math.min(leave, start / (start - end));
    }
  }

  return [enter, leave];
}

/** How far to the left and to the right a shape goes between two heights. */
function widthBetween(shape: readonly Point[], top: number, bottom: number): [number, number] {
  let [from, to] = [Infinity, -Infinity];

  for (const [i, a] of shape.entries()) {
    const b = shape[(i + 1) % shape.length];
    const [low, high] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];

    if (high <= top || low >= bottom) {
      continue;
    }

    // Lines along the rows have no part to look for
    for (const y of [Math.max(low, top), Math.min(high, bottom)]) {
      const xs = high === low ? [a.x, b.x] : [a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x)];

      from = Math.min(from, ...xs);
      to = Math.max(to, ...xs);
    }
  }

  return [from, to];
}
