/** Draws the elements of an SVG file. */

import type { Canvas, DrawGroupOptions, StrokeOptions } from "../graphics/canvas";
import type { Color } from "../graphics/color";
import type { BlendMode } from "../graphics/content";
import { drawGroup } from "../graphics/draw-group";
import { drawImage } from "../graphics/draw-image";
import { drawPath, drawRectangle } from "../graphics/draw-shapes";
import { imageFrom, type PdfImage } from "../graphics/image";
import { type Box, Matrix } from "../graphics/matrix";
import { PdfError } from "../syntax/errors";
import { splitAt } from "./css";
import { Gradient, hrefOf, Template } from "./gradient";
import { cornersOf, type Outline, outlineOf } from "./outline";
import { isColor, isUnknownColor, PICTURE, type Style } from "./style";
import {
  areaOf,
  DEFAULT_SIZE,
  fitInto,
  loadSvg,
  type Sides,
  Svg,
  type View,
  viewBoxOf,
} from "./svg-file";
import { boxOfText, drawTextElement, type FontMap } from "./text";
import {
  angleOf,
  areUsable,
  between,
  colorOf,
  type LengthContext,
  lengthOf,
  LIMIT,
  numbersOf,
  originOf,
  type Paint,
  shareOf,
  transformOf,
} from "./values";
import { elementsIn, type XmlElement } from "./xml";

export interface Settings {
  /** For `currentColor` where the file does not say what that is */
  color: Color;
  fonts: FontMap;
  /** From the pixels of the file to those of the page, for lines that keep their width */
  scale: Matrix;
}

/** What percentages are parts of */
export interface Viewport {
  width: number;
  height: number;
}

/** A color, or an element that says how to fill something */
export type Fill =
  | Paint
  | {
      server: XmlElement;
      opacity: number;
      /** What the file has for shapes that cannot be filled with it */
      otherwise: Paint | undefined;
      /** The shape that it belongs to, if it is not the one that is filled with it */
      from?: { box: Box; place: Matrix };
    };

/** Something that cuts off a part of a drawing: a path, or a drawing where that part is black */
type Cut = Pick<DrawGroupOptions, "clip" | "clipRule"> | { mask: () => void };

/**
 * How many elements and parts of lines can be drawn again. A few lines of a file can ask for
 * billions of them, with copies of copies.
 */
const MAX_COPIED = 1_000_000;

/** Whether there is too much in a file. What was drawn before that stays. */
export const isTooLarge = (error: unknown): error is PdfError =>
  error instanceof PdfError && error.code === "too-large";

/** Tell about a file that ends too early, before anything of it is drawn. */
export function tellCut({ context }: Canvas, { isCut }: Svg): void {
  if (isCut) {
    const error = new PdfError("invalid-file", "The SVG file ends too early");

    context.report(error, [error.message], ". Kradat draws the part that is there");
  }
}

/** How much a warning shows of an address */
const MAX_SHOWN = 100;

const SHAPES = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"]);
const WITH_MARKERS = new Set(["path", "line", "polyline", "polygon"]);
const CONTAINERS = new Set(["svg", "g", "a", "switch", "use", "symbol"]);

const WHITE: Color = "#fff";

/** What CSS calls the ways to mix colors, and what PDF files do */
const BLENDS: ReadonlyMap<string | undefined, BlendMode> = new Map([
  ["multiply", "Multiply"],
  ["screen", "Screen"],
  ["overlay", "Overlay"],
  ["darken", "Darken"],
  ["lighten", "Lighten"],
  ["color-dodge", "ColorDodge"],
  ["color-burn", "ColorBurn"],
  ["hard-light", "HardLight"],
  ["soft-light", "SoftLight"],
  ["difference", "Difference"],
  ["exclusion", "Exclusion"],
  ["hue", "Hue"],
  ["saturation", "Saturation"],
  ["color", "Color"],
  ["luminosity", "Luminosity"],
]);

export class Painter {
  /** Those that are being drawn, so that none of them is drawn in itself */
  private readonly active = new Set<XmlElement>();
  /** Whether this has been drawn before, or will be */
  private isCopy = false;
  private copied = 0;
  /** What everything has to look like in a part that only says what can be seen */
  private look: "colors" | "white" | "clip" = "colors";
  /** For `context-fill` and `context-stroke` of markers */
  private around: { fill?: Fill; stroke?: Fill } = {};
  /** From the current units to those of the whole drawing */
  private place = Matrix.identity;
  /** The marker, the pattern or the mask that is being drawn, with `place` where its content starts */
  private resource: { element: XmlElement; place: Matrix } | undefined;
  /** Where the first element is */
  private readonly viewports = new Map<XmlElement, Box>();
  private readonly images = new Map<string, PdfImage | Svg | undefined>();
  private readonly boxes = new Map<XmlElement, Box | undefined>();
  private readonly gradients = {
    colors: new Map<XmlElement, Gradient>(),
    white: new Map<XmlElement, Gradient>(),
    clip: new Map<XmlElement, Gradient>(),
  };

  constructor(
    readonly canvas: Canvas,
    readonly svg: Svg,
    readonly settings: Settings,
    /** What cannot be drawn: names of elements and properties, with the value of the first one */
    private readonly leftOut: Map<string, string>,
    /** How the file lies in its place, if that is not what its first element says */
    private readonly view?: View,
  ) {}

  /** Draw the whole file. */
  drawRoot(area: Box): void {
    const { root } = this.svg;
    const style = this.svg.styles.of(root);

    this.tellUnknown(style);

    for (const text of this.svg.unknownRules) {
      this.leaveOut("style rule", text);
    }

    const matrix = this.matrixOf(root, style, area);

    // It belongs to the paper, so that colors blend with it. In the group, there would be nothing below them
    this.drawBackground(style, area);
    this.viewports.set(root, area);

    this.group({ isolate: this.svg.hasBlending }, () => {
      if (matrix && !style.choice("display", "none")) {
        this.withEffects(root, style, area, matrix, () => {
          this.drawViewport(root, style, area);
        });
      }
    });
  }

