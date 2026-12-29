import { PdfError } from "../syntax/errors";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import type { Color } from "./color";
import { type BlendMode, ContentWriter, type DrawingState, Resources } from "./content";
import type { DrawingContext } from "./context";
import { drawLayout } from "./draw-text";
import { type Gradient, gradientMatrix, isGradient } from "./gradient";
import { PdfImage } from "./image";
import { type Box, Matrix, type Point } from "./matrix";
import { PathWriter } from "./path";
import { layoutText, type TextContent, type TextLayout, type TextOptions } from "./text-layout";

/** What all drawings have in common. */
export interface DrawOptions {
  /** From 0 for invisible to 1 */
  opacity?: number;
  /** How colors mix with what is behind them, as in CSS */
  blend?: BlendMode;
  /** Degrees to turn it by, clockwise, around its `x` and `y` */
  rotate?: number;
}

export interface StrokeOptions {
  /** The color of the line */
  stroke?: Color;
  /** Defaults to 1 */
  strokeWidth?: number;
  /** Lengths of dashes and of the gaps between them, in turns */
  dash?: readonly number[];
  /** How far into the dashes the line starts */
  dashOffset?: number;
  /** How lines end. Defaults to `butt` */
  cap?: "butt" | "round" | "square";
  /** How lines meet. Defaults to `miter` */
  join?: "miter" | "round" | "bevel";
  /**
   * How long the tip of a `miter` can be, as a multiple of the width. Longer ones are cut off, as
   * with `bevel`. Defaults to 10
   */
  miterLimit?: number;
}

/** Without a color for the area or for the line, the area is black, as in SVG. */
export interface ShapeOptions extends DrawOptions, StrokeOptions {
  /** The color of the area, or colors that go over into others */
  fill?: Color | Gradient;
}

export interface RectangleOptions extends Box, ShapeOptions {
  /** For round corners */
  radius?: number;
}

export interface EllipseOptions extends Point, ShapeOptions {
  /** For a circle. `x` and `y` are its middle */
  radius?: number;
  radiusX?: number;
  radiusY?: number;
}

export interface LineOptions extends Omit<DrawOptions, "rotate">, StrokeOptions {
  from: Point;
  to: Point;
}

export interface PathOptions extends Partial<Point>, ShapeOptions {
  /** How much larger to draw it. Defaults to 1 */
  scale?: number;
  /** What is inside where outlines are in each other, as in SVG. Defaults to `nonzero` */
  fillRule?: "nonzero" | "evenodd";
}

export interface TextPlacement extends DrawOptions, Point {
  /**
   * Whether `y` is where the letters of the first line stand. Otherwise it is the top of the
   * text.
   */
  baseline?: boolean;
}

/** Where to put an image. */
export interface Placement extends DrawOptions, Point {
  /** With only one of `width` and `height`, the other one follows from the proportions */
  width?: number;
  height?: number;
  /**
   * What to do if `width` and `height` have other proportions: keep all of it inside and in the
   * middle, fill all the space and cut what stands out, or distort it. Defaults to `contain`.
   */
  fit?: "contain" | "cover" | "stretch";
}

export interface GroupOptions extends DrawOptions, Partial<Point> {
  /** How much larger to draw everything */
  scale?: number;
  /** Any other transformation. It comes before the other ones */
  transform?: Matrix;
  /** Leave out what is outside of a box, or of the path of an SVG. In the units of the group */
  clip?: (Box & { radius?: number }) | string;
  /** What is inside where outlines of `clip` are in each other. Defaults to `nonzero` */
  clipRule?: "nonzero" | "evenodd";
  /**
   * Draws what can be seen, in the units of the group: all of it where this is white, less where
   * it is gray, and nothing where it is black or empty
   */
  mask?: (canvas: Canvas) => void;
  /** The layer that it belongs to */
  layer?: { readonly ref: PdfRef };
}

/** Content that is being written, and what it refers to */
export interface DrawingTarget {
  out: ContentWriter;
  resources: Resources;
}

/** An object that can be drawn at any size */
export interface Drawable {
  readonly ref: PdfRef;
  readonly width: number;
  readonly height: number;
  /** @internal From its own units to a box that is 1 wide and 1 high */
  readonly toUnit: Matrix;
}

