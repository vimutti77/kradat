import { describe, expect, it } from "bun:test";

import { ObjectStore } from "../syntax/store";
import { deref, type PdfDict } from "../syntax/values";
import type { Color } from "./color";
import { DocumentGradients, type Gradient, gradientMatrix, type GradientStop } from "./gradient";

const shadingOf = (gradient: Gradient): PdfDict =>
  deref(new DocumentGradients(ObjectStore.create()).get(gradient)) as PdfDict;

/** The parts of a gradient: from where to where, and the colors there */
function partsOf(...linear: GradientStop[]): Array<{ from: number; to: number; colors: unknown }> {
  const made = shadingOf({ linear }).dict("Function");
  const parts = made?.has("Functions")
    ? (made.array("Functions") ?? []).map(part => part as PdfDict)
    : [made as PdfDict];
  const places = [0, ...((made?.array("Bounds") ?? []) as number[]), 1];

  return parts.map((part, i) => ({
    from: places[i],
    to: places[i + 1],
    colors: [part.array("C0"), part.array("C1")],
  }));
}

const placesOf = (...stops: GradientStop[]): number[] => [
  ...partsOf(...stops).map(part => part.from),
  1,
];

const [RED, GREEN, BLUE] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

describe("Gradients", () => {
  it("go from the first color to the last", () => {
    expect(partsOf("#f00", "#00f")).toEqual([{ from: 0, to: 1, colors: [RED, BLUE] }]);
  });

  it("spread their colors evenly", () => {
    expect(partsOf("#f00", "#0f0", "#00f")).toEqual([
      { from: 0, to: 0.5, colors: [RED, GREEN] },
      { from: 0.5, to: 1, colors: [GREEN, BLUE] },
    ]);
    // Also those between two that have a place
    expect(placesOf("#f00", "#0f0", "#fff", { color: "#00f", at: 0.75 }, "#000")).toEqual([
      0, 0.25, 0.5, 0.75, 1,
    ]);
  });

  it("have one color before the first place and after the last", () => {
    expect(partsOf({ color: "#f00", at: 0.25 }, { color: "#00f", at: 0.5 })).toEqual([
      { from: 0, to: 0.25, colors: [RED, RED] },
      { from: 0.25, to: 0.5, colors: [RED, BLUE] },
      { from: 0.5, to: 1, colors: [BLUE, BLUE] },
    ]);
  });

  it("have an edge where two colors are at the same place", () => {
    expect(partsOf("#f00", { color: "#0f0", at: 0.5 }, { color: "#00f", at: 0.5 }, "#f00")).toEqual(
      [
        { from: 0, to: 0.5, colors: [RED, GREEN] },
        { from: 0.5, to: 1, colors: [BLUE, RED] },
      ],
    );
  });

  it("have the space of their colors", () => {
    const spaceOf = (...linear: Color[]): string | undefined =>
      shadingOf({ linear }).name("ColorSpace");

    expect(spaceOf("#f00", "#00f")).toBe("DeviceRGB");
    expect(spaceOf({ gray: 0 }, { gray: 1 })).toBe("DeviceGray");
    expect(spaceOf({ cmyk: [1, 0, 0, 0] }, { cmyk: [0, 1, 0, 0] })).toBe("DeviceCMYK");
    // Gray is a color for screens too
    expect(partsOf({ gray: 0.5 }, "#f00")[0].colors).toEqual([[0.5, 0.5, 0.5], RED]);
  });

  it("can start at another place than the middle", () => {
    const radial = ["#f00", "#00f"] as const;

    expect(shadingOf({ radial }).numbers("Coords")).toEqual([0, 0, 0, 0, 0, 1]);
    expect(shadingOf({ radial, focus: { x: 0.5, y: -0.25 } }).numbers("Coords")).toEqual([
      0.5, -0.25, 0, 0, 0, 1,
    ]);
    // On the circle, there would be nothing on one side of it
    expect(() => shadingOf({ radial, focus: { x: 1, y: 0 } })).toThrow("focus");
    expect(() => shadingOf({ radial, focus: { x: Number.NaN, y: 0 } })).toThrow("focus");
  });

  it("are in the file once for the same colors", () => {
    const gradients = new DocumentGradients(ObjectStore.create());
    const first = gradients.get({ linear: ["#f00", "#00f"] });

    // The angle is not in the object, and nor is how the colors are written
    expect(gradients.get({ linear: ["#ff0000", { color: "#00f", at: 1 }], angle: 90 })).toBe(first);
    expect(gradients.get({ linear: ["#00f", "#f00"] })).not.toBe(first);
    expect(gradients.get({ radial: ["#f00", "#00f"] })).not.toBe(first);
  });

  it("say what is wrong with their colors", () => {
    const make =
      (...linear: GradientStop[]) =>
      () =>
        shadingOf({ linear });

    expect(make()).toThrow("two colors or more");
    expect(make("#f00")).toThrow("two colors or more");
    expect(make("#f00", { cmyk: [0, 0, 0, 1] })).toThrow("CMYK and other colors");
    expect(make("#f00", { color: "#0f0", at: 0.6 }, { color: "#00f", at: 0.4 })).toThrow("0.4");
    expect(make("#f00", { color: "#0f0", at: 50 }, "#00f")).toThrow("50");
    expect(make({ color: "#f00", at: -1 }, "#00f")).toThrow("-1");
    expect(make("#f00", { color: "#0f0", at: Number.NaN }, "#00f")).toThrow("NaN");
  });
});

