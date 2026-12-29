import { PdfError } from "../syntax/errors";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import type { Color } from "./color";
import { type BlendMode, ContentWriter, type DrawingState, Resources } from "./content";
import type { DrawingContext } from "./context";
import { drawLayout, gradientBoxes, linksOf, partsOf, type TextLink } from "./draw-text";
import { type Gradient, isGradient, PlacedGradient } from "./gradient";
import { PdfImage } from "./image";
import { type Box, boxAround, Matrix, type Point } from "./matrix";
import { PathWriter } from "./path";
import { isPattern, type Pattern, patternDict } from "./pattern";
import { setColor, setStroke } from "./stroke";
import { type DrawingKind, PdfTag, type TaggedContent, type TaggedOptions } from "./tags";
import { layoutText, type TextContent, type TextLayout, type TextOptions } from "./text-layout";

/** What all drawings have in common. */
export interface DrawOptions extends TaggedOptions {
  /** From 0 for invisible to 1. Defaults to 1 */
  opacity?: number;
  /** How colors mix with what is behind them, as in CSS. Defaults to `normal` */
  blend?: BlendMode;
  /** Degrees to turn it by, clockwise, around its `x` and `y`. Defaults to 0 */
  rotate?: number;
}

/** How a line looks. */
export interface StrokeOptions {
  /**
   * The color of the line, or colors that go over into others. Without it, `drawLine()` draws a
   * black one, and shapes have none
   */
  stroke?: Color | Gradient;
  /** How wide the line is, in points. Defaults to 1 */
  strokeWidth?: number;
  /**
   * Lengths of dashes and of the gaps between them, in turns, such as `[4, 2]`. Without it, the
   * line has no gaps
   */
  dash?: readonly number[];
  /** How far into the dashes the line starts. Defaults to 0 */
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
  /**
   * The color of the area, colors that go over into others, or a drawing that is repeated. Without
   * it, the area is black, or empty if there is a `stroke`
   */
  fill?: Color | Gradient | Pattern;
}

export interface RectangleOptions extends Box, ShapeOptions {
  /** How round the corners are, in points. Defaults to 0 */
  radius?: number;
}

export interface EllipseOptions extends Point, ShapeOptions {
  /** For a circle. `x` and `y` are its middle. An ellipse has `radiusX` and `radiusY` instead */
  radius?: number;
  /** Half of the width. Defaults to `radius` */
  radiusX?: number;
  /** Half of the height. Defaults to `radius` */
  radiusY?: number;
}

export interface LineOptions extends Omit<DrawOptions, "rotate">, StrokeOptions {
  /** Where the line starts */
  from: Point;
  /** Where the line ends */
  to: Point;
}

export interface PathOptions extends ShapeOptions {
  /** Where the 0 of the path is, from the left edge. Defaults to 0 */
  x?: number;
  /** Where the 0 of the path is, from the top edge. Defaults to 0 */
  y?: number;
  /** How much larger to draw it. Defaults to 1 */
  scale?: number;
  /** What is inside where outlines are in each other, as in SVG. Defaults to `nonzero` */
  fillRule?: "nonzero" | "evenodd";
}

export interface TextPlacement extends DrawOptions, Point {
  /**
   * Whether `y` is where the letters of the first line stand, instead of the top of the text.
   * Defaults to false
   */
  baseline?: boolean;
}

/** Where to put an image. */
export interface Placement extends DrawOptions, Point {
  /**
   * In points. Without it, it follows from `height` and the proportions. Without both, it has its
   * own size, which is one point for each pixel of an image
   */
  width?: number;
  /** In points. Without it, it follows from `width` and the proportions */
  height?: number;
  /**
   * What to do if `width` and `height` have other proportions: keep all of it inside and in the
   * middle, fill all the space and cut what stands out, or distort it. Defaults to `contain`.
   */
  fit?: "contain" | "cover" | "stretch";
}

