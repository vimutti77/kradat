import { PdfError, reportValue } from "../syntax/errors";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import { type Color, componentsOf } from "./color";
import {
  type BlendMode,
  ContentWriter,
  type DrawingState,
  findNoPlace,
  PlaceError,
  Resources,
} from "./content";
import type { DrawingContext } from "./context";
import { drawLayout, gradientBoxes, linksOf, partsOf, type TextLink } from "./draw-text";
import { type Gradient, isGradient, PlacedGradient } from "./gradient";
import { PdfImage } from "./image";
import { hasLayer } from "./layer-rules";
import { type Box, boxAround, intersect, Matrix, type Point } from "./matrix";
import { PathWriter } from "./path";
import { isPattern, type Pattern, patternDict } from "./pattern";
import { setColor, setStroke } from "./stroke";
import {
  drawTable,
  type TableLayout,
  type TableOptions,
  type TableRest,
  type TableRow,
} from "./table";
import { type DrawingKind, PdfTag, type Tag, type TaggedContent, type TaggedOptions } from "./tags";
import { layoutText, type TextContent, type TextLayout, type TextOptions } from "./text-layout";
import { opacityOf, strokeOf } from "./values";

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
  /** For drawings that nobody sees: how far they go */
  extent: Extent | undefined;
  /** What is outside of it cannot be seen. In the units of the canvas, and only with an extent */
  frame: Box | undefined;
}

/** How far drawings go to the right and to the bottom */
export interface Extent {
  width: number;
  height: number;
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
    this.checkLinks(links);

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

  /**
   * Draw a table. Gives where its rows and columns are, and the `rest` that did not fit into
   * `height`.
   *
   * @param rows Lists of cells: texts, numbers, or objects for cells with a look of their own. Or the
   * `rest` of a table on another page
   */
  drawTable(rows: readonly TableRow[] | TableRest, options: TableOptions): TableLayout {
    return drawTable(this, this.context, rows, options);
  }

  /** @internal The tag for a table. Undefined for decoration, and where nothing has tags. */
  tagForTable(tag?: Tag): PdfTag | undefined {
    const { tags, autoTag } = this.context;
    const above = this.group ? this.group.tag : tags?.root;

    if (tag === undefined && !autoTag && above === tags?.root) {
      return undefined;
    }

    // In a group for a table, there can be a title above it
    const isInTable = above?.name === "Table" || above?.name === "TBody";

    return this.tagFor("group", this.current, { tag: tag ?? (isInTable ? undefined : "Table") });
  }

  /** @internal Make sure that a text can be drawn, and tell about its missing letters. */
  accept(layout: TextLayout): void {
    this.checkLinks(linksOf(layout, 0, 0));
    this.context.accept(layout);
  }

  /** @internal How far a drawing goes, without a trace of it. */
  measure(draw: (canvas: this) => void): Extent {
    const extent = { width: 0, height: 0 };

    this.context.try(() => this.drawNowhere(draw, extent));

    return extent;
  }

  /** @internal Say that a drawing takes more space than what can be seen of it. */
  take(box: Box): void {
    if (this.group?.extent) {
      this.extend(this.group.extent, this.group.matrix.applyToBox(box));
    }
  }

  private extend(extent: Extent, box: Box): void {
    const { frame } = this.group ?? {};
    const { x, y, width, height } = (frame ? intersect(box, frame) : box) ?? NOWHERE;

    extent.width = Math.max(extent.width, x + width);
    extent.height = Math.max(extent.height, y + height);
  }

