/** The type of a gradient (ISO 32000-1, 8.7.4.5) */

import { PdfError, type Reporter, reportValue, wordOf, type Words } from "../syntax/errors";
import { optionsOf } from "../syntax/options";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import { type Color, componentsOf, toInk } from "./color";
import { ContentWriter, roundMatrix } from "./content";
import { type Box, boxToArray, Matrix, type Point } from "./matrix";
import { opacityOf } from "./values";

/** A color of a gradient, or a color with its position and opacity */
export type GradientStop =
  | Color
  | {
      color: Color;
      /** Where it is, from 0 for the start to 1. Without it, the colors are spread evenly */
      at?: number;
      /** From 0 for invisible to 1. It goes over into that of the next color. Defaults to 1 */
      opacity?: number;
    };

/** A gradient along a line, as in CSS */
export interface LinearGradient {
  /** The colors, from the start to the end */
  linear: readonly GradientStop[];
  /**
   * The direction in degrees, clockwise: 0 is up, and 90 is to the right. Defaults to 180, which is
   * down
   */
  angle?: number;
  radial?: never;
}

/** A gradient from the center outwards */
export interface RadialGradient {
  /** The colors, from the center to the outside */
  radial: readonly GradientStop[];
  /**
   * The place where the last color is reached. With `sides`, the corners have the last color too.
   * With `corners`, a rectangle only has it in the corners, as in CSS, and a circle never reaches
   * it. Defaults to `sides`
   */
  to?: "sides" | "corners";
  /**
   * The place of the first color: an `x` and a `y`, from -1 for the left or the top to 1 for the
   * right or the bottom. Defaults to the center, which is 0
   */
  focus?: Point;
  linear?: never;
}

/** A gradient: colors that change gradually, along a line or from the center outwards */
export type Gradient = LinearGradient | RadialGradient;

interface Stop {
  color: readonly number[];
  at: number;
}

const REACHES: Words<NonNullable<RadialGradient["to"]>> = { sides: true, corners: true };

/**
 * How far the masks of gradients go. A gradient is 1 long, or has a radius of 1, and what stands out of its box, such as
 * the tips of lines and letters, is never so much larger.
 */
const REACH = 10_000;

/** By how many numbers a color has */
const SPACES: Record<number, string> = { 1: "DeviceGray", 3: "DeviceRGB", 4: "DeviceCMYK" };

export const isGradient = (color: Color | Gradient): color is Gradient =>
  typeof color === "object" && ("linear" in color || "radial" in color);

/** One color instead of a gradient, for what cannot have any. */
export function firstColor(color: Color | Gradient | undefined): Color | undefined {
  const first = color && isGradient(color) ? colorsOf(color)[0] : color;

  return first === undefined || isPlain(first) ? first : first.color;
}

/** What gradients need to know of their document */
export interface GradientContext extends Reporter {
  readonly objects: ObjectStore;
  /** The same for what is no mistake */
  warn: Reporter["report"];
}

/** A gradient that is in the file, and where something has it */
export class PlacedGradient {
  constructor(
    /** The shading (8.7.4.3) */
    readonly ref: PdfRef,
    /** From its units to those of the drawing */
    readonly matrix: Matrix,
    /** The same as grays, which say how much of it can be seen. Undefined for all of it */
    readonly mask?: PdfRef,
  ) {}

  /** The same without what can be seen through it */
  get opaque(): PlacedGradient {
    return new PlacedGradient(this.ref, this.matrix);
  }
}

/** The gradients of a document. Those with the same colors are the same object, whatever has them. */
export class DocumentGradients {
  private readonly refs = new Map<string, PdfRef>();
  private readonly masks = new Map<string, PdfRef>();
  private readonly patterns = new Map<string, PdfRef>();

  constructor(private readonly context: GradientContext) {}

  /** Let a gradient go over a box. Undefined if it has no colors. */
  place(wanted: Gradient, box: Box): PlacedGradient | undefined {
    const gradient = optionsOf(wanted, this.context);
    const given = colorsOf(gradient).map(stop =>
      isPlain(stop) ? stop : { ...optionsOf(stop, this.context), color: stop.color },
    );
    const stops = this.stopsOf(given);

    if (stops.length === 0) {
      return undefined;
    }

    const isLinear = gradient.linear !== undefined;

    if (!isLinear) {
      wordOf(
        REACHES,
        gradient.to,
        "`to` of a gradient",
        this.context,
        ". Kradat uses sides instead",
      );
    }

    const focus = isLinear ? undefined : this.focusOf(gradient.focus);
    const opacities = given.map(stop =>
      isPlain(stop) ? 1 : (opacityOf(stop.opacity, this.context) ?? 1),
    );
    // There is one more stop at the start and at the end
    const grays = [opacities[0], ...opacities, opacities[opacities.length - 1]];
    const mask = opacities.some(opacity => opacity < 1)
      ? this.shadingOf(
          stops.map(({ at }, i) => ({ color: [grays[i]], at })),
          focus,
        )
      : undefined;

    return new PlacedGradient(this.shadingOf(stops, focus), gradientMatrix(gradient, box), mask);
  }