export interface GroupOptions extends DrawOptions {
  /** Where positions in the group count from, as seen from the left edge. Defaults to 0 */
  x?: number;
  /** Where positions in the group count from, as seen from the top edge. Defaults to 0 */
  y?: number;
  /** How much larger to draw everything. Defaults to 1 */
  scale?: number;
  /** Any other transformation, which comes before the other ones. Without it, there is none */
  transform?: Matrix;
  /**
   * Leave out what is outside of a box, or of the path of an SVG. In the units of the group.
   * Without it, all of it is drawn
   */
  clip?: (Box & { radius?: number }) | string;
  /** What is inside where outlines of `clip` are in each other. Defaults to `nonzero` */
  clipRule?: "nonzero" | "evenodd";
  /**
   * Draws what can be seen, in the units of the group: all of it where this is white, less where
   * it is gray, and nothing where it is black or empty. Without it, all of the group can be seen
   */
  mask?: (canvas: Canvas) => void;
  /**
   * Whether a `blend` in it mixes only with what is in the group, and not with what is behind it,
   * as with `isolation` in CSS. Defaults to false
   */
  isolate?: boolean;
  /** The layer that it belongs to, from `pdf.layers`. Without it, it can always be seen */
  layer?: { readonly ref: PdfRef };
}

/** Content that is being written, and what it refers to */
export interface DrawingTarget {
  out: ContentWriter;
  resources: Resources;
  /** From the units of what is drawn now to those that the content starts with */
  matrix: Matrix;
  /** Marks what has a tag. Not in documents without tags, and not in stamps: those are drawn often */
  marks?: TaggedContent;
}

/** A link of a text. In PDF files, it is no part of the drawing, but lies on top of the page */
export interface PlacedLink extends TextLink {
  /** From the units of the text to those of the canvas */
  matrix: Matrix;
  /** The layers that the text is in. The link is only there if all of them are visible */
  layers: readonly PdfRef[];
  tag?: PdfTag;
}

/** An object that can be drawn at any size */
export interface Drawable {
  readonly ref: PdfRef;
  readonly width: number;
  readonly height: number;
  /** @internal From its own units to a box that is 1 wide and 1 high */
  readonly toUnit: Matrix;
  /** @internal Tell about each link in it, also about those that are added later */
  forEachLink?(place: (link: PlacedLink) => void): void;
}

/** What is drawn together */
interface Group {
  target: DrawingTarget;
  /** From its units to those of the canvas */
  matrix: Matrix;
  tag: PdfTag | undefined;
  layers: readonly PdfRef[];
  /** Links to add when it is complete. Undefined if each drawing in it is there at once */
  links: PlacedLink[] | undefined;
  /** What can be seen of the canvas in it. Undefined for all of it */
  area: Box | undefined;
}

/**
 * Something to draw on. Positions count from the top left corner, with y going down, in points
 * of 1/72 inch.
 */
export abstract class Canvas {
  /** In points */
  abstract readonly width: number;
  /** In points */
  abstract readonly height: number;
  private group: Group | undefined;

  constructor(
    /** @internal */
    readonly context: DrawingContext,
  ) {}

  /** @internal Where drawings go that are in no group. */
  protected abstract target(): DrawingTarget;

  /** @internal Add a link for a text that is on it now. */
  abstract addTextLink(link: PlacedLink): void;

  /** Measure text without drawing it, as with `pdf.layoutText()`. */
  layoutText(content: TextContent, options: TextOptions = {}): TextLayout {
    return layoutText(content, options, this.context);
  }

  /**
   * Draw text. Lines end at line breaks, and where they are wider than `width`, if that is given.
   * What does not fit into `height` is in `rest` of the result.
   */
  drawText(content: TextContent, options: TextPlacement & TextOptions): TextLayout;
  /**
   * Draw text that is laid out already.
   *
   * @param layout What `pdf.layoutText()` has given
   */
  drawText(layout: TextLayout, options: TextPlacement): TextLayout;
  drawText(content: TextContent | TextLayout, options: TextPlacement & TextOptions): TextLayout {
    const layout = isLayout(content) ? content : layoutText(content, options, this.context);
    const { x, y, baseline } = options;
    const top = baseline ? y - (layout.lines[0]?.baseline ?? 0) : y;

    this.context.accept(layout);
    this.context.changed(this.context.fonts);

    const links = linksOf(layout, x, top);

    // Before anything is drawn, so that nothing is left of it if there is an error
    for (const { link } of links) {
      if ("page" in link) {
        this.checkObject(link.page.ref);
      }
    }

    const { current } = this;
    const gradients: TextGradients = new Map();

    gradientBoxes(layout, x, top)?.forEach((box, gradient) =>
      gradients.set(gradient, this.context.gradients.place(gradient, box)),
    );

    if (current.marks && links.length > 0) {
      // Parts with a link have a tag of their own, inside of that of the text (14.8.4.4.2)
      const tag = this.tagFor("text", current, options);

      for (const { link, layout: part } of partsOf(layout)) {
        const inside = link && tag?.name !== "Link" ? tag?.add("Link") : tag;

        this.paintText(
          part,
          { ...options, alt: undefined, tag: inside ?? "Artifact" },
          top,
          gradients,
        );
      }
    } else {
      this.paintText(layout, options, top, gradients);
    }

    return layout;
  }