/**
 * Something to draw on. Positions count from the top left corner, with y going down, in points
 * of 1/72 inch.
 */
export abstract class Canvas {
  abstract readonly width: number;
  abstract readonly height: number;
  /** Where a group draws to, and what its units are */
  private group: { target: DrawingTarget; matrix: Matrix } | undefined;

  constructor(
    /** @internal */
    readonly context: DrawingContext,
  ) {}

  /** @internal Where drawings go that are in no group. */
  protected abstract target(): DrawingTarget;

  /**
   * Draw text. Lines end at line breaks, and where they are wider than `width`, if that is
   * given. What does not fit into `height` is in `rest` of the result.
   */
  drawText(content: TextContent, options: TextPlacement & TextOptions): TextLayout;
  /** Draw text that is laid out already. */
  drawText(layout: TextLayout, options: TextPlacement): TextLayout;
  drawText(content: TextContent | TextLayout, options: TextPlacement & TextOptions): TextLayout {
    const layout = isLayout(content) ? content : layoutText(content, options, this.context);
    const { x, y, baseline } = options;
    const top = baseline ? y - (layout.lines[0]?.baseline ?? 0) : y;

    this.context.tell(layout.missing);
    this.context.changed(this.context.fonts);
    this.paint(options, target => drawLayout(target, this.context.fonts, layout, x, top));

    return layout;
  }

  drawRectangle({ x, y, width, height, radius, ...options }: RectangleOptions): void {
    this.paint({ x, y, ...options }, target => {
      drawShape(target, this.context, options, path => path.rectangle(x, y, width, height, radius));
    });
  }

  /** Draw a circle or an ellipse around `x` and `y`. */
  drawEllipse({ x, y, radius, radiusX, radiusY, ...options }: EllipseOptions): void {
    const [rx, ry] = [radiusX ?? radius, radiusY ?? radius];

    if (rx === undefined || ry === undefined) {
      throw new PdfError("invalid-use", "An ellipse needs a radius, or both radiusX and radiusY");
    }

    this.paint({ x, y, ...options }, target => {
      drawShape(target, this.context, options, path => path.ellipse(x, y, rx, ry));
    });
  }

  drawLine({ from, to, ...options }: LineOptions): void {
    this.paint(options, ({ out }) => {
      setStroke(out, { stroke: "#000", ...options });
      new PathWriter(out).move(from.x, from.y).line(to.x, to.y);
      out.op("S");
    });
  }

  /** Draw the path of an SVG, such as `M 0 0 L 10 0 L 5 8 Z`. */
  drawPath(path: string, options: PathOptions = {}): void {
    const { x = 0, y = 0, scale = 1 } = options;

    this.paint({ ...options, x, y }, target => {
      if (x !== 0 || y !== 0 || scale !== 1) {
        target.out.transform(Matrix.scale(scale).then(Matrix.translate(x, y)));
      }

      drawShape(target, this.context, options, writer => writer.svg(path));
    });
  }

  /**
   * Draw an image: the bytes of a JPEG or PNG file, or what `PdfImage.load()` gives. Without a
   * size, each pixel is a point wide. Gives the box that the image takes.
   */
  drawImage(image: PdfImage | Uint8Array | ArrayBuffer, placement: Placement): Box {
    const loaded = image instanceof PdfImage ? image : PdfImage.load(image, this.context.plugins);
    const { width, height } = loaded;

    return this.drawObject(
      { ref: this.context.images.get(loaded), width, height, toUnit: loaded.toUnit },
      placement,
    );
  }

  /** Draw a stamp of this document. Gives the box that it takes. */
  drawStamp(stamp: Drawable, placement: Placement): Box {
    return this.drawObject(stamp, placement);
  }

