/** The colors of gradients (https://www.w3.org/TR/SVG2/pservers.html). */

import type { Canvas } from "../graphics/canvas";
import type { Color } from "../graphics/color";
import { drawGroup } from "../graphics/draw-group";
import { drawRectangle } from "../graphics/draw-shapes";
import type { GradientStop } from "../graphics/gradient";
import { type Box, Matrix } from "../graphics/matrix";
import type { Style, Styles } from "./style";
import type { Svg } from "./svg-file";
import {
  areUsable,
  type LengthContext,
  lengthOf,
  type Paint,
  shareOf,
  transformAround,
} from "./values";
import { elementsIn, type XmlElement } from "./xml";

export interface Stop extends Paint {
  /** From 0 to 1 */
  at: number;
}

type Spread = "pad" | "reflect" | "repeat";

/** How often colors can repeat. More of them than that cannot be told apart */
const MAX_REPEATS = 500;

/** An element, and those that it takes missing attributes from, with `href` */
export class Template {
  private readonly chain: XmlElement[] = [];

  /** @param isAlike Which elements it can take something from */
  constructor(element: XmlElement, svg: Svg, isAlike: (other: XmlElement) => boolean) {
    for (
      let next: XmlElement | undefined = element;
      next && isAlike(next) && !this.chain.includes(next) && this.chain.length < 100;
      next = svg.find(hrefOf(next))
    ) {
      this.chain.push(next);
    }
  }

  /** @param kind The only kind of element that has it, if there are others */
  get(name: string, kind?: string): string | undefined {
    return this.chain
      .find(element => element.attributes.has(name) && (!kind || element.name === kind))
      ?.attributes.get(name);
  }

  transform(name: string, context: LengthContext): Matrix {
    return transformAround(this.get(name), this.get("transform-origin"), context);
  }

  /** The first one with such elements in it. */
  with(isWanted: (child: XmlElement) => boolean): XmlElement | undefined {
    return this.chain.find(element => elementsIn(element).some(isWanted));
  }
}

/** The link of an element. Older files write `xlink:href`, or have another prefix. */
export function hrefOf({ attributes }: XmlElement): string | undefined {
  return (
    attributes.get("href") ??
    attributes.get("xlink:href") ??
    [...attributes].find(([name]) => name.endsWith(":href"))?.[1]
  );
}

export class Gradient {
  readonly stops: Stop[] = [];
  private readonly template: Template;
  private readonly isLinear: boolean;
  private readonly kind: string;

  constructor(
    element: XmlElement,
    svg: Svg,
    styles: Styles,
    colorOf: (style: Style) => Paint | undefined,
  ) {
    this.template = new Template(element, svg, ({ name }) => name.endsWith("Gradient"));
    this.isLinear = element.name === "linearGradient";
    this.kind = element.name;

    const owner = this.template.with(({ name }) => name === "stop");
    const ownerStyle = owner && styles.inFile(owner);

    for (const stop of owner ? elementsIn(owner) : []) {
      if (stop.name === "stop") {
        const style = styles.of(stop, ownerStyle);
        const { color, opacity } = colorOf(style) ?? { color: "#000", opacity: 1 };

        this.stops.push({
          color,
          opacity: opacity * (shareOf(style.get("stop-opacity")) ?? 1),
          // They never go back
          at: Math.max(this.stops.at(-1)?.at ?? 0, shareOf(stop.attributes.get("offset")) ?? 0),
        });
      }
    }
  }

  /** Whether its places do not depend on the size of the shape */
  get isInUserSpace(): boolean {
    return this.template.get("gradientUnits") === "userSpaceOnUse";
  }

  /**
   * From the units of the gradient to those of the shape. In its own units, it goes from 0 to 1,
   * or has a radius of 1. Undefined if it has no size.
   *
   * @param box That of the shape
   */
  matrix(box: Box, context: LengthContext): Matrix | undefined {
    const { isInUserSpace } = this;
    const units = isInUserSpace ? context : { ...context, width: 1, height: 1 };
    const length = (name: string, side: "width" | "height" | "diagonal", usual: string): number =>
      lengthOf(this.template.get(name, this.kind) ?? usual, units, side) ?? 0;
    let own: Matrix;

    if (this.isLinear) {
      const [x, y] = [length("x1", "width", "0%"), length("y1", "height", "0%")];
      const [dx, dy] = [length("x2", "width", "100%") - x, length("y2", "height", "0%") - y];

      own = new Matrix(dx, dy, -dy, dx, x, y);
    } else {
      const radius = Math.max(0, length("r", "diagonal", "50%"));

      own = Matrix.scale(radius).andThen(
        Matrix.translate(length("cx", "width", "50%"), length("cy", "height", "50%")),
      );
    }

    const matrix = own
      .andThen(this.template.transform("gradientTransform", units))
      .andThen(
        isInUserSpace ? Matrix.identity : new Matrix(box.width, 0, 0, box.height, box.x, box.y),
      );

    return matrix.inverse && matrix;
  }