  /**
   * Browsers fill all of the file with it, also if the first element is turned, cut off or not shown
   * (https://www.w3.org/TR/css-backgrounds-3/#special-backgrounds).
   */
  private drawBackground(style: Style, area: Box): void {
    const words = splitAt((style.get("background-color") ?? "").replace(/\s/g, " "), " ");
    const color = words.find(isColor);
    const paint = color === undefined ? undefined : this.colorFrom(color, style);
    const image = [...words, style.get("background-image") ?? ""].find(word => PICTURE.test(word));

    if (paint && paint.opacity > 0) {
      drawRectangle(this.canvas, area, { fill: paint.color, opacity: paint.opacity });
    }

    if (image !== undefined) {
      this.leaveOut("background", image);
    }
  }

  /** Draw what is in an element that has a coordinate system of its own. */
  private drawViewport(element: XmlElement, style: Style, area: Box): void {
    const { matrix, viewBox } = this.insideOf(element, area);
    const isCut = !style.choice("overflow", "visible", "auto");
    const clip = isCut ? matrix.inverse?.applyToBox(area) : undefined;

    if (area.width > 0 && area.height > 0 && !hasNoArea(element)) {
      this.group({ transform: matrix, clip }, () => {
        this.drawChildren(element, style, viewBox);
      });
    }
  }

  /** From the units in an element with a coordinate system of its own to those around it. */
  private insideOf(element: XmlElement, area: Box): { matrix: Matrix; viewBox: Viewport } {
    const { viewBox, align } = (element === this.svg.root ? this.view : undefined) ?? {
      viewBox: viewBoxOf(element),
      align: element.attributes.get("preserveAspectRatio"),
    };

    return viewBox
      ? { matrix: fitInto(viewBox, area, align), viewBox }
      : { matrix: Matrix.translate(area.x, area.y), viewBox: area };
  }

  private drawChildren(element: XmlElement, style: Style, viewport: Viewport): void {
    for (const child of elementsIn(element)) {
      this.draw(child, style, viewport);
    }
  }

  /** Draw what is in an element that others refer to. */
  private drawResource(element: XmlElement, style: Style, viewport: Viewport): void {
    const before = this.resource;

    this.resource = { element, place: this.place };

    try {
      this.drawChildren(element, style, viewport);
    } finally {
      this.resource = before;
    }
  }

  draw(element: XmlElement, parent: Style, viewport: Viewport): void {
    const { name } = element;

    if (!(isDrawn(element) || isHtml(element)) || !isForUs(element)) {
      return;
    }

    // These are only drawn where something refers to them
    if (name === "symbol" && !this.active.has(element)) {
      return;
    }

    const style = this.svg.styles.of(element, parent);

    if (style.choice("display", "none")) {
      return;
    }

    if (isHtml(element)) {
      if (isVisible(style)) {
        this.leaveOut(name);
      }

      return;
    }

    this.count(1);
    this.tellUnknown(style);

    const matrix = this.matrixOf(element, style, viewport);

    if (matrix) {
      this.withEffects(element, style, viewport, matrix, () => {
        this.drawContent(element, style, viewport);
      });
    }
  }

  /** Remember what an element says about itself that cannot be drawn. */
  tellUnknown({ unknown }: Style): void {
    for (const [name, value] of unknown) {
      this.leaveOut(name, value);
    }
  }

  /** Gradients and masks can be mixed as light, which is a little brighter than what Kradat draws. */
  private tellLight(style: Style): void {
    const space = style.choice("color-interpolation", "linearrgb");

    if (space) {
      this.leaveOut("color-interpolation", "linearRGB");
    }
  }

  /** Remember what cannot be drawn. For addresses, without what can be secret in them. */
  private leaveOut(name: string, value = ""): void {
    const [start] = /^(?:data:[^;,]*|[^?]*)/i.exec(value.trim()) ?? [""];

    if (!this.leftOut.has(name)) {
      this.leftOut.set(name, start.length > MAX_SHOWN ? `${start.slice(0, MAX_SHOWN)}…` : start);
    }
  }

  count(parts: number): void {
    this.copied += this.isCopy ? parts : 0;

    if (this.copied > MAX_COPIED) {
      throw new PdfError("too-large", "The SVG file has too many copies in it");
    }
  }

  private drawContent(element: XmlElement, style: Style, viewport: Viewport): void {
    const context = style.context(viewport);
    const isShown = isVisible(style);

    switch (element.name) {
      case "g":
      case "a":
        this.drawChildren(element, style, viewport);
        break;
      case "switch": {
        const choices = elementsIn(element).filter(isForUs);
        // Programs that write HTML often have the same as a text after it, for those that cannot draw it
        const chosen = choices.find(isDrawn) ?? choices.find(isHtml);

        if (chosen) {
          this.draw(chosen, style, viewport);
        }

        break;
      }
      case "svg":
        this.drawViewport(element, style, areaOf(element, context, sizeOf(viewport)));
        break;
      case "use":
        this.drawUse(element, style, viewport);
        break;
      case "image":
        if (isShown) {
          this.drawImage(element, style, viewport);
        }

        break;
      case "text":
        drawTextElement(this, element, style, viewport);
        break;
      default: {
        const outline = outlineOf(element, context);

        if (outline && isShown) {
          this.count(outline.steps.length);
          this.drawOutline(element, outline, style, viewport);
        }
      }
    }
  }

  /** Where an element is, seen from the one that it is in. Undefined if it cannot be seen there. */
  matrixOf(element: XmlElement, style: Style, viewport: Viewport): Matrix | undefined {
    const css = style.get("transform");
    const text = css ?? element.attributes.get("transform");
    const isRoot = element === this.svg.root;
    const context = style.context(viewport);
    // The place of a copy moves its clip and its mask as well (https://www.w3.org/TR/SVG2/struct.html#UseLayout)
    const { x: left, y: top } = element.name === "use" ? areaOf(element, context) : { x: 0, y: 0 };
    const moved = left || top ? Matrix.translate(left, top) : Matrix.identity;

    if (!text || text === "none") {
      return moved;
    }

    const isBox = style.choice("transform-box", "fill-box", "content-box") !== undefined;
    const own = isBox ? this.boxOf(element, style, viewport) : undefined;
    const box = own ? moved.applyToBox(own) : { x: 0, y: 0, ...viewport };
    const matrix = transformOf(text, isBox ? { ...context, ...box } : context) ?? Matrix.identity;
    const origin = style.get("transform-origin") ?? (isRoot ? "center" : undefined);
    // What is left out is the middle
    const [x, y] = origin
      ? originOf(origin, { ...context, ...box })
      : isBox && css
        ? middleOf(box)
        : [0, 0];
    const [dx, dy] = isBox ? [box.x + x, box.y + y] : [x, y];
    const placed = moved
      .andThen(Matrix.translate(-dx, -dy))
      .andThen(matrix)
      .andThen(Matrix.translate(dx, dy));

    return placed.inverse && placed;
  }

