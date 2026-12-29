import { describe, expect, it } from "bun:test";

import {
  angleOf,
  areUsable,
  colorOf,
  lengthOf,
  numbersOf,
  originOf,
  shareOf,
  transformAround,
  transformOf,
} from "./values";

const CONTEXT = { width: 300, height: 400, fontSize: 20, rootFontSize: 10 };

/** Where a transformation moves a point to */
function moved(text: string, x: number, y: number): number[] | undefined {
  const point = transformOf(text, CONTEXT)?.apply({ x, y });

  return point && [point.x, point.y].map(value => Math.round(value * 1000) / 1000 || 0);
}

describe("Numbers", () => {
  it("need only something between them that tells them apart", () => {
    expect(numbersOf("1 2,3 , -4-5.5.5e1+6\n7.")).toEqual([1, 2, 3, -4, -5.5, 5, 6, 7]);
    expect(numbersOf("1 2 x 3")).toEqual([1, 2]);
    expect(numbersOf(undefined)).toEqual([]);
  });

  it("cannot be so large that a PDF cannot have them", () => {
    expect(numbersOf("1e300 -1e300")).toEqual([1e9, -1e9]);
    expect(lengthOf("1e300in", CONTEXT)).toBe(1e9);
    expect(areUsable(1, -1e13)).toBe(true);
    expect(areUsable(1, 1e15)).toBe(false);
    expect(areUsable(NaN)).toBe(false);
  });

  it("are read quickly, also if they are long", () => {
    // It took a minute and a half to see that these are none
    const start = performance.now();

    expect(lengthOf(`${"1".repeat(100_000)}!`, CONTEXT)).toBeUndefined();
    expect(numbersOf("1".repeat(100_000))).toEqual([1e9]);
    expect(transformOf("a".repeat(100_000), CONTEXT)).toBeUndefined();
    expect(transformOf(`rotate(${"1".repeat(100_000)}`, CONTEXT)).toBeUndefined();
    expect(angleOf(`1${"a".repeat(300_000)}!`)).toBe(1);
    expect(colorOf(`red${" ".repeat(300_000)}x`)).toBeUndefined();
    expect(colorOf(`red${" icc-color(".repeat(30_000)}\n`)).toEqual({
      color: "#ff0000",
      opacity: 1,
    });
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("Lengths", () => {
  it("have units", () => {
    expect(
      ["5", "5px", "1in", "72pt", "6pc", "2.54cm", "25.4mm", "101.6Q", "2em", "2rem", "2ex"].map(
        text => Math.round(lengthOf(text, CONTEXT)! * 1000) / 1000,
      ),
    ).toEqual([5, 5, 96, 96, 96, 96, 96, 96, 40, 20, 20]);
    expect(lengthOf("5 px", CONTEXT)).toBe(5);
    expect(lengthOf("5furlongs", CONTEXT)).toBeUndefined();
    expect(lengthOf("auto", CONTEXT)).toBeUndefined();
    expect(lengthOf(undefined, CONTEXT)).toBeUndefined();
  });

  it("can be parts of the area", () => {
    expect(lengthOf("50%", CONTEXT, "width")).toBe(150);
    expect(lengthOf("50%", CONTEXT, "height")).toBe(200);
    // Such as a radius, which has no direction
    expect(lengthOf("100%", CONTEXT)).toBeCloseTo(353.553, 3);
  });

  it("can be shares", () => {
    expect([".5", "50%", "2", "-1", "5px", ""].map(shareOf)).toEqual([
      ...[0.5, 0.5, 1, 0],
      ...[undefined, undefined],
    ]);
  });
});

describe("Colors", () => {
  it("have names, digits or functions", () => {
    const red = { color: "#ff0000", opacity: 1 } as const;

    expect(colorOf("Red")).toEqual(red);
    expect(colorOf("#f00")).toEqual(red);
    expect(colorOf(" #FF0000 icc-color(printer, 0, 1, 1, 0)")).toEqual({
      ...red,
      color: "#ff0000",
    });
    expect(colorOf("#ff000033")).toEqual({ ...red, opacity: 0.2 });
    expect(colorOf("#f003")).toEqual({ ...red, opacity: 0.2 });
    expect(colorOf("rgb(255, 0, 51)")).toEqual({ color: { rgb: [1, 0, 0.2] }, opacity: 1 });
    expect(colorOf("rgb(100% 0% 20% / 50%)")).toEqual({
      color: { rgb: [1, 0, 0.2] },
      opacity: 0.5,
    });
    expect(colorOf("rgba(300, -5, 51, .5)")).toEqual({ color: { rgb: [1, 0, 0.2] }, opacity: 0.5 });
    expect(colorOf("transparent")?.opacity).toBe(0);
    expect(colorOf("device-cmyk(0 1 100% 0)")).toEqual({
      color: { cmyk: [0, 1, 1, 0] },
      opacity: 1,
    });
  });

  it("can be on a circle of colors", () => {
    const rgb = (text: string): unknown => colorOf(text)?.color;

    expect(rgb("hsl(0, 100%, 50%)")).toEqual({ rgb: [1, 0, 0] });
    expect(rgb("hsl(120deg 100% 50%)")).toEqual({ rgb: [0, 1, 0] });
    expect(rgb("hsl(-0.333333333turn 100% 50%)")).toEqual({ rgb: [0, 0, 1] });
    expect(rgb("hsla(60, 100%, 25%, 0.5)")).toEqual({ rgb: [0.5, 0.5, 0] });
    expect(rgb("hsl(0, 50%, 75%)")).toEqual({ rgb: [0.875, 0.625, 0.625] });
  });

  it("can be none", () => {
    for (const text of [
      "",
      "none",
      "reddish",
      "#ff",
      "#12345",
      "rgb(1, 2)",
      "hsl(1)",
      "lab(1 2 3)",
    ]) {
      expect(colorOf(text)).toBeUndefined();
    }
  });
});

describe("Transformations", () => {
  it("move, scale, turn and lean", () => {
    expect(moved("translate(10)", 1, 2)).toEqual([11, 2]);
    expect(moved("translate(10-5)", 1, 2)).toEqual([11, -3]);
    expect(moved("scale(2)", 1, 2)).toEqual([2, 4]);
    expect(moved("scale(2, 3)", 1, 2)).toEqual([2, 6]);
    expect(moved("rotate(90)", 1, 2)).toEqual([-2, 1]);
    expect(moved("rotate(90 1 1)", 1, 2)).toEqual([0, 1]);
    expect(moved("skewX(45)", 1, 2)).toEqual([3, 2]);
    expect(moved("skewY(45)", 1, 2)).toEqual([1, 3]);
    expect(moved("matrix(1 2 3 4 5 6)", 1, 2)).toEqual([12, 16]);
  });

  it("can be from a style", () => {
    expect(moved("translate(10%, 1em) rotate(0.25turn)", 1, 2)).toEqual([28, 21]);
    expect(moved("translateX(1px) translateY(2px) scaleX(2) scaleY(3)", 1, 2)).toEqual([3, 8]);
  });

  it("are done from the last one to the first one", () => {
    expect(moved("translate(10), scale(2)", 1, 2)).toEqual([12, 4]);
    expect(moved("scale(2)translate(10)", 1, 2)).toEqual([22, 4]);
  });

  it("count only if all of them are right", () => {
    expect(moved("translate(10) spin(2)", 1, 2)).toBeUndefined();
    expect(moved("translate(10) 5", 1, 2)).toBeUndefined();
    expect(moved("matrix(1 2 3)", 1, 2)).toBeUndefined();
    expect(moved("", 1, 2)).toEqual([1, 2]);
  });

  it("can be around another point", () => {
    expect(originOf("10px 20%", CONTEXT)).toEqual([10, 80]);
    expect(originOf("right bottom", CONTEXT)).toEqual([300, 400]);
    expect(originOf("bottom right", CONTEXT)).toEqual([300, 400]);
    expect(originOf("top", CONTEXT)).toEqual([150, 0]);
    expect(originOf("center", CONTEXT)).toEqual([150, 200]);
    expect(originOf("center right", CONTEXT)).toEqual([300, 200]);
    expect(originOf("left", CONTEXT)).toEqual([0, 200]);
    expect(transformAround("scale(2)", "10 10", CONTEXT).apply({ x: 11, y: 10 })).toEqual({
      ...{ x: 12, y: 10 },
    });
    expect(transformAround(undefined, undefined, CONTEXT).toArray()).toEqual([1, 0, 0, 1, 0, 0]);
  });
});