  /**
   * Where the colors of a radial gradient come from, in its own units, and how large the first
   * circle is there.
   */
  private focus(context: LengthContext): { x: number; y: number; start: number } {
    const units = this.isInUserSpace ? context : { ...context, width: 1, height: 1 };
    const length = (name: string, side: "width" | "height" | "diagonal"): number | undefined =>
      lengthOf(this.template.get(name, this.kind), units, side);
    const radius = length("r", "diagonal") ?? lengthOf("50%", units) ?? 0;
    const [x, y] = (["width", "height"] as const).map((side, i) => {
      const middle = length(["cx", "cy"][i], side) ?? units[side] / 2;

      return ((length(["fx", "fy"][i], side) ?? middle) - middle) / radius;
    });
    // On the circle or outside of it, there would be a cone without colors
    const distance = Math.hypot(x, y) / 0.99;

    return {
      ...{ x: x / Math.max(1, distance), y: y / Math.max(1, distance) },
      // Two colors at the same place at the end would be one for some viewers
      start: Math.min(0.9999, Math.max(0, (length("fr", "diagonal") ?? 0) / radius)),
    };
  }

  /**
   * Fill an area.
   *
   * @param area In the units that the matrix goes to
   * @param colorOf What to draw for each stop
   */
  draw(
    canvas: Canvas,
    matrix: Matrix,
    area: Box,
    context: LengthContext,
    colorOf: (stop: Stop) => Color,
  ): void {
    const whole = matrix.inverse?.applyToBox(area) ?? area;
    const { x, y, width, height } = whole;
    const [right, bottom] = [x + width, y + height];
    const spread = this.spread;

    if (!areUsable(x, y, right, bottom, ...matrix.toArray())) {
      return;
    }

    drawGroup(canvas, { transform: matrix }, group => {
      if (this.isLinear) {
        const [from, to] = rangeOf(x, right, spread);

        drawRectangle(
          group,
          { x: from, y: y - 1, width: to - from, height: height + 2 },
          { fill: { linear: this.colorsFrom(from, to, spread, colorOf), angle: 90 } },
        );
      } else {
        const reach = Math.max(...[x, y, right, bottom].map(Math.abs)) * Math.SQRT2;
        const { start, ...focus } = this.focus(context);
        const far = Math.hypot(focus.x, focus.y);
        let radius = 1;

        if (spread === "pad") {
          // There is only one color around it
          drawRectangle(group, whole, { fill: colorOf(this.stops[this.stops.length - 1]) });
        } else {
          // The circles have their middle on a line that goes through the focus, so larger ones
          // reach less far on the other side of it
          [, radius] = rangeOf(0, (reach - far) / (1 - far), spread);
        }

        drawRectangle(
          group,
          {
            x: focus.x * (1 - radius) - radius,
            y: focus.y * (1 - radius) - radius,
            width: 2 * radius,
            height: 2 * radius,
          },
          { fill: { radial: this.colorsFrom(0, radius, spread, colorOf, start), focus } },
        );
      }
    });
  }

  private get spread(): Spread {
    const spread = this.template.get("spreadMethod");

    return spread === "reflect" || spread === "repeat" ? spread : "pad";
  }

  /** The colors for more than the gradient itself, which is from 0 to 1. */
  private colorsFrom(
    from: number,
    to: number,
    spread: Spread,
    colorOf: (stop: Stop) => Color,
    start = 0,
  ): GradientStop[] {
    const place = (at: number): number => Math.min(1, Math.max(0, (at - from) / (to - from)));

    if (spread === "pad") {
      return this.stops.map(stop => ({
        color: colorOf(stop),
        at: place(start + stop.at * (1 - start)),
      }));
    }

    const colors: GradientStop[] = [];
    // Each part starts with its first color, and ends with its last one
    const all = [{ ...this.stops[0], at: 0 }, ...this.stops, { ...this.stops.at(-1)!, at: 1 }];
    const back = all.map(stop => ({ ...stop, at: 1 - stop.at })).reverse();

    for (let i = from; i < to; i++) {
      for (const stop of spread === "reflect" && i % 2 !== 0 ? back : all) {
        colors.push({ color: colorOf(stop), at: place(i + stop.at) });
      }
    }

    return colors;
  }
}

/** What to draw so that an area is full, and the whole gradient is in it. */
function rangeOf(start: number, end: number, spread: Spread): [number, number] {
  const range: [number, number] = [Math.min(0, start), Math.max(1, end)];

  if (spread === "pad") {
    return range;
  }

  const [from, to] = [Math.floor(range[0]), Math.ceil(range[1])];

  return to - from > MAX_REPEATS ? [0, 1] : [from, to];
}
