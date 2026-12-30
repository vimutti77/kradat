/** Points, boxes and the transformations between coordinate systems. */

/** A position, such as a position on a page */
export interface Point {
  /** The distance from the left edge, in points of 1/72 inch */
  x: number;
  /** The distance from the top edge, in points */
  y: number;
}

/** A rectangle, with one corner and its size */
export interface Box extends Point {
  /** The width in points */
  width: number;
  /** The height in points */
  height: number;
}

/** A transformation: `x' = a·x + c·y + e`, `y' = b·x + d·y + f` (ISO 32000-1, 8.3.3). */
export class Matrix {
  /** The transformation that changes nothing */
  static readonly identity = new Matrix(1, 0, 0, 1, 0, 0);

  constructor(
    /** How much of `x` goes into the new `x` */
    readonly a: number,
    /** How much of `x` goes into the new `y` */
    readonly b: number,
    /** How much of `y` goes into the new `x` */
    readonly c: number,
    /** How much of `y` goes into the new `y` */
    readonly d: number,
    /** The distance to move to the right */
    readonly e: number,
    /** The distance to move along the y axis */
    readonly f: number,
  ) {}

  /**
   * Create a matrix from an array, as PDF files store it. Undefined if the array does not contain
   * six numbers.
   *
   * @param values The numbers from `a` to `f`
   */
  static from(values: readonly number[] | undefined): Matrix | undefined {
    if (values?.length !== 6) {
      return undefined;
    }

    const [a, b, c, d, e, f] = values;

    return new Matrix(a, b, c, d, e, f);
  }

  /**
   * Move by a distance.
   *
   * @param x The distance to the right
   * @param y The distance along the y axis, which is down on a page
   */
  static translate(x: number, y: number): Matrix {
    return new Matrix(1, 0, 0, 1, x, y);
  }

  /**
   * Scale from the point 0, 0.
   *
   * @param x The horizontal scale, such as 2 for twice as wide, or 0.5 for half
   * @param y The vertical scale. Defaults to `x`
   */
  static scale(x: number, y = x): Matrix {
    return new Matrix(x, 0, 0, y, 0, 0);
  }

  /**
   * Rotate around the point 0, 0.
   *
   * @param degrees The angle from the x axis towards the y axis, which is clockwise on a page
   */
  static rotate(degrees: number): Matrix {
    // Exact for right angles, which are by far the most common
    const [cos, sin] =
      degrees % 90 === 0
        ? [
            [1, 0],
            [0, 1],
            [-1, 0],
            [0, -1],
          ][(((degrees / 90) % 4) + 4) % 4]
        : [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];

    return new Matrix(cos, sin, -sin, cos, 0, 0);
  }

  /**
   * Combine two transformations: first this one, and then the other.
   *
   * @param next The transformation to apply after this one
   */
  andThen(next: Matrix): Matrix {
    return new Matrix(
      this.a * next.a + this.b * next.c,
      this.a * next.b + this.b * next.d,
      this.c * next.a + this.d * next.c,
      this.c * next.b + this.d * next.d,
      this.e * next.a + this.f * next.c + next.e,
      this.e * next.b + this.f * next.d + next.f,
    );
  }

  /** The inverse transformation, or undefined if this one flattens everything to a line */
  get inverse(): Matrix | undefined {
    const { a, b, c, d, e, f } = this;
    const determinant = a * d - b * c;

    return determinant === 0 || !Number.isFinite(determinant)
      ? undefined
      : new Matrix(
          d / determinant,
          -b / determinant,
          -c / determinant,
          a / determinant,
          (c * f - d * e) / determinant,
          (b * e - a * f) / determinant,
        );
  }

  /** Transform a point */
  apply({ x, y }: Point): Point {
    return { x: this.a * x + this.c * y + this.e, y: this.b * x + this.d * y + this.f };
  }

  /** Transform a box. Returns the smallest upright box around the result. */
  applyToBox({ x, y, width, height }: Box): Box {
    return boxAround(
      [
        { x, y },
        { x: x + width, y },
        { x, y: y + height },
        { x: x + width, y: y + height },
      ].map(point => this.apply(point)),
    );
  }

  /** The six numbers from `a` to `f`, as PDF files store them */
  toArray(): number[] {
    return [this.a, this.b, this.c, this.d, this.e, this.f];
  }
}

/**
 * Numbers as callers give them. They come from data as well, and JavaScript counts with `null` and an empty text
 * as if they were 0. As NaN, they are told like every other place that is none.
 */
export const toNumber = (given: unknown): number => (typeof given === "number" ? given : NaN);

/** A position that a caller gave, see `toNumber()` */
export const toPoint = (given: Point): Point => ({
  x: toNumber(given?.x),
  y: toNumber(given?.y),
});

/** A box that a caller gave */
export const toBox = (given: Box): Box => ({
  ...toPoint(given),
  width: toNumber(given?.width),
  height: toNumber(given?.height),
});

/** Points that a caller gave. None if it is no list */
export const toPoints = (given: readonly Point[]): readonly Point[] =>
  Array.isArray(given) ? given.map(toPoint) : [];

/** A length that a caller can leave out */
export const toLength = (given: number | undefined): number | undefined =>
  given === undefined ? undefined : toNumber(given);

/** The smallest box with all points in it. */
export function boxAround(points: readonly Point[]): Box {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];

  for (const { x, y } of points) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }

  return points.length === 0
    ? { x: 0, y: 0, width: 0, height: 0 }
    : { x: left, y: top, width: right - left, height: bottom - top };
}

/** The part that two boxes share, or undefined if there is none. */
export function intersect(a: Box, b: Box): Box | undefined {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;

  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/** A rectangle from its array, which can name any two opposite corners (7.9.5). */
export function boxFromArray(values: readonly number[] | undefined): Box | undefined {
  if (!values || values.length < 4) {
    return undefined;
  }

  const [x1, y1, x2, y2] = values;

  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

export const boxToArray = ({ x, y, width, height }: Box): number[] => [x, y, x + width, y + height];
