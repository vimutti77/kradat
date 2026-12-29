/** Colors that go over into others (ISO 32000-1, 8.7.4.5). */

import { PdfError } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, type PdfRef } from "../syntax/values";
import { type Color, componentsOf } from "./color";
import { type Box, Matrix, type Point } from "./matrix";

/** A color of a gradient, and where it is: from 0 for the start to 1. Without that, they are spread evenly */
export type GradientStop = Color | { color: Color; at: number };

/** Colors along a line, as in CSS */
export interface LinearGradient {
  linear: readonly GradientStop[];
  /** Where it goes to, in degrees clockwise: 0 is up, 90 to the right. Defaults to 180, which is down */
  angle?: number;
}

/** Colors from the middle to the sides */
export interface RadialGradient {
  radial: readonly GradientStop[];
  /** Where the first color is, instead of the middle: from -1 for the left or the top to 1 */
  focus?: Point;
}

export type Gradient = LinearGradient | RadialGradient;

interface Stop {
  color: readonly number[];
  at: number;
}

/** By how many numbers a color has */
const SPACES: Record<number, string> = { 1: "DeviceGray", 3: "DeviceRGB", 4: "DeviceCMYK" };

export const isGradient = (fill: Color | Gradient): fill is Gradient =>
  typeof fill === "object" && ("linear" in fill || "radial" in fill);

/** The gradients of a document. Those with the same colors are the same object, whatever they fill. */
export class DocumentGradients {
  private readonly refs = new Map<string, PdfRef>();

  constructor(private readonly objects: ObjectStore) {}

  get(gradient: Gradient): PdfRef {
    const isLinear = "linear" in gradient;
    const stops = stopsOf(isLinear ? gradient.linear : gradient.radial);
    const { x, y } = (!isLinear && gradient.focus) || { x: 0, y: 0 };

    if (!(Math.hypot(x, y) < 1)) {
      throw new PdfError(
        "invalid-use",
        `The focus of a gradient is in its circle, not at ${x}, ${y}`,
      );
    }

    const key = JSON.stringify([isLinear, stops, x, y]);
    let ref = this.refs.get(key);

    if (!ref) {
      ref = this.objects.add(
        new PdfDict({
          ShadingType: isLinear ? 2 : 3,
          ColorSpace: PdfName.of(SPACES[stops[0].color.length]),
          // One long, or with a radius of 1. The matrix makes it as large as what it fills
          Coords: isLinear ? [0, 0, 1, 0] : [x, y, 0, 0, 0, 1],
          Function: functionOf(stops),
          Extend: [true, true],
        }),
      );
      this.refs.set(key, ref);
    }

    return ref;
  }
}

/** From the units of the gradient to a box that it fills. */
export function gradientMatrix(gradient: Gradient, { x, y, width, height }: Box): Matrix {
  const middle = Matrix.translate(x + width / 2, y + height / 2);

  if ("radial" in gradient) {
    return Matrix.scale(width / 2 || 1, height / 2 || 1).then(middle);
  }

  const { angle = 180 } = gradient;
  const turn = Matrix.rotate(angle - 90);
  // So long that the corners have the first and the last color
  const length = Math.abs(width * turn.a) + Math.abs(height * turn.b) || 1;

  return Matrix.translate(-0.5, 0).then(Matrix.scale(length)).then(turn).then(middle);
}

/** All colors with their places, from 0 to 1. */
function stopsOf(given: readonly GradientStop[]): Stop[] {
  if (given.length < 2) {
    throw new PdfError("invalid-use", "A gradient needs two colors or more");
  }

  const colors = sameKind(
    given.map(stop =>
      componentsOf(typeof stop === "object" && "color" in stop ? stop.color : stop),
    ),
  );
  const places = given.map((stop, i) =>
    typeof stop === "object" && "color" in stop
      ? stop.at
      : i === 0
        ? 0
        : i === given.length - 1
          ? 1
          : undefined,
  );
  const stops: Stop[] = [];

  for (const [i, color] of colors.entries()) {
    const at = places[i] ?? between(places, i);

    if (!(at >= (stops.at(-1)?.at ?? 0) && at <= 1)) {
      throw new PdfError(
        "invalid-use",
        `The places of colors go up from 0 to 1, but there is ${at} in this gradient`,
      );
    }

    stops.push({ color, at });
    places[i] = at;
  }

  return [
    { color: stops[0].color, at: 0 },
    ...stops,
    { color: stops[stops.length - 1].color, at: 1 },
  ];
}

/** A place with the same distance to those around it. The ones before are known already. */
function between(places: ReadonlyArray<number | undefined>, index: number): number {
  const next = places.findIndex((place, i) => i > index && place !== undefined);
  const before = places[index - 1] ?? 0;

  return before + ((places[next] ?? 1) - before) / (next - index + 1);
}

/** Gray can be mixed with colors for screens, but nothing can be mixed with inks. */
function sameKind(colors: Array<readonly number[]>): Array<readonly number[]> {
  const count = Math.max(...colors.map(color => color.length));

  return colors.map(color => {
    if (color.length === count) {
      return color;
    }

    if (count === 4) {
      throw new PdfError("invalid-use", "A gradient cannot have CMYK and other colors");
    }

    return [color[0], color[0], color[0]];
  });
}

/** The function from a place to the color there (7.10). */
function functionOf(stops: readonly Stop[]): PdfDict {
  const parts = stops
    .slice(1)
    .map((stop, i) => ({ from: stops[i], to: stop }))
    // Two colors at the same place are an edge between them
    .filter(({ from, to }) => to.at > from.at);
  const functions = parts.map(
    ({ from, to }) =>
      new PdfDict({
        FunctionType: 2,
        Domain: [0, 1],
        C0: [...from.color],
        C1: [...to.color],
        N: 1,
      }),
  );

  return functions.length === 1
    ? functions[0]
    : new PdfDict({
        FunctionType: 3,
        Domain: [0, 1],
        Functions: functions,
        Bounds: parts.slice(1).map(({ from }) => from.at),
        Encode: parts.flatMap(() => [0, 1]),
      });
}