  /** @param focus Where the first color is, for a radial one */
  private shadingOf(stops: readonly Stop[], focus: readonly number[] | undefined): PdfRef {
    const key = JSON.stringify([stops, focus]);
    let ref = this.refs.get(key);

    if (!ref) {
      ref = this.context.objects.add(
        new PdfDict({
          ShadingType: focus ? 3 : 2,
          ColorSpace: PdfName.of(SPACES[stops[0].color.length]),
          // One long, or with a radius of 1. The matrix makes it as large as what it fills
          Coords: focus ? [...focus, 0, 0, 0, 1] : [0, 0, 1, 0],
          Function: functionOf(stops),
          Extend: [true, true],
        }),
      );
      this.refs.set(key, ref);
    }

    return ref;
  }

  /**
   * The state in which as much can be seen as the mask of a gradient says (11.6.5.3).
   *
   * @param matrix From the units of the gradient to those of what is drawn then
   */
  stateOf(mask: PdfRef, matrix: Matrix): PdfRef {
    const numbers = roundMatrix(matrix);
    const key = [mask.num, ...numbers].join(" ");
    let state = this.masks.get(key);

    if (!state) {
      const { objects } = this.context;
      const group = new PdfStream(
        new PdfDict({
          Type: PdfName.of("XObject"),
          Subtype: PdfName.of("Form"),
          BBox: [-REACH, -REACH, REACH, REACH],
          Matrix: numbers,
          Group: new PdfDict({
            S: PdfName.of("Transparency"),
            CS: PdfName.of("DeviceGray"),
          }),
          Resources: new PdfDict({ Shading: new PdfDict({ Sh1: mask }) }),
        }),
        new ContentWriter().op("sh", "/Sh1").bytes,
      );

      // Only the mask, so that the opacity of the drawing stays
      state = objects.add(
        new PdfDict({
          SMask: new PdfDict({ S: PdfName.of("Luminosity"), G: objects.add(group) }),
        }),
      );
      this.masks.set(key, state);
    }

    return state;
  }

  /**
   * The gradient as a color for lines and letters, which are no frame for it.
   *
   * @param toContent From the units of the drawing to those that its content starts with. Patterns are
   *   in those, whatever happens to them later (8.7.3.1)
   * @param area What can be seen of the content, in its own units
   */
  patternOf({ ref, matrix, mask }: PlacedGradient, toContent: Matrix, area: Box): PdfRef {
    const placed = matrix.andThen(toContent);
    const box = mask ? boxToArray(area) : [];
    const key = [ref.num, mask?.num, ...roundMatrix(placed), ...box].join(" ");
    let pattern = this.patterns.get(key);

    if (!pattern) {
      pattern = this.context.objects.add(
        mask
          ? maskedPattern(ref, this.stateOf(mask, Matrix.identity), placed, area)
          : new PdfDict({ PatternType: 2, Shading: ref, Matrix: roundMatrix(placed) }),
      );
      this.patterns.set(key, pattern);
    }

    return pattern;
  }

  /** Where the first color is, in a circle around 0, 0 with a radius of 1. */
  private focusOf({ x, y }: Point = { x: 0, y: 0 }): [x: number, y: number] {
    const distance = Math.hypot(x, y);

    if (distance < 1) {
      return [x, y];
    }

    // On the edge, there would be nothing on one side of it (8.7.4.5.4)
    const message = `The focus of a gradient has to be inside its circle, and cannot be at ${x}, ${y}`;
    const scale = 0.99 / distance;

    this.context.report(
      new PdfError("invalid-use", message),
      [message],
      ". Kradat uses a point inside the circle instead",
    );

    return Number.isFinite(scale) && scale > 0 ? [x * scale, y * scale] : [0, 0];
  }