  private paintText(
    layout: TextLayout,
    options: TextPlacement,
    top: number,
    gradients: TextGradients,
  ): void {
    const { x, tag } = options;
    const { context } = this;

    // Without colors, it can still be read
    const placed = (color: Color | Gradient = "#000") =>
      (isGradient(color) ? gradients.get(color) : color) ?? "#000";

    const matrix = this.paint("text", options, target => {
      drawLayout(target, context.fonts, layout, x, top, {
        color: color => setColor(target, context.gradients, placed(color), "fill"),
        outline: line => setStroke(target, context.gradients, line, placed(line.stroke)),
      });

      const left = Math.min(0, ...layout.lines.map(line => line.x));

      return { x: x + left, y: top, width: layout.width, height: layout.height };
    });

    for (const link of linksOf(layout, x, top)) {
      this.placeLink({
        ...link,
        matrix,
        layers: this.group?.layers ?? [],
        tag: tag instanceof PdfTag ? tag : undefined,
      });
    }
  }

  /** Add a link, or keep it until the group that it is in is there. */
  private placeLink(link: PlacedLink): void {
    if (this.group?.links) {
      this.group.links.push(link);
    } else {
      this.addTextLink(link);
    }
  }

  /** Draw a rectangle, also one with round corners. */
  drawRectangle({ x, y, width, height, radius, ...options }: RectangleOptions): void {
    this.paint("shape", { x, y, ...options }, target =>
      this.drawShape(target, options, path => path.rectangle(x, y, width, height, radius)),
    );
  }

  /** Draw a circle or an ellipse around `x` and `y`. */
  drawEllipse({ x, y, radius, radiusX, radiusY, ...options }: EllipseOptions): void {
    const [rx, ry] = [radiusX ?? radius, radiusY ?? radius];

    if (rx === undefined || ry === undefined) {
      throw new PdfError("invalid-use", "An ellipse needs a radius, or both radiusX and radiusY");
    }

    this.paint("shape", { x, y, ...options }, target =>
      this.drawShape(target, options, path => path.ellipse(x, y, rx, ry)),
    );
  }

  /** Draw a line from one point to another. */
  drawLine({ from, to, ...options }: LineOptions): void {
    const { gradients } = this.context;
    const { stroke = "#000", strokeWidth } = options;

    this.paint("shape", options, target => {
      const box = grow(boxAround([from, to]), strokeWidth);
      const color = isGradient(stroke) ? gradients.place(stroke, box) : stroke;

      setStroke(target, gradients, options, color ?? "#000");
      new PathWriter(target.out).move(from.x, from.y).line(to.x, to.y);
      target.out.op("S");

      return box;
    });
  }

  /**
   * Draw the path of an SVG, such as `M 0 0 L 10 0 L 5 8 Z`.
   *
   * @param path What the attribute `d` of a `<path>` has
   */
  drawPath(path: string, options: PathOptions = {}): void {
    const { x = 0, y = 0, scale = 1 } = options;

    this.paint("shape", { ...options, x, y }, target => {
      const matrix = Matrix.scale(scale).then(Matrix.translate(x, y));

      if (x !== 0 || y !== 0 || scale !== 1) {
        target.out.transform(matrix);
      }

      const inside = { ...target, matrix: matrix.then(target.matrix) };
      const box = this.drawShape(inside, options, writer => writer.svg(path));

      return matrix.applyToBox(box);
    });
  }

  /**
   * Draw an image. Without a size, each pixel is a point wide. Gives the box that the image takes.
   *
   * @param image The bytes of a JPEG or PNG file, or of another one that a plugin can decode, or
   * what `PdfImage.load()` gives
   */
  drawImage(image: PdfImage | Uint8Array | ArrayBuffer, placement: Placement): Box {
    const loaded = image instanceof PdfImage ? image : PdfImage.load(image, this.context.plugins);
    const { width, height } = loaded;

    return this.drawObject(
      { ref: this.context.images.get(loaded), width, height, toUnit: loaded.toUnit },
      placement,
    );
  }

