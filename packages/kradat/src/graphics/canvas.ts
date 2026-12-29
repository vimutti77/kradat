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
import { checkPattern, isPattern, type Pattern, patternDict } from "./pattern";
import { setStroke } from "./stroke";
import type { DrawingKind, PdfTag, TaggedContent, TaggedOptions } from "./tags";
import { layoutText, type TextContent, type TextLayout, type TextOptions } from "./text-layout";

/** What all drawings have in common. */
export interface DrawOptions extends TaggedOptions {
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
  /** The color of the area, colors that go over into others, or a drawing that is repeated */
  fill?: Color | Gradient | Pattern;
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
  /**
   * Whether a `blend` in it mixes only with what is in the group, and not with what is behind it,
   * as with `isolation` in CSS
   */
  isolate?: boolean;
  /** The layer that it belongs to */
  layer?: { readonly ref: PdfRef };
}

/** Content that is being written, and what it refers to */
export interface DrawingTarget {
  out: ContentWriter;
  resources: Resources;
  /** From the units of the canvas to those that the content starts with */
  start: Matrix;
  /** Marks what has a tag. Not in documents without tags, and not in what is drawn often, such as stamps */
  marks?: TaggedContent;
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
  /** Where a group draws to, what its units are, what can be seen of the canvas in it, and which tag it has */
  private group:
    | { target: DrawingTarget; matrix: Matrix; area: Box | undefined; tag: PdfTag | undefined }
    | undefined;

  constructor(
    /** @internal */
    readonly context: DrawingContext,
  ) {}

  /** @internal Where drawings go that are in no group. */
  protected abstract target(): DrawingTarget;

  /** Measure text without drawing it, as with `pdf.layoutText()`. */
  layoutText(content: TextContent, options: TextOptions = {}): TextLayout {
    return layoutText(content, options, this.context);
  }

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

    this.context.accept(layout);
    this.context.changed(this.context.fonts);
    this.paint("text", options, target => {
      drawLayout(target, this.context.fonts, layout, x, top);

      const left = Math.min(0, ...layout.lines.map(line => line.x));

      return { x: x + left, y: top, width: layout.width, height: layout.height };
    });

