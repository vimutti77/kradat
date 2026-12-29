/** The smallest box that has everything in it that is added. Viewers can cut off what is outside. */
export class BoundingBox {
  /** Left, bottom, right and top */
  private readonly sides = [Infinity, Infinity, -Infinity, -Infinity];

  add(x: number, y: number): void {
    const { sides } = this;

    sides[0] = Math.min(sides[0], x);
    sides[1] = Math.min(sides[1], y);
    sides[2] = Math.max(sides[2], x);
    sides[3] = Math.max(sides[3], y);
  }

  /** Whole numbers: left, bottom, right and top. All of them are 0 if there is nothing */
  get rounded(): number[] {
    const [left, bottom, right, top] = this.sides;

    return left <= right
      ? [Math.floor(left), Math.floor(bottom), Math.ceil(right), Math.ceil(top)]
      : [0, 0, 0, 0];
  }
}