  /** Draw several things with something in common, such as a layer, or a turn. */
  drawGroup(options: GroupOptions, draw: (canvas: this) => void): void {
    const { x = 0, y = 0, rotate = 0, scale = 1, transform, opacity, blend } = options;
    const { clip, clipRule, mask, layer } = options;
    const matrix = (transform ?? Matrix.identity)
      .then(Matrix.scale(scale))
      .then(Matrix.rotate(rotate))
      .then(Matrix.translate(x, y));
    const above = this.group;
    const target = this.current;
    const { out, resources } = target;
    const inner = matrix.then(above?.matrix ?? Matrix.identity);
    // It is mixed as a whole, not each part of it with the ones below
    const isMixed = (opacity ?? 1) !== 1 || (blend ?? "normal") !== "normal" || mask !== undefined;

    if (layer) {
      this.checkObject(layer.ref);
      out.op("BDC", "/OC", `/${resources.nameOf("Properties", layer.ref)}`);
    }

    out.op("q");

    if (matrix.toArray().some((value, i) => value !== Matrix.identity.toArray()[i])) {
      out.transform(matrix);
    }

    if (clip !== undefined) {
      const path = new PathWriter(out);

      if (typeof clip === "string") {
        path.svg(clip);
      } else {
        path.rectangle(clip.x, clip.y, clip.width, clip.height, clip.radius);
      }

      out.op(clipRule === "evenodd" ? "W*" : "W").op("n");
    }

    const inside = isMixed ? newTarget() : target;

    this.group = { target: inside, matrix: inner };

    try {
      draw(this);

      if (isMixed) {
        const shown = mask && newTarget();

        if (shown) {
          this.group = { target: shown, matrix: inner };
          mask(this);
        }

        this.setState(target, {
          opacity,
          blend,
          // Its colors have to be in one color space (11.4.7)
          mask: shown && this.addGroup(shown, inner, { CS: PdfName.of("DeviceRGB") }),
        });
        out.op("Do", `/${resources.nameOf("XObject", this.addGroup(inside, inner))}`);
      }
    } finally {
      this.group = above;
      out.op("Q");

      if (layer) {
        out.op("EMC");
      }
    }
  }

  /** @internal Draw an object, and give the box that it takes. */
  protected drawObject(object: Drawable, placement: Placement): Box {
    const { x, y, fit = "contain" } = placement;
    const ratio = object.width / object.height;
    const { width, height } = sizeFor(object, placement);
    const isWider = ratio > width / height;
    const box =
      fit === "stretch" || width / height === ratio
        ? { x, y, width, height }
        : (fit === "contain") === isWider
          ? { x, y: y + (height - width / ratio) / 2, width, height: width / ratio }
          : { x: x + (width - height * ratio) / 2, y, width: height * ratio, height };

    this.checkObject(object.ref);
    this.paint(placement, ({ out, resources }) => {
      if (fit === "cover") {
        out.op("re", x, y, width, height).op("W").op("n");
      }

      out.transform(object.toUnit.then(new Matrix(box.width, 0, 0, box.height, box.x, box.y)));
      out.op("Do", `/${resources.nameOf("XObject", object.ref)}`);
    });

    return fit === "cover" ? { x, y, width, height } : box;
  }

  private get current(): DrawingTarget {
    return this.group?.target ?? this.target();
  }

  /** Draw something that leaves the state as it was. */
  private paint(
    { x = 0, y = 0, rotate = 0, opacity, blend }: DrawOptions & Partial<Point>,
    draw: (target: DrawingTarget) => void,
  ): void {
    const { current } = this;
    const { out } = current;
    const { length } = out;

    try {
      out.op("q");
      this.setState(current, { opacity, blend });

      if (rotate !== 0) {
        out.transform(
          Matrix.translate(-x, -y).then(Matrix.rotate(rotate)).then(Matrix.translate(x, y)),
        );
      }

      draw(current);
      out.op("Q");
    } catch (error) {
      // Half a drawing would change how the next ones look
      out.cut(length);
      throw error;
    }
  }

  private setState({ out, resources }: DrawingTarget, state: DrawingState): void {
    const { opacity, blend, mask } = state;

    if (opacity !== undefined && !(opacity >= 0 && opacity <= 1)) {
      throw new PdfError("invalid-use", `The opacity goes from 0 to 1, not ${opacity}`);
    }

    if ((opacity ?? 1) !== 1 || (blend ?? "normal") !== "normal" || mask) {
      const ref = this.context.states.get(state);

      out.op("gs", `/${resources.nameOf("ExtGState", ref)}`);
    }
  }

