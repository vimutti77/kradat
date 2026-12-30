import { describe, expect, it } from "bun:test";

import { boxAround, boxFromArray, boxToArray, intersect, Matrix } from "./matrix";

describe("Matrix", () => {
  // It had a method `then`, so promises took it for one of their own, and waited for it for ever
  it("can be what an async function gives", async () => {
    const matrix = Matrix.scale(2);

    expect(await Promise.resolve(matrix)).toBe(matrix);
  });

  it("does one transformation after the other", () => {
    const matrix = Matrix.scale(2).andThen(Matrix.translate(10, 0)).andThen(Matrix.rotate(90));

    expect(matrix.apply({ x: 1, y: 3 })).toEqual({ x: -6, y: 12 });
  });

  it("is exact for right angles", () => {
    expect(Matrix.rotate(90).toArray()).toEqual([0, 1, -1, 0, 0, 0]);
    expect(Matrix.rotate(-450).toArray()).toEqual([0, -1, 1, 0, 0, 0]);
    expect(Matrix.rotate(45).a).toBeCloseTo(Math.SQRT1_2, 10);
  });

  it("has an inverse, unless it flattens everything", () => {
    const matrix = new Matrix(2, 1, -1, 3, 5, 7);
    const back = matrix.inverse?.apply(matrix.apply({ x: 11, y: 13 }));

    expect(back?.x).toBeCloseTo(11, 10);
    expect(back?.y).toBeCloseTo(13, 10);
    expect(new Matrix(1, 2, 2, 4, 0, 0).inverse).toBeUndefined();
  });

  it("comes from an array of six numbers only", () => {
    expect(Matrix.from([1, 2, 3, 4, 5, 6])?.toArray()).toEqual([1, 2, 3, 4, 5, 6]);
    expect(Matrix.from([1, 2, 3])).toBeUndefined();
    expect(Matrix.from(undefined)).toBeUndefined();
  });

  it("gives the box around a transformed one", () => {
    expect(Matrix.rotate(90).applyToBox({ x: 1, y: 2, width: 3, height: 4 })).toEqual({
      x: -6,
      y: 1,
      width: 4,
      height: 3,
    });
  });
});

describe("boxes", () => {
  it("come from any two corners", () => {
    const box = { x: 1, y: 2, width: 3, height: 4 };

    expect(boxFromArray([4, 2, 1, 6])).toEqual(box);
    expect(boxToArray(box)).toEqual([1, 2, 4, 6]);
    expect(boxFromArray([1, 2, 3])).toBeUndefined();
  });

  it("overlap or not", () => {
    const box = { x: 0, y: 0, width: 10, height: 10 };

    expect(intersect(box, { x: 5, y: -5, width: 10, height: 10 })).toEqual({
      x: 5,
      y: 0,
      width: 5,
      height: 5,
    });
    expect(intersect(box, { x: 10, y: 0, width: 5, height: 5 })).toBeUndefined();
  });

  it("go around points", () => {
    expect(
      boxAround([
        { x: 3, y: 1 },
        { x: -1, y: 5 },
      ]),
    ).toEqual({ x: -1, y: 1, width: 4, height: 4 });
    expect(boxAround([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });
});