  /** Draw something with all that is done to it as a whole: cut off, seen through, or mixed. */
  private withEffects(
    element: XmlElement,
    style: Style,
    viewport: Viewport,
    transform: Matrix,
    draw: () => void,
  ): void {
    if (this.look === "clip") {
      const cuts = this.cutsOf(element, style, viewport);

      if (cuts) {
        this.group({ transform }, () => this.cut(cuts, draw));
      }

      return;
    }

    const opacity = shareOf(style.get("opacity")) ?? 1;
    const cuts = this.cutsOf(element, style, viewport);

    if (cuts && opacity > 0) {
      const filter = style.get("filter");

      // Browsers go on without a filter that is not in the file as well
      if (
        filter &&
        filter !== "none" &&
        (!/^url\(\s*["']?#/.test(filter) || this.svg.find(filter))
      ) {
        this.leaveOut("filter", filter);
      }

      const blend = BLENDS.get(style.get("mix-blend-mode")?.toLowerCase());
      const masks = this.maskOf(element, style, viewport);
      const isolate =
        this.svg.hasBlending &&
        (opacity < 1 ||
          blend !== undefined ||
          masks.length > 0 ||
          style.choice("isolation", "isolate") !== undefined);

      this.group({ transform, opacity, blend, isolate }, () => this.cut([...cuts, ...masks], draw));
    }
  }

  /** Draw a group, but only if that makes a difference. */
  group(options: DrawGroupOptions, draw: () => void): void {
    const { transform, opacity, blend, clip, mask, isolate } = options;
    const isMoved = transform?.toArray().some((value, i) => value !== Matrix.identity.toArray()[i]);
    const { place } = this;

    // Something so large or so small cannot be seen
    if (
      (transform && !areUsable(...transform.toArray())) ||
      (typeof clip === "object" && !areUsable(clip.x, clip.y, clip.width, clip.height))
    ) {
      return;
    }

    this.place = isMoved && transform ? transform.andThen(place) : place;

    if (isMoved || (opacity ?? 1) !== 1 || blend || clip !== undefined || mask || isolate) {
      let end: PdfError | undefined;

      drawGroup(this.canvas, options, () => {
        try {
          draw();
        } catch (error) {
          if (!isTooLarge(error)) {
            throw error;
          }

          // The group stays with what is in it until here
          end = error;
        }
      });

      if (end) {
        throw end;
      }
    } else {
      draw();
    }

    this.place = place;
  }

  private cut([first, ...others]: readonly Cut[], draw: () => void): void {
    if (first) {
      this.group(first, () => this.cut(others, draw));
    } else {
      draw();
    }
  }

  /** What an element refers to in a property such as `clip-path: url(#frame)`. */
  private linked(style: Style, property: string, name: string): XmlElement | undefined {
    const element = this.svg.find(style.get(property));

    return element?.name === name && !this.active.has(element) ? element : undefined;
  }

  /** Do something with an element that others refer to, but not in itself. */
  private within(element: XmlElement, draw: () => void): void {
    const { isCopy } = this;

    if (this.active.has(element)) {
      return;
    }

    this.active.add(element);
    this.isCopy = true;

    try {
      draw();
    } finally {
      this.active.delete(element);
      this.isCopy = isCopy;
    }
  }

  private drawAs(look: Painter["look"], draw: () => void): void {
    const before = this.look;

    this.look = look;

    try {
      draw();
    } finally {
      this.look = before;
    }
  }

  // Clips and masks (https://www.w3.org/TR/css-masking-1/)

  /** What cuts off parts of an element. Undefined if nothing is left. */
  private cutsOf(element: XmlElement, style: Style, viewport: Viewport): Cut[] | undefined {
    const clipPath = this.linked(style, "clip-path", "clipPath");

    if (!clipPath) {
      return [];
    }

    const isInBox = clipPath.attributes.get("clipPathUnits") === "objectBoundingBox";
    const box = isInBox ? this.boxOf(element, style, viewport) : undefined;

    if (isInBox && !box) {
      return undefined;
    }

    const own = this.svg.styles.inFile(clipPath);
    const outer = this.matrixOf(clipPath, own, viewport);
    const matrix = outer && (box ? toBox(box).andThen(outer) : outer);
    let cuts: Cut[] | undefined;

    this.within(clipPath, () => {
      // It can be cut off by another one
      const before = matrix && this.cutsOf(clipPath, own, viewport);
      const outlines = this.clipOutlines(clipPath, own, viewport);

      if (!before || outlines?.length === 0) {
        return;
      }

      const last = (outlines && joined(outlines, matrix)) ??
        // Something that one path cannot say
        {
          mask: () => {
            this.within(clipPath, () => {
              this.group({ transform: matrix }, () => {
                this.drawAs("clip", () => this.drawResource(clipPath, own, viewport));
              });
            });
          },
        };

      cuts = [...before, last];
    });

    return cuts;
  }

  /** The outlines of all shapes in a clip. Undefined if there is something else in it. */
  private clipOutlines(
    clipPath: XmlElement,
    own: Style,
    viewport: Viewport,
  ): Array<{ outline: Outline; isEvenOdd: boolean }> | undefined {
    const outlines: Array<{ outline: Outline; isEvenOdd: boolean }> = [];

    for (const child of elementsIn(clipPath)) {
      const style = this.svg.styles.of(child, own);

      if (style.choice("display", "none") || style.choice("visibility", "hidden", "collapse")) {
        continue;
      }

      if (style.get("clip-path") || child.name === "text" || child.name === "use") {
        return undefined;
      }

      const outline = outlineOf(child, style.context(viewport));
      const matrix = this.matrixOf(child, style, viewport);

      if (outline && matrix) {
        this.count(outline.steps.length);
        outlines.push({
          outline: outline.transform(matrix),
          isEvenOdd: style.choice("clip-rule", "evenodd") !== undefined,
        });
      }
    }

    return outlines;
  }

  private maskOf(element: XmlElement, style: Style, viewport: Viewport): Cut[] {
    const mask = this.linked(style, "mask", "mask");

    if (!mask) {
      return [];
    }

    const box = this.boxOf(element, style, viewport);
    const own = this.svg.styles.inFile(mask);
    const context = own.context(viewport);

    this.tellLight(own);

    const isInBox = mask.attributes.get("maskUnits") !== "userSpaceOnUse";
    const units = isInBox ? { ...context, width: 1, height: 1 } : context;
    const usual = { x: -0.1, y: -0.1, width: 1.2, height: 1.2 };
    const area = areaOf(mask, units, {
      x: usual.x * units.width,
      y: usual.y * units.height,
      width: usual.width * units.width,
      height: usual.height * units.height,
    });
    const mode =
      style.choice("mask-mode", "alpha", "luminance") ?? own.choice("mask-type", "alpha");
    const isAlpha = mode === "alpha";
    const isContentInBox = mask.attributes.get("maskContentUnits") === "objectBoundingBox";

    return [
      {
        mask: () => {
          this.within(mask, () => {
            this.group({ clip: isInBox ? box && toBox(box).applyToBox(area) : area }, () => {
              this.group({ transform: isContentInBox && box ? toBox(box) : undefined }, () => {
                this.cut(this.maskOf(mask, own, viewport), () => {
                  this.drawAs(isAlpha ? "white" : "colors", () => {
                    this.drawResource(mask, own, viewport);
                  });
                });
              });
            });
          });
        },
      },
    ];
  }

  // Shapes

  private drawOutline(
    element: XmlElement,
    outline: Outline,
    style: Style,
    viewport: Viewport,
  ): void {
    const path = outline.toString();

    if (this.look === "clip") {
      drawPath(this.canvas, path, {
        fill: WHITE,
        fillRule: style.choice("clip-rule", "evenodd", "nonzero"),
      });

      return;
    }

    const box = outline.box ?? { x: 0, y: 0, width: 0, height: 0 };
    const fillRule = style.choice("fill-rule", "evenodd", "nonzero");
    // A line that keeps its width is drawn in the pixels of the page, and everything else in the units of the file
    const toPage = this.scaleFor(style, viewport);
    const lined = toPage ? outline.transform(toPage) : outline;
    const linePath = lined.toString();
    const drawLine = (canvas: Canvas, look: { stroke: Color; opacity?: number }): void => {
      if (toPage) {
        drawGroup(canvas, { transform: toPage.inverse }, group => {
          drawPath(group, linePath, { ...line, ...look });
        });
      } else {
        drawPath(canvas, path, { ...line, ...look });
      }
    };
    // Lengths can be given for a line that is, for example, 100 long. Browsers measure it without its scale, also if the
    // dashes keep their size
    const given = Number(element.attributes.get("pathLength") ?? NaN);
    const line = this.lineOf(
      style,
      viewport,
      given > 0 ? outline.length / given : given === 0 ? 0 : 1,
    );
    const [fill, stroke] = [
      outline.hasArea ? this.fillFor(this.fillOf(style, "fill"), box) : undefined,
      line && this.fillFor(this.fillOf(style, "stroke"), box),
    ];
    const markers = (): void => {
      if (WITH_MARKERS.has(element.name)) {
        this.drawMarkers(outline, style, viewport, {
          fill: this.madeFor(fill, box),
          stroke: this.madeFor(stroke, box),
        });
      }
    };
    const order = orderOf(style);
    const both = toPage ? undefined : sharedColors(fill, stroke, order);
    const steps = {
      fill: () => {
        if (both) {
          drawPath(this.canvas, path, { ...line, ...both, fillRule });
        } else if (fill && "color" in fill) {
          drawPath(this.canvas, path, { fill: fill.color, opacity: fill.opacity, fillRule });
        } else if (fill) {
          this.fillArea(
            { clip: path, clipRule: fillRule },
            fill,
            { box, area: box },
            style,
            viewport,
          );
        }
      },
      stroke: () => {
        if (!line || !stroke || both) {
          return;
        }

        if ("color" in stroke) {
          drawLine(this.canvas, { stroke: stroke.color, opacity: stroke.opacity });

          return;
        }

        // How far tips go out
        const reach = (line.strokeWidth / 2) * Math.max(line.miterLimit, Math.SQRT2);
        const inner = lined.box ?? box;
        const around = {
          ...{ x: inner.x - reach, y: inner.y - reach },
          ...{ width: inner.width + 2 * reach, height: inner.height + 2 * reach },
        };
        const area = toPage?.inverse?.applyToBox(around) ?? around;
        const mask = (canvas: Canvas): void => drawLine(canvas, { stroke: WHITE });

        this.fillArea({ mask }, stroke, { box, area }, style, viewport);
      },
      markers,
    };

    for (const step of order) {
      steps[step]();
    }
  }

  /** What to fill a shape with. Gradients that are as large as the shape need one with a size (13.7.2). */
  private fillFor(fill: Fill | undefined, shape: Box): Fill | undefined {
    if (!fill || "color" in fill) {
      return fill;
    }

    const { width, height } = fill.from?.box ?? shape;

    if (width > 0 && height > 0) {
      return fill;
    }

    const isInUserSpace =
      fill.server.name === "pattern"
        ? this.patternOf(fill.server).get("patternUnits") === "userSpaceOnUse"
        : this.gradientOf(fill.server).isInUserSpace;

    return isInUserSpace ? fill : fill.otherwise;
  }

  /** A gradient or a pattern for other shapes, which looks as if it went on in them. */
  private madeFor(fill: Fill | undefined, box: Box | undefined): Fill | undefined {
    return fill && !("color" in fill) && !fill.from
      ? { ...fill, from: { box: box ?? { x: 0, y: 0, width: 0, height: 0 }, place: this.place } }
      : fill;
  }

  /** The color or the pattern of a property. Undefined for nothing. */
  fillOf(style: Style, property: "fill" | "stroke"): Fill | undefined {
    const value = style.get(property) ?? (property === "fill" ? "#000" : "none");
    const opacity = shareOf(style.get(`${property}-opacity`)) ?? 1;
    const [, link, otherwise] = /^(url\([^)]*\))\s*(.*)$/s.exec(value) ?? [];
    let fill: Fill | undefined;

    if (link !== undefined) {
      const server = this.svg.find(link);

      if (server && /^(?:linearGradient|radialGradient|pattern)$/.test(server.name)) {
        const paint = this.colorFrom(otherwise, style);

        return opacity > 0
          ? this.simplified({
              ...{ server, opacity },
              otherwise: paint && { ...paint, opacity: paint.opacity * opacity },
            })
          : undefined;
      }

      fill = this.colorFrom(otherwise, style);
    } else if (value === "context-fill" || value === "context-stroke") {
      fill = this.around[value === "context-fill" ? "fill" : "stroke"];
    } else {
      fill = this.colorFrom(value, style);
    }

    return fill && fill.opacity * opacity > 0
      ? { ...fill, opacity: fill.opacity * opacity }
      : undefined;
  }

  /** What the letters of a text look like. */
  looksOf(style: Style, viewport: Viewport): { fill?: Fill; stroke?: Fill; line?: StrokeOptions } {
    if (this.look === "clip") {
      return { fill: { color: WHITE, opacity: 1 } };
    }

    const line = this.lineOf(style, viewport, 1, this.shrinkFor(style, viewport));

    return {
      ...{ fill: this.fillOf(style, "fill"), line },
      stroke: line && this.fillOf(style, "stroke"),
    };
  }

  private colorFrom(text: string, style: Style): Paint | undefined {
    const isCurrent = text.toLowerCase() === "currentcolor";
    const color = isCurrent ? style.get("color") : text;
    const paint =
      color === undefined || (isCurrent && color.toLowerCase() === "currentcolor")
        ? { color: this.settings.color, opacity: 1 }
        : colorOf(color);

    // It can come from a variable
    if (!paint && isUnknownColor(color ?? "")) {
      this.leaveOut("color", color);
    }

    return paint && this.look === "white" ? { ...paint, color: WHITE } : paint;
  }

  private gradientOf(element: XmlElement): Gradient {
    const known = this.gradients[this.look];
    let gradient = known.get(element);

    if (!gradient) {
      gradient = new Gradient(element, this.svg, this.svg.styles, style => {
        this.tellUnknown(style);

        return this.colorFrom(style.get("stop-color") ?? "#000", style);
      });
      known.set(element, gradient);
      this.tellLight(this.svg.styles.inFile(element));
    }

    return gradient;
  }

  /** A gradient with one color is only that color, and one without is nothing. */
  private simplified(fill: Exclude<Fill, Paint>): Fill | undefined {
    const { server, opacity } = fill;

    if (server.name === "pattern") {
      return fill;
    }

    const { stops } = this.gradientOf(server);

    return stops.length > 1
      ? fill
      : stops[0] && { color: stops[0].color, opacity: opacity * stops[0].opacity };
  }

  /**
   * Draw a gradient or a pattern in a part of the page.
   *
   * @param frame What cuts it off
   * @param box That of the shape, which the units of a pattern can be parts of
   * @param area What has to be full
   */
  fillArea(
    frame: Pick<DrawGroupOptions, "clip" | "clipRule" | "mask">,
    fill: Exclude<Fill, Paint>,
    { box, area }: { box: Box; area: Box },
    style: Style,
    viewport: Viewport,
  ): void {
    const { server, opacity, from } = fill;
    const context = style.context(viewport);

    if (from) {
      const matrix = this.place.inverse && from.place.andThen(this.place.inverse);
      const whole = matrix?.inverse?.applyToBox(area);

      if (whole) {
        drawGroup(this.canvas, frame, () => {
          this.group({ transform: matrix }, () => {
            const own = { ...fill, from: undefined };

            this.fillArea({}, own, { box: from.box, area: whole }, style, viewport);
          });
        });
      }

      return;
    }

    if (server.name === "pattern") {
      drawGroup(this.canvas, { ...frame, opacity }, () => {
        this.drawPattern(server, box, area, viewport);
      });

      return;
    }

    const gradient = this.gradientOf(server);
    const matrix = gradient.matrix(box, context);
    const last = gradient.stops[gradient.stops.length - 1];

    if (!matrix) {
      // Without a size, all of it is behind the end
      drawGroup(this.canvas, { ...frame, opacity: opacity * last.opacity }, canvas => {
        drawRectangle(canvas, area, { fill: last.color });
      });

      return;
    }

    const [first] = gradient.stops;
    const isEven = gradient.stops.every(stop => stop.opacity === first.opacity);
    const draw = (canvas: Canvas): void => {
      gradient.draw(canvas, matrix, area, context, ({ color }) => color);
    };

    drawGroup(
      this.canvas,
      { ...frame, opacity: isEven ? opacity * first.opacity : opacity },
      () => {
        this.group(
          isEven
            ? {}
            : {
                mask: canvas =>
                  gradient.draw(canvas, matrix, area, context, stop => ({ gray: stop.opacity })),
              },
          () => draw(this.canvas),
        );
      },
    );
  }

  private readonly patternOf = (pattern: XmlElement): Template =>
    new Template(pattern, this.svg, ({ name }) => name === "pattern");

  private drawPattern(pattern: XmlElement, box: Box, area: Box, viewport: Viewport): void {
    const template = this.patternOf(pattern);
    const owner = template.with(() => true);

    if (!owner) {
      return;
    }

    const style = this.svg.styles.inFile(owner);
    const context = style.context(viewport);
    const isInBox = template.get("patternUnits") !== "userSpaceOnUse";
    const units = isInBox ? { ...context, width: 1, height: 1 } : context;
    const [x, y, width, height] = (["x", "y", "width", "height"] as const).map(
      side =>
        lengthOf(
          template.get(side),
          units,
          side === "x" || side === "width" ? "width" : "height",
        ) ?? 0,
    );
    const tile = isInBox ? toBox(box).applyToBox({ x, y, width, height }) : { x, y, width, height };
    const own = template.transform("patternTransform", context);
    const covered = own.inverse?.applyToBox(area);

    if (
      !(tile.width > 0 && tile.height > 0 && covered) ||
      !areUsable(covered.x, covered.y, covered.width, covered.height, tile.width, tile.height)
    ) {
      return;
    }

    const viewBox = numbersOf(template.get("viewBox"));
    const [boxX, boxY, boxWidth, boxHeight] = viewBox;
    const inner =
      viewBox.length === 4 && boxWidth > 0 && boxHeight > 0
        ? fitInto(
            { x: boxX, y: boxY, width: boxWidth, height: boxHeight },
            { x: 0, y: 0, width: tile.width, height: tile.height },
            template.get("preserveAspectRatio"),
          )
        : template.get("patternContentUnits") === "objectBoundingBox"
          ? Matrix.scale(box.width, box.height)
          : Matrix.identity;
    const around = this.around;

    this.within(owner, () => {
      this.around = {};
      this.group({ transform: own }, () => {
        drawRectangle(this.canvas, covered, {
          fill: {
            pattern: () => {
              this.group({ transform: inner }, () => this.drawResource(owner, style, viewport));
            },
            ...{ width: tile.width, height: tile.height },
            ...{ x: (tile.x - covered.x) % tile.width, y: (tile.y - covered.y) % tile.height },
          },
        });
      });
      this.around = around;
    });
  }

  /**
   * How to draw the line around a shape. Undefined if there is none.
   *
   * @param stretch How long dashes are drawn
   * @param size How large everything is drawn
   */
  private lineOf(style: Style, viewport: Viewport, stretch = 1, size = 1) {
    const context = style.context(viewport);
    const strokeWidth = (lengthOf(style.get("stroke-width") ?? "1", context) ?? 1) * size;
    const scale = stretch * size;

    if (!(strokeWidth > 0) || (style.get("stroke") ?? "none") === "none") {
      return undefined;
    }

    const dash = (style.get("stroke-dasharray") ?? "")
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(part => lengthOf(part, context) ?? NaN)
      .map(length => length * scale);
    const sum = dash.reduce((total, length) => total + length, 0) * 2;
    // One length is for the gaps as well
    const hasGaps = dash.length % 2 !== 0 || dash.some((length, i) => i % 2 !== 0 && length > 0);
    const hasDash = sum > 0 && areUsable(sum) && hasGaps && dash.every(length => length >= 0);
    const offset = (lengthOf(style.get("stroke-dashoffset"), context) ?? 0) * scale;

    return {
      strokeWidth,
      cap: style.choice("stroke-linecap", "round", "square"),
      join: style.choice("stroke-linejoin", "round", "bevel"),
      miterLimit: between(Number(style.get("stroke-miterlimit") ?? 4) || 4, 1, LIMIT),
      dash: hasDash ? dash : undefined,
      // It cannot start before the first one
      dashOffset: hasDash ? ((offset % sum) + sum) % sum : undefined,
    };
  }

  /**
   * From the current units to the pixels of the page, for a line that is as wide at every size of the drawing
   * (https://www.w3.org/TR/SVG2/coords.html#VectorEffects). Undefined for all others.
   */
  private scaleFor(style: Style, viewport: Viewport): Matrix | undefined {
    const matrix = style.choice("vector-effect", "non-scaling-stroke")
      ? this.placeOfLines(viewport)?.andThen(this.settings.scale)
      : undefined;

    return matrix?.inverse && areUsable(...matrix.toArray()) ? matrix : undefined;
  }

  /**
   * As `place`, but as large as browsers think that it is. What is in a marker, a pattern or a mask is for them where the
   * file has it, and not where it is drawn.
   */
  private placeOfLines(viewport: Viewport): Matrix | undefined {
    if (!this.resource) {
      return this.place;
    }

    const { element, place } = this.resource;
    let matrix = place.inverse && this.place.andThen(place.inverse);

    for (let { parent } = element; parent && matrix; { parent } = parent) {
      const style = this.svg.styles.inFile(parent);
      const area =
        this.viewports.get(parent) ?? areaOf(parent, style.context(viewport), sizeOf(viewport));

      if (parent.name === "svg") {
        matrix = matrix.andThen(this.insideOf(parent, area).matrix);
      }

      matrix = matrix.andThen(this.matrixOf(parent, style, viewport) ?? Matrix.identity);
    }

    return matrix;
  }

  /** The same as one number, for text and markers. It is exact if both directions have the same scale. */
  private shrinkFor(style: Style, viewport: Viewport): number {
    const [a, b, c, d] = this.scaleFor(style, viewport)?.toArray() ?? Matrix.identity.toArray();

    return 1 / Math.sqrt((a ** 2 + b ** 2 + c ** 2 + d ** 2) / 2);
  }

  /** Arrows and other marks at the ends and corners of a line (https://www.w3.org/TR/SVG2/painting.html). */
  private drawMarkers(
    outline: Outline,
    style: Style,
    viewport: Viewport,
    around: Painter["around"],
  ): void {
    const [start, middle, end] = ["marker-start", "marker-mid", "marker-end"].map(property =>
      this.linked(style, property, "marker"),
    );

    if (!start && !middle && !end) {
      return;
    }

    const corners = cornersOf(outline);
    const width =
      (lengthOf(style.get("stroke-width") ?? "1", style.context(viewport)) ?? 1) *
      this.shrinkFor(style, viewport);
    const before = this.around;

    this.around = around;

    for (const [i, { x, y, angle }] of corners.entries()) {
      const place = Matrix.translate(x, y);

      for (const marker of [
        i === 0 ? start : undefined,
        i > 0 && i < corners.length - 1 ? middle : undefined,
        i === corners.length - 1 ? end : undefined,
      ]) {
        if (marker) {
          this.drawMarker(marker, place, viewport, {
            ...{ angle, width },
            isStart: marker === start && i === 0,
          });
        }
      }
    }

    this.around = before;
  }

  private drawMarker(
    marker: XmlElement,
    place: Matrix,
    viewport: Viewport,
    { angle, width, isStart }: { angle: number; width: number; isStart: boolean },
  ): void {
    const { attributes } = marker;
    const style = this.svg.styles.inFile(marker);
    const viewBox = viewBoxOf(marker);
    const context = style.context(viewport);
    const size = {
      x: 0,
      y: 0,
      width: lengthOf(attributes.get("markerWidth"), context, "width") ?? 3,
      height: lengthOf(attributes.get("markerHeight"), context, "height") ?? 3,
    };

    if (
      !(size.width > 0 && size.height > 0) ||
      hasNoArea(marker) ||
      style.choice("display", "none")
    ) {
      return;
    }

    const orient = attributes.get("orient") ?? "0";
    const turn = orient.startsWith("auto")
      ? angle + (isStart && orient === "auto-start-reverse" ? 180 : 0)
      : angleOf(orient) || 0;
    const scale = attributes.get("markerUnits") === "userSpaceOnUse" ? 1 : width;
    const inner = viewBox
      ? fitInto(viewBox, size, attributes.get("preserveAspectRatio"))
      : Matrix.identity;
    const reference = inner.apply({
      x: referenceOf(
        attributes.get("refX"),
        viewBox?.x ?? 0,
        viewBox?.width ?? size.width,
        ...([context, "width"] as const),
      ),
      y: referenceOf(
        attributes.get("refY"),
        viewBox?.y ?? 0,
        viewBox?.height ?? size.height,
        ...([context, "height"] as const),
      ),
    });
    const isCut = !style.choice("overflow", "visible", "auto");

    this.within(marker, () => {
      this.count(1);
      this.group(
        {
          transform: inner
            .andThen(Matrix.translate(-reference.x, -reference.y))
            .andThen(Matrix.scale(scale))
            .andThen(Matrix.rotate(turn))
            .andThen(place),
          clip: isCut ? inner.inverse?.applyToBox(size) : undefined,
        },
        () => this.drawResource(marker, style, viewBox ?? size),
      );
    });
  }

  // Copies and pictures

  private drawUse(element: XmlElement, style: Style, viewport: Viewport): void {
    const link = hrefOf(element);
    const target = this.svg.find(link);

    if (!target && link && !/^\s*(?:#|$)/.test(link)) {
      this.leaveOut(element.name, link);
    }

    // A clip can only have a copy of one shape in it
    if (!target || (this.look === "clip" && !SHAPES.has(target.name) && target.name !== "text")) {
      return;
    }

    const before = this.around;
    const [fill, stroke] = [this.fillOf(style, "fill"), this.fillOf(style, "stroke")];
    const needsBox = [fill, stroke].some(paint => paint && !("color" in paint) && !paint.from);
    const box = needsBox ? this.boxOf(element, style, viewport) : undefined;

    this.around = { fill: this.madeFor(fill, box), stroke: this.madeFor(stroke, box) };
    this.within(target, () => {
      if (!hasSize(target)) {
        this.draw(target, style, viewport);

        return;
      }

      const own = this.svg.styles.of(target, style);
      const matrix = this.matrixOf(target, own, viewport);

      if (matrix && !own.choice("display", "none")) {
        this.withEffects(target, own, viewport, matrix, () => {
          this.drawViewport(target, own, areaOfCopy({ element, style }, target, own, viewport));
        });
      }
    });
    this.around = before;
  }

  private drawImage(element: XmlElement, style: Style, viewport: Viewport): void {
    const link = hrefOf(element);
    const image = this.imageOf(link);
    const area = this.areaOfImage(element, image, style, viewport);

    if (!(area.width > 0 && area.height > 0)) {
      return;
    }

    if (!image) {
      if (link?.trim()) {
        this.leaveOut(element.name, link);
      }

      return;
    }

    const align = element.attributes.get("preserveAspectRatio");

    this.count(1);

    if (image instanceof Svg) {
      tellCut(this.canvas, image);
      this.group({ clip: area }, () => {
        // Its lines keep their width in the area that it has here
        const settings = { ...this.settings, scale: Matrix.identity };
        const view = image.viewAsImage(area, align);

        new Painter(this.canvas, image, settings, this.leftOut, view).drawRoot(area);
      });
    } else {
      const matrix = fitInto({ x: 0, y: 0, ...sizeOf(image) }, area, align);

      this.group({ transform: matrix, clip: matrix.inverse?.applyToBox(area) }, () => {
        drawImage(this.canvas, { image, x: 0, y: 0 });
      });
    }
  }

  /** Without a size, it is as large as the picture (https://www.w3.org/TR/css-images-3/#default-sizing). */
  private areaOfImage(
    element: XmlElement,
    image: PdfImage | Svg | undefined,
    style: Style,
    viewport: Viewport,
  ): Box {
    const none = { width: -1, height: -1 };
    const { x, y, width, height } = areaOf(element, style.context(viewport), none);
    const own: Sides =
      image instanceof Svg ? image.sizeAsImage : sizeOf(image ?? { width: 1, height: 1 });
    const ratio = own.ratio ?? (own.width && own.height && own.width / own.height);

    if (width >= 0 || height >= 0) {
      return {
        ...{ x, y },
        width: width >= 0 ? width : ratio ? height * ratio : (own.width ?? DEFAULT_SIZE.width),
        height: height >= 0 ? height : ratio ? width / ratio : (own.height ?? DEFAULT_SIZE.height),
      };
    }

    // One with only a shape is as large as it can be
    const largest = ratio
      ? Math.min(DEFAULT_SIZE.width, DEFAULT_SIZE.height * ratio)
      : DEFAULT_SIZE.width;
    const usual = own.width ?? (own.height && ratio ? own.height * ratio : largest);

    return {
      ...{ x, y },
      width: usual,
      height: own.height ?? (ratio ? usual / ratio : DEFAULT_SIZE.height),
    };
  }

  /** The picture in a `data:` address. Others are not loaded: nobody expects that of a drawing. */
  private imageOf(link: string | undefined): PdfImage | Svg | undefined {
    const [, type, isBase64, data] =
      /^\s*data:([^;,]*)[^,]*?(;base64)?,(.*)$/is.exec(link ?? "") ?? [];

    if (link === undefined || data === undefined) {
      return undefined;
    }

    if (!this.images.has(link)) {
      let image: PdfImage | Svg | undefined;

      try {
        const text = decodeURIComponent(data);
        const bytes = isBase64
          ? Uint8Array.from(atob(text.replace(/\s/g, "")), char => char.charCodeAt(0))
          : new TextEncoder().encode(text);

        image =
          type.includes("svg") || bytes[0] === 0x3c /* < */
            ? loadSvg(bytes)
            : imageFrom(bytes, this.canvas.context.plugins);
      } catch {
        // Browsers leave out pictures that they cannot read as well
      }

      this.images.set(link, image);
    }

    return this.images.get(link);
  }

  // Boxes

  /** The box around an element, in its own units. Undefined if it has none. */
  boxOf(element: XmlElement, style: Style, viewport: Viewport): Box | undefined {
    // Copies can be in other places, with other sizes of fonts. All else is always the same
    if (this.isCopy) {
      return this.measure(element, style, viewport);
    }

    if (!this.boxes.has(element)) {
      this.boxes.set(element, this.measure(element, style, viewport));
    }

    return this.boxes.get(element);
  }

  private measure(element: XmlElement, style: Style, viewport: Viewport): Box | undefined {
    const context = style.context(viewport);

    this.count(1);

    if (element.name === "image") {
      return this.areaOfImage(element, this.imageOf(hrefOf(element)), style, viewport);
    }

    if (SHAPES.has(element.name)) {
      const outline = outlineOf(element, context);

      this.count(outline?.steps.length ?? 0);

      return outline?.box;
    }

    if (element.name === "use") {
      const target = this.svg.find(hrefOf(element));
      let box: Box | undefined;

      if (target) {
        this.within(target, () => {
          box = this.boxIn([target], style, viewport, own =>
            areaOfCopy({ element, style }, target, own, viewport),
          );
        });
      }

      return box;
    }

    if (element.name === "svg" && element !== this.svg.root) {
      return this.boxInside(element, style, areaOf(element, context, sizeOf(viewport)));
    }

    if (element.name === "text") {
      return boxOfText(this, element, style, viewport);
    }

    return CONTAINERS.has(element.name)
      ? this.boxIn(elementsIn(element), style, viewport)
      : undefined;
  }

  /** The box around what is in an element that has a coordinate system of its own. What it cuts off counts as well. */
  private boxInside(element: XmlElement, style: Style, area: Box): Box | undefined {
    const { matrix, viewBox } = this.insideOf(element, area);
    const box =
      area.width > 0 && area.height > 0 && !hasNoArea(element)
        ? this.boxIn(elementsIn(element), style, viewBox)
        : undefined;

    return box && matrix.applyToBox(box);
  }

  /** @param areaIn How large something with a size of its own is, if this is a copy of it */
  private boxIn(
    elements: readonly XmlElement[],
    parent: Style,
    viewport: Viewport,
    areaIn?: (style: Style) => Box,
  ): Box | undefined {
    let around: Box | undefined;

    for (const element of elements) {
      const style = this.svg.styles.of(element, parent);
      // A symbol is only drawn where it is used
      const isHidden =
        style.choice("display", "none") !== undefined || (element.name === "symbol" && !areaIn);
      const box = isHidden
        ? undefined
        : areaIn && hasSize(element)
          ? this.boxInside(element, style, areaIn(style))
          : this.boxOf(element, style, viewport);
      const placed = box && this.matrixOf(element, style, viewport)?.applyToBox(box);

      around = placed && around ? union(around, placed) : (placed ?? around);
    }

    return around;
  }
}

/** Whether something has a coordinate system of its own, and a copy of it a size */
const hasSize = ({ name }: XmlElement): boolean => name === "symbol" || name === "svg";

/** How large a copy of something with a size is. What the `<use>` says counts more. */
function areaOfCopy(
  use: { element: XmlElement; style: Style },
  target: XmlElement,
  own: Style,
  viewport: Viewport,
): Box {
  const { width, height } = areaOf(use.element, use.style.context(viewport));
  const area = areaOf(target, own.context(viewport), sizeOf(viewport));

  return { ...area, width: width || area.width, height: height || area.height };
}

const isDrawn = ({ name }: XmlElement): boolean =>
  SHAPES.has(name) || CONTAINERS.has(name) || name === "text" || name === "image";

/** HTML in the file, if there is something in it */
const isHtml = (element: XmlElement): boolean =>
  element.name === "foreignObject" && elementsIn(element).length > 0;

const isVisible = (style: Style): boolean => !style.choice("visibility", "hidden", "collapse");

const sizeOf = ({ width, height }: Viewport): Viewport => ({ width, height });

/** The colors of an area and of the line around it, if both can be drawn at once. */
export const sharedColors = (
  fill: Fill | undefined,
  stroke: Fill | undefined,
  order: readonly PaintStep[],
): { fill: Color; stroke: Color } | undefined =>
  fill &&
  stroke &&
  "color" in fill &&
  "color" in stroke &&
  fill.opacity === 1 &&
  stroke.opacity === 1 &&
  order.indexOf("fill") + 1 === order.indexOf("stroke")
    ? { fill: fill.color, stroke: stroke.color }
    : undefined;

const toBox = ({ x, y, width, height }: Box): Matrix => new Matrix(width, 0, 0, height, x, y);

const STEPS = ["fill", "stroke", "markers"] as const;

export type PaintStep = (typeof STEPS)[number];

/** What to draw first, and what on top of it. Something with mistakes in it does not count. */
export function orderOf(style: Style): PaintStep[] {
  const words = style.get("paint-order")?.trim().split(/\s+/) ?? [];
  const given = words.flatMap(word => STEPS.filter(step => step === word));
  const isKnown = given.length === words.length && new Set(given).size === given.length;

  return [...new Set([...(isKnown ? given : []), ...STEPS])];
}

const middleOf = ({ width, height }: Viewport): [number, number] => [width / 2, height / 2];

function union(a: Box, b: Box): Box {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];

  return {
    ...{ x, y },
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/** Whether a `viewBox` says that there is nothing to see. */
function hasNoArea({ attributes }: XmlElement): boolean {
  const numbers = numbersOf(attributes.get("viewBox"));

  return numbers.length === 4 && (numbers[2] === 0 || numbers[3] === 0);
}

/** Whether we have what an element asks for (https://www.w3.org/TR/SVG2/struct.html#ConditionalProcessing). */
export const isForUs = ({ attributes }: XmlElement): boolean =>
  !attributes.get("requiredExtensions") &&
  (attributes.get("systemLanguage") ?? "en").split(",").some(name => /^\s*en\b/.test(name));

/** Where the point of a marker is that lies on the line */
function referenceOf(
  text: string | undefined,
  start: number,
  size: number,
  context: LengthContext,
  side: "width" | "height",
): number {
  const share = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 }[text ?? ""];

  return share === undefined ? (lengthOf(text, context, side) ?? 0) : start + size * share;
}

/** Several outlines as one, if that means the same. */
function joined(
  outlines: ReadonlyArray<{ outline: Outline; isEvenOdd: boolean }>,
  matrix: Matrix,
): Cut | undefined {
  // Each is compared with all others
  if (outlines.length > 100) {
    return undefined;
  }

  const [{ isEvenOdd }] = outlines;
  const boxes = outlines.map(({ outline }) => outline.box);
  const placed = outlines.map(({ outline }) => outline.transform(matrix));
  // Where they lie on each other, one could cut a hole into another
  const isSimple = outlines.every(
    (item, i) =>
      item.isEvenOdd === isEvenOdd &&
      boxes.slice(0, i).every(box => !box || !boxes[i] || !overlap(box, boxes[i])),
  );

  return isSimple && placed.every(({ isUsable }) => isUsable)
    ? {
        clip: placed.join(""),
        clipRule: isEvenOdd ? "evenodd" : "nonzero",
      }
    : undefined;
}

const overlap = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