  /** All colors with their places, from 0 to 1. None if there are no colors. */
  private stopsOf(given: readonly GradientStop[]): Stop[] {
    if (given.length < 2) {
      reportValue(
        this.context,
        "A gradient needs at least two colors",
        given.length === 0
          ? ". Kradat leaves the gradient out"
          : ". The whole area has the same color",
      );

      if (given.length === 0) {
        return [];
      }
    }

    const colors = this.sameKind(
      given.map(stop => componentsOf(isPlain(stop) ? stop : stop.color, this.context)),
    );
    const places = this.placesOf(given);
    const stops = colors.map((color, i): Stop => {
      const at = places[i] ?? between(places, i);

      places[i] = at;

      return { color, at };
    });

    return [
      { color: stops[0].color, at: 0 },
      ...stops,
      { color: stops[stops.length - 1].color, at: 1 },
    ];
  }

  /** The places that are given, and those of the first and the last color. */
  private placesOf(given: readonly GradientStop[]): Array<number | undefined> {
    let last = 0;

    return given.map((stop, i) => {
      const at = isPlain(stop) ? undefined : stop.at;

      if (at !== undefined && !(at >= last && at <= 1)) {
        this.context.report(
          new PdfError(
            "invalid-use",
            `The positions of the colors in a gradient go up from 0 to 1, but one of them is ${at}`,
          ),
          ["positions of colors"],
          ". Kradat uses the nearest possible position",
        );
      }

      if (at === undefined || Number.isNaN(at)) {
        return i === 0 ? 0 : i === given.length - 1 ? 1 : undefined;
      }

      // As in CSS, none is in front of the one before
      last = Math.min(1, Math.max(last, at));

      return last;
    });
  }

  /** Colors in the same space, because a gradient has only one. */
  private sameKind(colors: Array<readonly number[]>): Array<readonly number[]> {
    const count = Math.max(...colors.map(color => color.length));
    const others = colors.filter(color => color.length !== count);

    // Black ink alone makes the same gray
    if (count === 4 && others.some(color => color.some(value => value !== color[0]))) {
      const message = "A gradient has both CMYK colors and other colors";

      this.context.warn(
        new PdfError("invalid-use", message),
        [message],
        ". Kradat converts the others to CMYK, so they can look different from the same color elsewhere",
      );
    }

    return colors.map(color =>
      color.length === count ? color : count === 4 ? toInk(color) : [color[0], color[0], color[0]],
    );
  }
}

function colorsOf(gradient: Gradient): readonly GradientStop[] {
  const colors = gradient.linear ?? gradient.radial;

  // Without TypeScript, it can be anything
  return Array.isArray(colors) ? colors : [];
}

/** Whether nothing else is said about a color */
const isPlain = (stop: GradientStop): stop is Color =>
  typeof stop !== "object" || stop === null || !("color" in stop);

/**
 * A gradient that one can see through, as a drawing that is as large as all there is. A gradient alone could have a mask
 * as well (table 76), but pdf.js and MuPDF do not look at it.
 */
const maskedPattern = (shading: PdfRef, state: PdfRef, matrix: Matrix, area: Box): PdfStream =>
  new PdfStream(
    new PdfDict({
      PatternType: 1,
      PaintType: 1,
      TilingType: 1,
      BBox: boxToArray(area),
      XStep: area.width,
      YStep: area.height,
      Resources: new PdfDict({
        ExtGState: new PdfDict({ GS1: state }),
        Shading: new PdfDict({ Sh1: shading }),
      }),
    }),
    new ContentWriter().transform(matrix).op("gs", "/GS1").op("sh", "/Sh1").bytes,
  );

/** From the units of the gradient to a box that it goes over. */
export function gradientMatrix(gradient: Gradient, { x, y, width, height }: Box): Matrix {
  const middle = Matrix.translate(x + width / 2, y + height / 2);

  if (gradient.linear === undefined) {
    // The smallest ellipse with the same proportions that has the corners in it
    const reach = gradient.to === "corners" ? Math.SQRT2 : 1;

    return Matrix.scale((width / 2) * reach || 1, (height / 2) * reach || 1).andThen(middle);
  }

  const { angle = 180 } = gradient;
  const turn = Matrix.rotate(angle - 90);
  // So long that the corners have the first and the last color
  const length = Math.abs(width * turn.a) + Math.abs(height * turn.b) || 1;

  return Matrix.translate(-0.5, 0).andThen(Matrix.scale(length)).andThen(turn).andThen(middle);
}

/** A place with the same distance to those around it. The ones before are known already. */
function between(places: ReadonlyArray<number | undefined>, index: number): number {
  const next = places.findIndex((place, i) => i > index && place !== undefined);
  const before = places[index - 1] ?? 0;

  return before + ((places[next] ?? 1) - before) / (next - index + 1);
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