describe("The place of a gradient", () => {
  const box = { x: 10, y: 20, width: 40, height: 30 };
  const linear: Color[] = ["#f00", "#00f"];

  /** Where the first and the last color are, on the line through the middle */
  function ends(angle?: number): number[] {
    const matrix = gradientMatrix({ linear, angle }, box);
    const [from, to] = [matrix.apply({ x: 0, y: 0 }), matrix.apply({ x: 1, y: 0 })];

    return [from.x, from.y, to.x, to.y].map(value => Math.round(value * 1000) / 1000);
  }

  it("is from side to side", () => {
    expect(ends()).toEqual([30, 20, 30, 50]);
    expect(ends(180)).toEqual([30, 20, 30, 50]);
    expect(ends(0)).toEqual([30, 50, 30, 20]);
    expect(ends(90)).toEqual([10, 35, 50, 35]);
    expect(ends(-90)).toEqual([50, 35, 10, 35]);
  });

  it("is from corner to corner if it is turned", () => {
    const matrix = gradientMatrix({ linear, angle: 45 }, box).inverse;

    // It goes to the top right corner. The other two are between them
    expect(matrix?.apply({ x: 10, y: 50 }).x).toBeCloseTo(0);
    expect(matrix?.apply({ x: 50, y: 20 }).x).toBeCloseTo(1);
    expect(matrix?.apply({ x: 10, y: 20 }).x).toBeCloseTo(3 / 7);
  });

  it("is from the middle to the sides if it is radial", () => {
    const matrix = gradientMatrix({ radial: linear }, box);

    expect(matrix.apply({ x: 0, y: 0 })).toEqual({ x: 30, y: 35 });
    expect(matrix.apply({ x: 1, y: 0 })).toEqual({ x: 50, y: 35 });
    expect(matrix.apply({ x: 0, y: 1 })).toEqual({ x: 30, y: 50 });
  });

  // A matrix that cannot be inverted is an error for some viewers, and the rest of the page is lost
  it("can be found for a box without a width or height", () => {
    const flat = { ...box, height: 0 };

    expect(gradientMatrix({ linear }, flat).inverse).toBeDefined();
    expect(gradientMatrix({ radial: linear }, flat).inverse).toBeDefined();
  });
});