  /**
   * Draw a stamp of this document. Gives the box that it takes.
   *
   * @param stamp What `pdf.createStamp()` has made
   */
  drawStamp(stamp: Drawable, placement: Placement): Box {
    return this.drawObject(stamp, placement);
  }

  /**
   * Draw several things with something in common, such as a layer, or a turn.
   *
   * @param draw Gets what to draw on. Its positions count from the `x` and `y` of the group
   */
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

    const inside = isMixed
      ? { ...newTarget(), marks: target.marks?.inside() }
      : { ...target, matrix: matrix.then(target.matrix) };

    const links = isMixed ? [] : above?.links;

    this.group = {
      target: inside,
      matrix: inner,
      tag,
      layers: [...(above?.layers ?? []), ...(layer ? [layer.ref] : [])],
      links,
      area: above?.area,
    };

    try {
      draw(this);

      if (isMixed) {
        const shown = mask && newTarget();

        if (shown) {
          this.group = decoration(shown, inner, above?.area);
          mask(this);
        }

        this.setState(target, {
          opacity,
          blend,
          // Its colors have to be in one color space (11.4.7)
          mask: shown && this.addGroup(shown, inner, { CS: PdfName.of("DeviceRGB") }),
        });

        const group = this.addGroup(inside, inner, isolate ? { I: true } : {});

        out.op("Do", `/${resources.nameOf("XObject", group)}`);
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

    if (isMixed) {
      links?.forEach(link => this.placeLink(link));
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

    const matrix = this.paint("picture", placement, ({ out, resources }) => {
      if (fit === "cover") {
        out.op("re", x, y, width, height).op("W").op("n");
      }

      out.transform(object.toUnit.then(new Matrix(box.width, 0, 0, box.height, box.x, box.y)));
      out.op("Do", `/${resources.nameOf("XObject", object.ref)}`);

      return shown;
    });
    const layers = this.group?.layers ?? [];
    const toCanvas = Matrix.scale(box.width / object.width, box.height / object.height)
      .then(Matrix.translate(box.x, box.y))
      .then(matrix);

    object.forEachLink?.(link =>
      this.placeLink({
        ...link,
        matrix: link.matrix.then(toCanvas),
        layers: [...layers, ...link.layers],
      }),
    );

    return shown;
  }

  private get current(): DrawingTarget {
    return this.group?.target ?? this.target();
  }

  /**
   * Draw something that leaves the state as it was. The function gives the box that it is in, and this
   * one what turns its units into those of the canvas.
   */
  private paint(
    kind: DrawingKind,
    options: DrawOptions & Partial<Point>,
    draw: (target: DrawingTarget) => Box,
  ): Matrix {
    const { x = 0, y = 0, rotate = 0 } = options;
    const { current } = this;
    const { marks, resources } = current;
    const turn = Matrix.translate(-x, -y).then(Matrix.rotate(rotate)).then(Matrix.translate(x, y));
    // Most drawings are not turned, so this has to be quick
    const [toCanvas, toContent] = [this.group?.matrix ?? Matrix.identity, current.matrix];
    const matrix = rotate === 0 ? toCanvas : turn.then(toCanvas);
    // What goes in front of a drawing with a tag says where it is, so that is written apart
    const out = marks ? new ContentWriter() : current.out;
    const { length } = out;
    const target = { out, resources, matrix: rotate === 0 ? toContent : turn.then(toContent) };
    let box: Box;

    try {
      out.op("q");
      this.setState(target, options);

      if (rotate !== 0) {
        out.transform(turn);
      }

      box = draw(target);
      out.op("Q");
    } catch (error) {
      // Half a drawing would change how the next ones look
      out.cut(length);
      throw error;
    }

    if (marks) {
      marks.begin(current.out, this.tagFor(kind, current, options), matrix.applyToBox(box));
      current.out.raw(out.bytes).op("EMC");
    }

    return matrix;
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

  private setState(
    { out, resources }: DrawingTarget,
    { opacity, blend, mask }: DrawingState,
  ): void {
    if (opacity !== undefined && !(opacity >= 0 && opacity <= 1)) {
      throw new PdfError("invalid-use", `The opacity goes from 0 to 1, not ${opacity}`);
    }

    if ((opacity ?? 1) !== 1 || (blend ?? "normal") !== "normal" || mask) {
      const ref = this.context.states.get({ opacity, blend, mask });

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

  /** Draw the area and the line of an outline (8.5.3). Gives the box that it is in. */
  private drawShape(
    target: DrawingTarget,
    options: ShapeOptions & { fillRule?: "nonzero" | "evenodd" },
    outline: (path: PathWriter) => void,
  ): Box {
    const { out, resources } = target;
    const { gradients } = this.context;
    const { strokeWidth, fillRule } = options;
    const evenOdd = fillRule === "evenodd" ? "*" : "";
    // Colors come before the outline, and a gradient has to know where that is
    const placeIn = (color: Color | Gradient | undefined, line = 0) =>
      color && isGradient(color) ? gradients.place(color, grow(boxOf(outline), line)) : color;
    const given = options.fill ?? (options.stroke ? undefined : "#000");
    const stroke = placeIn(options.stroke, strokeWidth ?? 1);
    let fill =
      given && isPattern(given)
        ? this.addPattern(given, target.matrix, boxOf(outline))
        : placeIn(given);

    if (fill instanceof PlacedGradient) {
      // A gradient has no edge of its own, so it needs a frame (8.7.4.2)
      const frame = new PathWriter(out.op("q"));

      outline(frame);
      out.op(`W${evenOdd}`).op("n");
      out
        .transform(fill.matrix)
        .op("sh", `/${resources.nameOf("Shading", fill.ref)}`)
        .op("Q");

      if (!stroke) {
        return frame.box;
      }

      fill = undefined;
    }

    if (!fill && !stroke) {
      return boxOf(outline);
    }

    if (fill) {
      setColor(target, gradients, fill, "fill");
    }

    if (stroke) {
      setStroke(target, gradients, options, stroke);
    }

    const path = new PathWriter(out);

    outline(path);
    out.op(fill && stroke ? `B${evenOdd}` : fill ? `f${evenOdd}` : "S");

    return stroke ? grow(path.box, strokeWidth) : path.box;
  }

  /**
   * Draw what a pattern repeats. Undefined if its size makes that impossible.
   *
   * @param toContent From the units of the shape to those that the content around it starts with. The
   *   pattern is in those (8.7.3.1)
   */
  private addPattern(pattern: Pattern, toContent: Matrix, shape: Box): PdfRef | undefined {
    const { tile, width, height, x = 0, y = 0 } = pattern;

    if (!(width > 0 && height > 0)) {
      const message = `A tile cannot be ${width} × ${height} large`;

      this.context.report(new PdfError("invalid-use", message), [message], ". It is left out");

      return undefined;
    }

    const matrix = Matrix.translate(shape.x + x, shape.y + y).then(toContent);
    const target = newTarget();
    const dict = patternDict(pattern, matrix, target.resources.dict);
    const above = this.group;

    // One of them stands for all the others, also if it is outside of the page itself
    this.group = decoration(target, Matrix.identity, { x: 0, y: 0, width, height });

    try {
      tile(this);
    } finally {
      this.group = above;
    }

    return this.context.objects.add(new PdfStream(dict, target.out.bytes));
  }

  private checkObject(ref: PdfRef): void {
    if (ref.document !== this.context.objects) {
      throw new PdfError("foreign-object", "This belongs to another document");
    }
  }
}

const newTarget = (): DrawingTarget => ({
  out: new ContentWriter(),
  resources: new Resources(new PdfDict()),
  matrix: Matrix.identity,
});

/** A group for what only says how something looks. Tags and links in it would mean nothing */
const decoration = (target: DrawingTarget, matrix: Matrix, area: Box | undefined): Group => ({
  ...{ target, matrix, area },
  ...{ tag: undefined, layers: [], links: [] },
});

/** The size that a placement gives to something. */
export function sizeFor(
  object: { width: number; height: number },
  placement: { width?: number; height?: number },
): { width: number; height: number } {
  const ratio = object.width / object.height;
  const width = placement.width ?? (placement.height ?? object.height) * ratio;

  return { width, height: placement.height ?? width / ratio };
}

const isLayout = (content: TextContent | TextLayout): content is TextLayout =>
  typeof content === "object" && "lines" in content;

/** The gradients of a text, with what each goes over. Undefined for those without colors */
type TextGradients = Map<Gradient, PlacedGradient | undefined>;

function boxOf(outline: (path: PathWriter) => void): Box {
  const path = new PathWriter(new ContentWriter());

  outline(path);

  return path.box;
}

/** The box with the half of a line around it that is outside. */
const grow = ({ x, y, width, height }: Box, line = 1): Box => ({
  x: x - line / 2,
  y: y - line / 2,
  width: width + line,
  height: height + line,
});