  /** Make an object of what a group drew (11.6.6). */
  private addGroup(
    { out, resources }: DrawingTarget,
    matrix: Matrix,
    more: Record<string, PdfName> = {},
  ): PdfRef {
    const { width, height } = this;
    const box = matrix.inverse?.applyToBox({ x: 0, y: 0, width, height });
    const dict = new PdfDict({
      Type: PdfName.of("XObject"),
      Subtype: PdfName.of("Form"),
      BBox: box ? [box.x, box.y, box.x + box.width, box.y + box.height] : [0, 0, 0, 0],
      Group: new PdfDict({ S: PdfName.of("Transparency"), ...more }),
      Resources: resources.dict,
    });

    return this.context.objects.add(new PdfStream(dict, out.bytes));
  }

  private checkObject(ref: PdfRef): void {
    if (ref.document !== this.context.objects) {
      throw new PdfError("foreign-object", "This belongs to another document");
    }
  }
}

/** The size that a placement gives to something. */
export function sizeFor(
  object: { width: number; height: number },
  placement: { width?: number; height?: number },
): { width: number; height: number } {
  const ratio = object.width / object.height;
  const width = placement.width ?? (placement.height ?? object.height) * ratio;

  return { width, height: placement.height ?? width / ratio };
}

const newTarget = (): DrawingTarget => ({
  out: new ContentWriter(),
  resources: new Resources(new PdfDict()),
});

const isLayout = (content: TextContent | TextLayout): content is TextLayout =>
  typeof content === "object" && "lines" in content;

const CAPS = { butt: 0, round: 1, square: 2 };
const JOINS = { miter: 0, round: 1, bevel: 2 };

function setStroke(out: ContentWriter, options: StrokeOptions): void {
  const { stroke, strokeWidth = 1, dash, dashOffset = 0 } = options;
  const { cap = "butt", join = "miter", miterLimit } = options;

  if (stroke) {
    out.color(stroke, "stroke");
  }

  if (!(strokeWidth >= 0)) {
    throw new PdfError("invalid-use", `A line cannot be ${strokeWidth} wide`);
  }

  if (strokeWidth !== 1) {
    out.op("w", strokeWidth);
  }

  if (cap !== "butt") {
    out.op("J", CAPS[cap]);
  }

  if (join !== "miter") {
    out.op("j", JOINS[join]);
  }

  if (miterLimit !== undefined) {
    if (!(miterLimit >= 1)) {
      throw new PdfError("invalid-use", `The limit of a miter is 1 or more, not ${miterLimit}`);
    }

    out.op("M", miterLimit);
  }

  if (dash?.length) {
    if (dash.some(length => !(length >= 0)) || dash.every(length => length === 0)) {
      throw new PdfError("invalid-use", `Not lengths of dashes: ${dash.join(", ")}`);
    }

    out.value([...dash]).op("d", dashOffset);
  }
}

/** Draw the area and the line of an outline (8.5.3). */
function drawShape(
  { out, resources }: DrawingTarget,
  { gradients }: DrawingContext,
  options: ShapeOptions & { fillRule?: "nonzero" | "evenodd" },
  outline: (path: PathWriter) => void,
): void {
  const { stroke, fillRule } = options;
  const evenOdd = fillRule === "evenodd" ? "*" : "";
  let { fill = stroke ? undefined : "#000" } = options;

  if (fill && isGradient(fill)) {
    const path = new PathWriter(out);
    const name = resources.nameOf("Shading", gradients.get(fill));

    // Gradients fill everything, so they need a frame (8.7.4.2)
    out.op("q");
    outline(path);
    out.op(`W${evenOdd}`).op("n");
    out.transform(gradientMatrix(fill, path.box)).op("sh", `/${name}`).op("Q");

    if (!stroke) {
      return;
    }

    fill = undefined;
  }

  if (fill) {
    out.color(fill, "fill");
  }

  if (stroke) {
    setStroke(out, options);
  }

  outline(new PathWriter(out));
  out.op(fill && stroke ? `B${evenOdd}` : fill ? `f${evenOdd}` : "S");
}