  private checkLinks(links: readonly TextLink[]): void {
    for (const { link } of links) {
      if ("page" in link) {
        this.checkObject(link.page.ref);
      }
    }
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
        color: color => setColor(target, context, placed(color), "fill"),
        outline: line => setStroke(target, context, line, placed(line.stroke)),
      });

      const left = Math.min(0, ...layout.lines.map(line => line.x));

      return { x: x + left, y: top, width: layout.width, height: layout.height };
    });

    if (!matrix) {
      return;
    }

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
      reportValue(this.context, NO_RADIUS, LEFT_OUT);

      return;
    }

    this.paint("shape", { x, y, ...options }, target =>
      this.drawShape(target, options, path => path.ellipse(x, y, rx, ry)),
    );
  }

  /** Draw a line from one point to another. */
  drawLine({ from, to, ...given }: LineOptions): void {
    const { context } = this;

    this.paint("shape", given, target => {
      const options = strokeOf(given, context);
      const { stroke = "#000", strokeWidth } = options;
      const box = grow(boxAround([from, to]), strokeWidth);
      const color = isGradient(stroke) ? context.gradients.place(stroke, box) : stroke;

      setStroke(target, context, options, color ?? "#000");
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
    const outline = this.outlineOf(path);

    this.paint("shape", { ...options, x, y }, target => {
      const matrix = Matrix.scale(scale).then(Matrix.translate(x, y));

      if (x !== 0 || y !== 0 || scale !== 1) {
        target.out.transform(matrix);
      }

      const inside = { ...target, matrix: matrix.then(target.matrix) };
      const box = this.drawShape(inside, options, outline);

      return box && matrix.applyToBox(box);
    });
  }

  /** What writes the path of an SVG, or as much of it as can be read. */
  private outlineOf(path: string): (writer: PathWriter) => void {
    // With a gradient, it is written more than once
    let isKnown = false;

    return writer => {
      try {
        writer.svg(path);
      } catch (error) {
        if (!(error instanceof PdfError) || error instanceof PlaceError) {
          throw error;
        }

        if (!isKnown) {
          isKnown = true;
          this.context.report(error, [error.message], ". It is drawn up to there, as in browsers");
        }
      }
    };
  }

  /**
   * Draw an image. Without a size, each pixel is a point wide. Gives the box that the image takes.
   *
   * @param image The bytes of a JPEG or PNG file, or of another one that a plugin can decode, or
   * what `PdfImage.load()` gives
   */
  drawImage(image: PdfImage | Uint8Array | ArrayBuffer, placement: Placement): Box {
    const loaded = image instanceof PdfImage ? image : this.loadImage(image);

    if (!loaded) {
      const { x, y, width, height } = placement;

      // The space for it stays as empty as it can be known
      return { x, y, width: width ?? height ?? 0, height: height ?? width ?? 0 };
    }

    const { width, height } = loaded;

    return this.drawObject(
      { ref: this.context.images.get(loaded), width, height, toUnit: loaded.toUnit },
      placement,
    );
  }

  /** Read an image. Many come from users, so one that is damaged is no reason to stop. */
  private loadImage(file: Uint8Array | ArrayBuffer): PdfImage | undefined {
    try {
      return PdfImage.load(file, this.context.plugins);
    } catch (error) {
      if (!(error instanceof PdfError)) {
        throw error;
      }

      this.context.report(error, [error.message], ". The image is left out");

      return undefined;
    }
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
    const noPlace = findNoPlace(matrix.toArray());

    if (noPlace !== undefined) {
      this.leaveOut(new PlaceError(noPlace));
      this.drawNowhere(draw);

      return;
    }

    // Before anything is written, so that nothing is left of it if there is an error
    if (layer && !hasLayer(layer, this.context, LEFT_OUT)) {
      this.drawNowhere(draw);

      return;
    }

    const frame = clip === undefined ? undefined : this.clipOf(clip);
    const above = this.group;
    const target = this.current;
    const { out, resources } = target;
    const inner = matrix.then(above?.matrix ?? Matrix.identity);
    const tag = this.tagFor("group", target, options);
    const extent = above?.extent;
    // It is mixed as a whole, not each part of it with the ones below
    const isMixed =
      !extent &&
      (isolate || (opacity ?? 1) !== 1 || (blend ?? "Normal") !== "Normal" || mask !== undefined);

    if (layer) {
      out.op("BDC", "/OC", `/${resources.nameOf("Properties", layer.ref)}`);
    }

    out.op("q");

    if (matrix.toArray().some((value, i) => value !== Matrix.identity.toArray()[i])) {
      out.transform(matrix);
    }

    if (frame) {
      out
        .raw(frame.outline)
        .op(clipRule === "evenodd" ? "W*" : "W")
        .op("n");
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
      extent,
      frame: extent && frame ? this.frameOf(inner.applyToBox(frame.box)) : above?.frame,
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

  /** What can be seen of a box in the group that is drawn now */
  private frameOf(box: Box): Box {
    return (this.group?.frame ? intersect(box, this.group.frame) : box) ?? NOWHERE;
  }

  /** The outline of what a group shows. Undefined for all of it, if nobody can say what the outline is. */
  private clipOf(
    clip: NonNullable<GroupOptions["clip"]>,
  ): { outline: Uint8Array; box: Box } | undefined {
    const out = new ContentWriter();
    const path = new PathWriter(out);

    try {
      if (typeof clip === "string") {
        path.svg(clip);
      } else {
        path.rectangle(clip.x, clip.y, clip.width, clip.height, clip.radius);
      }
    } catch (error) {
      if (!(error instanceof PdfError)) {
        throw error;
      }

      this.context.report(error, [error.message], ". Nothing is cut off");

      return undefined;
    }

    return { outline: out.bytes, box: path.box };
  }

  /**
   * Tell about something that cannot be drawn as it should be, for packages that draw. This throws
   * the error during development, and otherwise is a warning. If the caller has `onError`, that
   * decides instead.
   *
   * @param error What is wrong
   * @param outcome What the warning says besides, about how it went on, such as ". It is left out"
   */
  report(error: PdfError, outcome = ""): void {
    this.context.report(error, [error.message], outcome);
  }

  /**
   * The same for what is no mistake, but can look a little different: a warning during development
   * too, and never an error.
   *
   * @param error What is different
   * @param outcome What the warning says besides, about how it went on
   */
  warn(error: PdfError, outcome = ""): void {
    this.context.warn(error, [error.message], outcome);
  }

  /** Run what draws a group that has no place, or none yet, because it can do more than that. */
  private drawNowhere(
    draw: (canvas: this) => void,
    extent: Extent = { width: 0, height: 0 },
  ): void {
    const above = this.group;

    this.group = { ...decoration(newTarget(), Matrix.identity, undefined), extent };

    try {
      draw(this);
    } finally {
      this.group = above;
    }
  }

  /** Go on without something that has no place. Other errors are a reason to stop. */
  private leaveOut(error: unknown): void {
    if (!(error instanceof PlaceError)) {
      throw error;
    }

    this.context.report(error, [error.message], LEFT_OUT);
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

    // Without a place, the links that a stamp gets later have none either
    if (!matrix || this.group?.extent) {
      return shown;
    }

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
   * one what turns its units into those of the canvas. Both give undefined if there is nothing to draw.
   */
  private paint(
    kind: DrawingKind,
    options: DrawOptions & Partial<Point>,
    draw: (target: DrawingTarget) => Box | undefined,
  ): Matrix | undefined {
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
    let box: Box | undefined;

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
      this.leaveOut(error);

      return undefined;
    }

    if (!box) {
      out.cut(length);

      return undefined;
    }

    if (this.group?.extent) {
      this.extend(this.group.extent, matrix.applyToBox(box));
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
    const tag = marks && above?.tagFor(options, kind);

    // Nobody said anything about it, so it is decoration. With `autoTag: false`, somebody did
    if (
      kind === "picture" &&
      above &&
      !tag &&
      options.tag === undefined &&
      options.alt === undefined &&
      this.context.autoTag
    ) {
      marks?.addUndescribed();
    }

    return tag;
  }

  private setState(
    { out, resources }: DrawingTarget,
    { blend, mask, ...state }: DrawingState,
  ): void {
    const opacity = opacityOf(state.opacity, this.context);

    if ((opacity ?? 1) !== 1 || (blend ?? "Normal") !== "Normal" || mask) {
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

  /** Draw the area and the line of an outline (8.5.3). Gives the box that it is in, if there is anything. */
  private drawShape(
    target: DrawingTarget,
    given: ShapeOptions & { fillRule?: "nonzero" | "evenodd" },
    outline: (path: PathWriter) => void,
  ): Box | undefined {
    const { out, resources } = target;
    const { context } = this;
    const { gradients } = context;
    const options = given.stroke ? strokeOf(given, context) : given;
    const { strokeWidth, fillRule } = options;
    const evenOdd = fillRule === "evenodd" ? "*" : "";
    // Colors come before the outline, and a gradient has to know where that is
    const placeIn = (color: Color | Gradient | undefined, line = 0) =>
      color && isGradient(color) ? gradients.place(color, grow(boxOf(outline), line)) : color;
    const area = options.fill ?? (options.stroke ? undefined : "#000");
    const stroke = placeIn(options.stroke, strokeWidth ?? 1);
    let fill =
      area && isPattern(area)
        ? this.addPattern(area, target.matrix, boxOf(outline))
        : placeIn(area);

    if (fill instanceof PlacedGradient) {
      // A gradient has no edge of its own, so it needs a frame (8.7.4.2)
      const frame = new PathWriter(out.op("q"));

      outline(frame);

      // Without a frame, it would go over all of the page
      if (frame.isEmpty) {
        return undefined;
      }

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
      setColor(target, context, fill, "fill");
    }

    if (stroke) {
      setStroke(target, context, options, stroke);
    }

    const path = new PathWriter(out);

    outline(path);

    if (path.isEmpty) {
      return undefined;
    }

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
    const { pattern: draw, width, height, x = 0, y = 0 } = pattern;

    if (!(width > 0 && height > 0 && width < Infinity && height < Infinity)) {
      const message = `A pattern cannot be ${width} × ${height} large`;

      this.context.report(new PdfError("invalid-use", message), [message], ". It is left out");

      return undefined;
    }

    if (this.group?.extent) {
      // Only the shape counts for that, and nothing would use the pattern
      return undefined;
    }

    const matrix = Matrix.translate(shape.x + x, shape.y + y).then(toContent);
    const target = newTarget();
    const dict = patternDict(pattern, matrix, target.resources.dict);
    const above = this.group;

    // One of them stands for all the others, also if it is outside of the page itself
    this.group = decoration(target, Matrix.identity, { x: 0, y: 0, width, height });

    try {
      draw(this);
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
  ...{ tag: undefined, layers: [], links: [], extent: undefined, frame: undefined },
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

const NOWHERE: Box = { x: 0, y: 0, width: 0, height: 0 };

const isLayout = (content: TextContent | TextLayout): content is TextLayout =>
  typeof content === "object" && "lines" in content;

export const NO_RADIUS = "An ellipse needs a radius, or both radiusX and radiusY";

const LEFT_OUT = ". The drawing is left out";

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