    return layout;
  }

  drawRectangle({ x, y, width, height, radius, ...options }: RectangleOptions): void {
    this.paint("shape", { x, y, ...options }, (target, turn) =>
      this.drawShape(target, options, path => path.rectangle(x, y, width, height, radius), turn),
    );
  }

  /** Draw a circle or an ellipse around `x` and `y`. */
  drawEllipse({ x, y, radius, radiusX, radiusY, ...options }: EllipseOptions): void {
    const [rx, ry] = [radiusX ?? radius, radiusY ?? radius];

    if (rx === undefined || ry === undefined) {
      throw new PdfError("invalid-use", "An ellipse needs a radius, or both radiusX and radiusY");
    }

    this.paint("shape", { x, y, ...options }, (target, turn) =>
      this.drawShape(target, options, path => path.ellipse(x, y, rx, ry), turn),
    );
  }

  drawLine({ from, to, ...options }: LineOptions): void {
    this.paint("shape", options, ({ out }) => {
      setStroke(out, { stroke: "#000", ...options });

      const { box } = new PathWriter(out).move(from.x, from.y).line(to.x, to.y);

      out.op("S");

      return grow(box, options.strokeWidth);
    });
  }

  /** Draw the path of an SVG, such as `M 0 0 L 10 0 L 5 8 Z`. */
  drawPath(path: string, options: PathOptions = {}): void {
    const { x = 0, y = 0, scale = 1 } = options;

    this.paint("shape", { ...options, x, y }, (target, turn) => {
      const place = Matrix.scale(scale).then(Matrix.translate(x, y));

      if (x !== 0 || y !== 0 || scale !== 1) {
        target.out.transform(place);
      }

      return place.applyToBox(
        this.drawShape(target, options, writer => writer.svg(path), place.then(turn)),
      );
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
    const { clip, clipRule, mask, isolate = false, layer } = options;
    const matrix = (transform ?? Matrix.identity)
      .then(Matrix.scale(scale))
      .then(Matrix.rotate(rotate))
      .then(Matrix.translate(x, y));
    const above = this.group;
    const target = this.current;
    const { out, resources } = target;
    const inner = matrix.then(above?.matrix ?? Matrix.identity);
    const tag = this.tagFor("group", target, options);
    // It is mixed as a whole, not each part of it with the ones below
    const isMixed =
      isolate || (opacity ?? 1) !== 1 || (blend ?? "normal") !== "normal" || mask !== undefined;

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

    const inside = isMixed ? { ...newTarget(inner), marks: target.marks?.inside() } : target;
    const area = above?.area;

    this.group = { target: inside, matrix: inner, area, tag };

    try {
      draw(this);

      if (isMixed) {
        const shown = mask && newTarget(inner);

        if (shown) {
          this.group = { target: shown, matrix: inner, area, tag: undefined };
          mask(this);
        }

        this.setState(target, {
          opacity,
          blend,
          // Its colors have to be in one color space (11.4.7)
          mask: shown && this.addGroup(shown, inner, { CS: PdfName.of("DeviceRGB") }),
        });
        out.op(
          "Do",
          `/${resources.nameOf("XObject", this.addGroup(inside, inner, isolate ? { I: true } : {}))}`,
        );
      }
    } catch (error) {
      if (isMixed) {
        inside.marks?.discard();
      }

      throw error;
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

    const shown = fit === "cover" ? { x, y, width, height } : box;

    this.checkObject(object.ref);
    this.paint("picture", placement, ({ out, resources }) => {
      if (fit === "cover") {
        out.op("re", x, y, width, height).op("W").op("n");
      }

      out.transform(object.toUnit.then(new Matrix(box.width, 0, 0, box.height, box.x, box.y)));
      out.op("Do", `/${resources.nameOf("XObject", object.ref)}`);

      return shown;
    });

    return shown;
  }

  private get current(): DrawingTarget {
    return this.group?.target ?? this.target();
  }

  /** Draw something that leaves the state as it was. The function gives the box that it is in. */
  private paint(
    kind: DrawingKind,
    options: DrawOptions & Partial<Point>,
    draw: (target: DrawingTarget, turn: Matrix) => Box,
  ): void {
    const { x = 0, y = 0, rotate = 0 } = options;
    const { current } = this;
    const { marks, resources } = current;
    const turn = Matrix.translate(-x, -y).then(Matrix.rotate(rotate)).then(Matrix.translate(x, y));
    // What goes in front of a drawing with a tag says where it is, so that is written apart
    const out = marks ? new ContentWriter() : current.out;
    const { length } = out;
    const target = { out, resources, start: current.start };
    let box: Box;

    try {
      out.op("q");
      this.setState(target, options);

      if (rotate !== 0) {
        out.transform(turn);
      }

      box = draw(target, turn);
      out.op("Q");
    } catch (error) {
      // Half a drawing would change how the next ones look
      out.cut(length);
      throw error;
    }

    if (marks) {
      const matrix = turn.then(this.group?.matrix ?? Matrix.identity);

      marks.begin(current.out, this.tagFor(kind, current, options), matrix.applyToBox(box));
      current.out.raw(out.bytes).op("EMC");
    }
  }

  /** The tag for a drawing. Undefined for decoration, which includes all that is in it. */
  private tagFor(
    kind: DrawingKind,
    { marks }: DrawingTarget,
    options: TaggedOptions,
  ): PdfTag | undefined {
    const above = this.group ? this.group.tag : this.context.tags?.root;

    return marks && above?.tagFor(options, kind);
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
    { out, resources, marks }: DrawingTarget,
    matrix: Matrix,
    more: Record<string, PdfName | boolean> = {},
  ): PdfRef {
    const { width, height } = this;
    const box = matrix.inverse?.applyToBox(this.group?.area ?? { x: 0, y: 0, width, height });
    const dict = new PdfDict({
      Type: PdfName.of("XObject"),
      Subtype: PdfName.of("Form"),
      BBox: box ? [box.x, box.y, box.x + box.width, box.y + box.height] : [0, 0, 0, 0],
      Group: new PdfDict({ S: PdfName.of("Transparency"), ...more }),
      Resources: resources.dict,
    });

    const ref = this.context.objects.add(new PdfStream(dict, out.bytes));

    marks?.finish(ref, dict);

    return ref;
  }

  /**
   * Draw the area and the line of an outline (8.5.3). Gives the box that it is in.
   *
   * @param place From the units of the outline to those of the group
   */
  private drawShape(
    target: DrawingTarget,
    options: ShapeOptions & { fillRule?: "nonzero" | "evenodd" },
    outline: (path: PathWriter) => void,
    place: Matrix,
  ): Box {
    const { out, resources } = target;
    const { stroke, fillRule } = options;
    const evenOdd = fillRule === "evenodd" ? "*" : "";
    let { fill = stroke ? undefined : "#000" } = options;

    if (fill && (isPattern(fill) || isGradient(fill))) {
      const path = new PathWriter(out);

      // Gradients fill everything, so they need a frame (8.7.4.2)
      out.op("q");
      outline(path);
      out.op(`W${evenOdd}`).op("n");

      const { box } = path;

      if (isPattern(fill)) {
        const pattern = this.addPattern(fill, target, Matrix.translate(box.x, box.y).then(place));

        out
          .op("cs", "/Pattern")
          .op("scn", `/${resources.nameOf("Pattern", pattern)}`)
          .op("re", box.x, box.y, box.width, box.height)
          .op("f");
      } else {
        const name = resources.nameOf("Shading", this.context.gradients.get(fill));

        out.transform(gradientMatrix(fill, box)).op("sh", `/${name}`);
      }

      out.op("Q");

      if (!stroke) {
        return box;
      }

      fill = undefined;
    }

    if (fill) {
      out.color(fill, "fill");
    }

    if (stroke) {
      setStroke(out, options);
    }

    const path = new PathWriter(out);

    outline(path);
    out.op(fill && stroke ? `B${evenOdd}` : fill ? `f${evenOdd}` : "S");

    return stroke ? grow(path.box, options.strokeWidth) : path.box;
  }

  /** @param corner From the units of the tile to those of the group, if it starts at the corner */
  private addPattern(pattern: Pattern, { start }: DrawingTarget, corner: Matrix): PdfRef {
    const { tile, width, height, x = 0, y = 0 } = pattern;
    const above = this.group;
    const matrix = Matrix.translate(x, y)
      .then(corner)
      .then(above?.matrix ?? Matrix.identity);
    const target = newTarget(matrix);

    checkPattern(pattern);
    // One of them stands for all the others, also if it is outside of the page itself
    this.group = {
      ...{ target, matrix, tag: undefined },
      area: matrix.applyToBox({ x: 0, y: 0, width, height }),
    };

    try {
      tile(this);
    } finally {
      this.group = above;
    }

    const dict = patternDict(pattern, matrix.then(start), target.resources.dict);

    return this.context.objects.add(new PdfStream(dict, target.out.bytes));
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

/** @param matrix From the units that it starts with to those of the canvas */
const newTarget = (matrix: Matrix): DrawingTarget => ({
  out: new ContentWriter(),
  resources: new Resources(new PdfDict()),
  // Without an inverse, nothing in it can be seen
  start: matrix.inverse ?? Matrix.identity,
});

const isLayout = (content: TextContent | TextLayout): content is TextLayout =>
  typeof content === "object" && "lines" in content;

/** The box with the half of a line around it that is outside. */
const grow = ({ x, y, width, height }: Box, line = 1): Box => ({
  x: x - line / 2,
  y: y - line / 2,
  width: width + line,
  height: height + line,
});
