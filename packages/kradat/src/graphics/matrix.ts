/** Points, boxes and the transformations between coordinate systems. */

export interface Point {
  x: number;
  y: number;
}

/** A rectangle by one corner and its size. */
export interface Box extends Point {
  width: number;
  height: number;
}

/**
 * A transformation: `x' = a·x + c·y + e`, `y' = b·x + d·y + f` (ISO 32000-1, 8.3.3).
 */
export class Matrix {
  static readonly identity = new Matrix(1, 0, 0, 1, 0, 0);

  constructor(
    readonly a: number,
    readonly b: number,
    readonly c: number,
    readonly d: number,
    readonly e: number,
    readonly f: number,
  ) {}

  /** From an array as PDF files have it. Undefined if that is not six numbers. */
  static from(values: readonly number[] | undefined): Matrix | undefined {
    if (values?.length !== 6) {
      return undefined;
    }

    const [a, b, c, d, e, f] = values;

    return new Matrix(a, b, c, d, e, f);
  }

  static translate(x: number, y: number): Matrix {
    return new Matrix(1, 0, 0, 1, x, y);
  }

  static scale(x: number, y = x): Matrix {
    return new Matrix(x, 0, 0, y, 0, 0);
  }

  /** Turn by an angle in degrees, from the x axis towards the y axis. */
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

  /** The transformation that does this one first, and then the other. */
  then(next: Matrix): Matrix {
    return new Matrix(
      this.a * next.a + this.b * next.c,
      this.a * next.b + this.b * next.d,
      this.c * next.a + this.d * next.c,
      this.c * next.b + this.d * next.d,
      this.e * next.a + this.f * next.c + next.e,
      this.e * next.b + this.f * next.d + next.f,
    );
  }

  /** The transformation back, or undefined if this one flattens everything to a line. */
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

  apply({ x, y }: Point): Point {
    return { x: this.a * x + this.c * y + this.e, y: this.b * x + this.d * y + this.f };
  }

  /** The smallest upright box around the transformed one. */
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

  toArray(): number[] {
    return [this.a, this.b, this.c, this.d, this.e, this.f];
  }
}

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
