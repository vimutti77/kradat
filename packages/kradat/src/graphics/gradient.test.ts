import { describe, expect, it } from "bun:test";

import type { PdfError } from "../syntax/errors";
import { ObjectStore } from "../syntax/store";
import { deref, type PdfDict } from "../syntax/values";
import type { Color } from "./color";
import { DrawingContext } from "./context";
import {
  type DocumentGradients,
  firstColor,
  type Gradient,
  gradientMatrix,
  type GradientStop,
} from "./gradient";
import { Matrix, type Point } from "./matrix";

const BOX = { x: 0, y: 0, width: 10, height: 10 };

/** @param tell Hears of errors, and of warnings */
const newGradients = (tell?: (error: PdfError) => void): DocumentGradients =>
  new DrawingContext(ObjectStore.create(), { onError: tell, onWarning: tell }).gradients;

const shadingOf = (gradient: Gradient, tell?: (error: PdfError) => void): PdfDict =>
  deref(newGradients(tell).place(gradient, BOX)?.ref) as PdfDict;

interface GradientPart {
  from: number;
  to: number;
  colors: unknown;
}

/** The parts of a gradient: from where to where, and the colors there */
const partsOf = (...linear: GradientStop[]): GradientPart[] => partsIn(shadingOf({ linear }));

/** The same for one with a mistake, and what was said about it */
function toleratedParts(...linear: GradientStop[]): { parts: GradientPart[]; errors: string[] } {
  const errors: string[] = [];
  const shading = shadingOf({ linear }, error => errors.push(error.message));

  return { parts: partsIn(shading), errors };
}

