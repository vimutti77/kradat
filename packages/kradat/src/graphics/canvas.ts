import { PdfError } from "../syntax/errors";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import type { Color } from "./color";
import { type BlendMode, ContentWriter, type DrawingState, Resources } from "./content";
import type { DrawingContext } from "./context";
import { drawLayout, linksOf, partsOf, type TextLink } from "./draw-text";
import { type Gradient, gradientMatrix, isGradient } from "./gradient";
import { PdfImage } from "./image";
import { type Box, Matrix, type Point } from "./matrix";
import { PathWriter } from "./path";
import { type DrawingKind, PdfTag, type TaggedContent, type TaggedOptions } from "./tags";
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
  /** The layer that it belongs to */
  layer?: { readonly ref: PdfRef };
}

/** Content that is being written, and what it refers to */
export interface DrawingTarget {
  out: ContentWriter;
  resources: Resources;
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
}

/**
 * Something to draw on. Positions count from the top left corner, with y going down, in points
 * of 1/72 inch.
 */
export abstract class Canvas {
  abstract readonly width: number;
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

    const links = linksOf(layout, x, top);

    // Before anything is drawn, so that nothing is left of it if there is an error
    for (const { link } of links) {
      if ("page" in link) {
        this.checkObject(link.page.ref);
      }
    }

    const { current } = this;

    if (current.marks && links.length > 0) {
      // Parts with a link have a tag of their own, inside of that of the text (14.8.4.4.2)
      const tag = this.tagFor("text", current, options);

      for (const { link, layout: part } of partsOf(layout)) {
        const inside = link && tag?.name !== "Link" ? tag?.add("Link") : tag;

        this.paintText(part, { ...options, alt: undefined, tag: inside ?? "Artifact" }, top);
      }
    } else {
      this.paintText(layout, options, top);
    }

    return layout;
  }

  private paintText(layout: TextLayout, options: TextPlacement, top: number): void {
    const { x, tag } = options;

    const matrix = this.paint("text", options, target => {
      drawLayout(target, this.context.fonts, layout, x, top);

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

  drawRectangle({ x, y, width, height, radius, ...options }: RectangleOptions): void {
    this.paint("shape", { x, y, ...options }, target =>
      drawShape(target, this.context, options, path => path.rectangle(x, y, width, height, radius)),
    );
  }

  /** Draw a circle or an ellipse around `x` and `y`. */
  drawEllipse({ x, y, radius, radiusX, radiusY, ...options }: EllipseOptions): void {
    const [rx, ry] = [radiusX ?? radius, radiusY ?? radius];

    if (rx === undefined || ry === undefined) {
      throw new PdfError("invalid-use", "An ellipse needs a radius, or both radiusX and radiusY");
    }

    this.paint("shape", { x, y, ...options }, target =>
      drawShape(target, this.context, options, path => path.ellipse(x, y, rx, ry)),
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

    this.paint("shape", { ...options, x, y }, target => {
      const matrix = Matrix.scale(scale).then(Matrix.translate(x, y));

      if (x !== 0 || y !== 0 || scale !== 1) {
        target.out.transform(matrix);
      }

      const box = drawShape(target, this.context, options, writer => writer.svg(path));

      return matrix.applyToBox(box);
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
    const { x = 0, y = 0, rotate = 0, scale = 1, transform, clip, layer, opacity, blend } = options;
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
    const isMixed = (opacity ?? 1) !== 1 || (blend ?? "normal") !== "normal";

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

      out.op("W").op("n");
    }

    const inside = isMixed
      ? {
          out: new ContentWriter(),
          resources: new Resources(new PdfDict()),
          marks: target.marks?.inside(),
        }
      : target;

    const links = isMixed ? [] : above?.links;

    this.group = {
      target: inside,
      matrix: inner,
      tag,
      layers: [...(above?.layers ?? []), ...(layer ? [layer.ref] : [])],
      links,
    };

    try {
      draw(this);

      if (isMixed) {
        this.setState(target, { opacity, blend });
        out.op("Do", `/${resources.nameOf("XObject", this.addGroup(inside, inner))}`);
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
    const matrix = turn.then(this.group?.matrix ?? Matrix.identity);
    // What goes in front of a drawing with a tag says where it is, so that is written apart
    const out = marks ? new ContentWriter() : current.out;
    const { length } = out;
    const target = { out, resources };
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

  private setState({ out, resources }: DrawingTarget, { opacity, blend }: DrawingState): void {
    if (opacity !== undefined && !(opacity >= 0 && opacity <= 1)) {
      throw new PdfError("invalid-use", `The opacity goes from 0 to 1, not ${opacity}`);
    }

    if ((opacity ?? 1) !== 1 || (blend ?? "normal") !== "normal") {
      const ref = this.context.states.get({ opacity, blend });

      out.op("gs", `/${resources.nameOf("ExtGState", ref)}`);
    }
  }

  /** Make an object of what a group drew (11.6.6). */
  private addGroup({ out, resources, marks }: DrawingTarget, matrix: Matrix): PdfRef {
    const { width, height } = this;
    const box = matrix.inverse?.applyToBox({ x: 0, y: 0, width, height });
    const dict = new PdfDict({
      Type: PdfName.of("XObject"),
      Subtype: PdfName.of("Form"),
      BBox: box ? [box.x, box.y, box.x + box.width, box.y + box.height] : [0, 0, 0, 0],
      Group: new PdfDict({ S: PdfName.of("Transparency") }),
      Resources: resources.dict,
    });

    const ref = this.context.objects.add(new PdfStream(dict, out.bytes));

    marks?.finish(ref, dict);

    return ref;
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

const isLayout = (content: TextContent | TextLayout): content is TextLayout =>
  typeof content === "object" && "lines" in content;

const CAPS = { butt: 0, round: 1, square: 2 };
const JOINS = { miter: 0, round: 1, bevel: 2 };

function setStroke(out: ContentWriter, options: StrokeOptions): void {
  const { stroke, strokeWidth = 1, dash, dashOffset = 0, cap = "butt", join = "miter" } = options;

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

  if (dash?.length) {
    if (dash.some(length => !(length >= 0)) || dash.every(length => length === 0)) {
      throw new PdfError("invalid-use", `Not lengths of dashes: ${dash.join(", ")}`);
    }

    out.value([...dash]).op("d", dashOffset);
  }
}

/** Draw the area and the line of an outline (8.5.3). Gives the box that it is in. */
function drawShape(
  { out, resources }: DrawingTarget,
  { gradients }: DrawingContext,
  options: ShapeOptions & { fillRule?: "nonzero" | "evenodd" },
  outline: (path: PathWriter) => void,
): Box {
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
      return path.box;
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

/** The box with the half of a line around it that is outside. */
const grow = ({ x, y, width, height }: Box, line = 1): Box => ({
  x: x - line / 2,
  y: y - line / 2,
  width: width + line,
  height: height + line,
});