function partsIn(shading: PdfDict): GradientPart[] {
  const made = shading.dict("Function");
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
    const startOf = (focus?: Point, onError?: (error: PdfError) => void) =>
      shadingOf({ radial, focus }, onError).numbers("Coords");

    expect(startOf()).toEqual([0, 0, 0, 0, 0, 1]);
    expect(startOf({ x: 0.5, y: -0.25 })).toEqual([0.5, -0.25, 0, 0, 0, 1]);

    // On the circle, there would be nothing on one side of it
    for (const [focus, start] of [
      [{ x: 1, y: 0 }, [0.99, 0]],
      [{ x: 0, y: -5 }, [0, -0.99]],
      [{ x: Number.NaN, y: 0 }, [0, 0]],
      [{ x: Number.POSITIVE_INFINITY, y: 0 }, [0, 0]],
    ] as const) {
      const errors: PdfError[] = [];

      expect(startOf(focus, error => errors.push(error))).toEqual([...start, 0, 0, 0, 1]);
      expect(errors.map(({ code }) => code)).toEqual(["invalid-use"]);
      expect(() => startOf(focus)).toThrow("focus");
    }
  });

  it("can be seen through more and more", () => {
    const gradients = newGradients();
    const faded: Gradient = {
      linear: ["#f00", { color: "#0f0", opacity: 0.4 }, { color: "#00f", at: 0.8, opacity: 0 }],
    };
    const { ref, mask } = gradients.place(faded, BOX)!;
    const grays = deref(mask) as PdfDict;

    // At the same places as the colors
    expect(partsIn(grays)).toEqual([
      { from: 0, to: 0.4, colors: [[1], [0.4]] },
      { from: 0.4, to: 0.8, colors: [[0.4], [0]] },
      { from: 0.8, to: 1, colors: [[0], [0]] },
    ]);
    expect(grays.name("ColorSpace")).toBe("DeviceGray");

    // The colors are those of a gradient that does not fade
    const plain = gradients.place({ linear: ["#f00", "#0f0", { color: "#00f", at: 0.8 }] }, BOX)!;

    expect([plain.ref, plain.mask]).toEqual([ref, undefined]);
    expect(gradients.place({ linear: [{ color: "#f00", opacity: 1 }, "#00f"] }, BOX)?.mask).toBe(
      undefined,
    );
  });

  it("say what is wrong with how much can be seen of them", () => {
    const told: string[] = [];
    const gradients = newGradients(({ message }) => told.push(message));
    const wrong = [2, -1, Number.NaN].map(opacity => ({ color: "#f00", opacity }) as const);
    const { mask } = gradients.place({ linear: wrong }, BOX)!;

    expect(told).toEqual(
      [2, -1, NaN].map(value => `The opacity goes from 0 to 1, and cannot be ${value}`),
    );
    expect(partsIn(deref(mask) as PdfDict).map(({ colors }) => colors)).toEqual([
      [[1], [0]],
      [[0], [1]],
    ]);
  });

  it("are in the file once for the same colors", () => {
    const gradients = newGradients();
    const get = (gradient: Gradient) => gradients.place(gradient, BOX)?.ref;
    const first = get({ linear: ["#f00", "#00f"] });

    // The angle is not in the object, and nor is how the colors are written
    expect(get({ linear: ["#ff0000", { color: "#00f", at: 1 }], angle: 90 })).toBe(first);
    expect(get({ linear: ["#00f", "#f00"] })).not.toBe(first);
    expect(get({ radial: ["#f00", "#00f"] })).not.toBe(first);
  });

  it("are only one pattern for what is at the same place", () => {
    const gradients = newGradients();
    const placed = gradients.place({ linear: ["#f00", "#00f"] }, BOX)!;
    const pattern = gradients.patternOf(placed, Matrix.identity, BOX);

    expect(gradients.patternOf(placed, Matrix.identity, BOX)).toBe(pattern);
    expect(gradients.patternOf(placed, Matrix.translate(0, 1), BOX)).not.toBe(pattern);
    expect((deref(pattern) as PdfDict).numbers("Matrix")).toEqual([0, 10, -10, 0, 5, 0]);
    // More digits make files larger, and nobody sees a difference
    expect(
      (deref(gradients.patternOf(placed, Matrix.scale(1 / 3), BOX)) as PdfDict).numbers("Matrix"),
    ).toEqual([0, 3.33333333, -3.33333333, 0, 1.6667, 0]);
  });

  it("say what is wrong with their colors", () => {
    const make =
      (...linear: GradientStop[]) =>
      () =>
        shadingOf({ linear });

    expect(make()).toThrow("at least two colors");
    expect(make("#f00")).toThrow("at least two colors");
    expect(make("#f00", { color: "#0f0", at: 0.6 }, { color: "#00f", at: 0.4 })).toThrow("0.4");
    expect(make("#f00", { color: "#0f0", at: 50 }, "#00f")).toThrow("50");
    expect(make({ color: "#f00", at: -1 }, "#00f")).toThrow("-1");
    expect(make("#f00", { color: "#0f0", at: Number.NaN }, "#00f")).toThrow("NaN");
  });

  // They threw also in production, where a list of colors can come from data
  it("go on in spite of that if they may", () => {
    expect(toleratedParts("#f00")).toEqual({
      parts: [{ from: 0, to: 1, colors: [RED, RED] }],
      errors: ["A gradient needs at least two colors"],
    });

    const errors: string[] = [];

    expect(
      newGradients(error => errors.push(error.message)).place({ radial: [] }, BOX),
    ).toBeUndefined();
    expect(errors).toEqual(["A gradient needs at least two colors"]);
  });

  it("move colors that are at an impossible place", () => {
    const placesIn = (...stops: GradientStop[]) => {
      const { parts, errors } = toleratedParts(...stops);

      return { places: [...parts.map(({ from }) => from), 1], problems: errors.length };
    };
    const at = (place: number): GradientStop => ({ color: "#0f0", at: place });

    // Not in front of the one before, as in CSS
    expect(placesIn("#f00", at(0.6), at(0.4), "#00f")).toEqual({
      places: [0, 0.6, 1],
      problems: 1,
    });
    expect(placesIn("#f00", at(50), "#00f")).toEqual({ places: [0, 1], problems: 1 });
    expect(placesIn(at(-1), at(0.5), at(2))).toEqual({ places: [0, 0.5, 1], problems: 2 });
    // What is between them goes by where they are in the end
    expect(placesIn("#f00", "#ff0", at(50))).toEqual({ places: [0, 0.5, 1], problems: 1 });
    expect(placesIn("#f00", at(Number.NaN), "#00f")).toEqual({ places: [0, 0.5, 1], problems: 1 });
  });

  it("can have gray among colors for printing", () => {
    const cyan = { cmyk: [1, 0, 0, 0] } as const;

    expect(toleratedParts(cyan, "#fff", { gray: 0.25 })).toEqual({
      parts: [
        {
          from: 0,
          to: 0.5,
          colors: [
            [1, 0, 0, 0],
            [0, 0, 0, 0],
          ],
        },
        {
          from: 0.5,
          to: 1,
          colors: [
            [0, 0, 0, 0],
            [0, 0, 0, 0.75],
          ],
        },
      ],
      // They look the same, so there is nothing to tell
      errors: [],
    });
  });

  it("make other colors among those for printing with ink, and warn about it", () => {
    const linear: GradientStop[] = [{ cmyk: [1, 0, 0, 0] }, "#f80", { rgb: [0.2, 0.4, 0.1] }];
    const { warn } = console;
    const warnings: string[] = [];

    console.warn = (text: string) => warnings.push(text);

    try {
      // It is no mistake, so it is no error during development either
      expect(shadingOf({ linear }).name("ColorSpace")).toBe("DeviceCMYK");
    } finally {
      console.warn = warn;
    }

    expect(warnings).toEqual([
      "kradat: A gradient has both CMYK colors and other colors. Kradat converts the others to CMYK, so they can look different from the same color elsewhere",
    ]);

    const { parts, errors } = toleratedParts(...linear);

    expect(errors).toEqual(["A gradient has both CMYK colors and other colors"]);
    expect(parts.map(({ colors }) => (colors as number[][])[1])).toEqual([
      [0, 0.4667, 1, 0],
      [0.2, 0, 0.3, 0.6],
    ]);
  });

  it("are either linear or radial", () => {
    // @ts-expect-error Only one of them can be there
    const both: Gradient = { linear: ["#f00", "#00f"], radial: ["#0f0", "#fff"] };
    const gradients = newGradients();

    // It had the colors of one, and the place of the other
    expect(gradients.place(both, BOX)).toEqual(gradients.place({ linear: ["#f00", "#00f"] }, BOX));
    expect(gradients.place({ linear: undefined, radial: ["#f00", "#00f"] }, BOX)).toEqual(
      gradients.place({ radial: ["#f00", "#00f"] }, BOX),
    );
  });

  it("have a first color for what cannot have more", () => {
    expect(firstColor({ linear: ["#f00", "#00f"] })).toBe("#f00");
    expect(firstColor({ radial: [{ color: { gray: 1 }, at: 0.5 }] })).toEqual({ gray: 1 });
    expect(firstColor("#0f0")).toBe("#0f0");
    expect(firstColor({ gray: 0 })).toEqual({ gray: 0 });
    expect(firstColor(undefined)).toBeUndefined();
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
    expect(gradientMatrix({ radial: linear, to: "sides" }, box)).toEqual(matrix);
  });

  it("is from the middle to the corners if that is asked for", () => {
    const corner = gradientMatrix({ radial: linear, to: "corners" }, box).inverse?.apply({
      x: 50,
      y: 20,
    });

    expect(Math.hypot(corner?.x ?? 0, corner?.y ?? 0)).toBeCloseTo(1);
  });

  // A matrix that cannot be inverted is an error for some viewers, and the rest of the page is lost
  it("can be found for a box without a width or height", () => {
    const flat = { ...box, height: 0 };

    expect(gradientMatrix({ linear }, flat).inverse).toBeDefined();
    expect(gradientMatrix({ radial: linear }, flat).inverse).toBeDefined();
  });
});
