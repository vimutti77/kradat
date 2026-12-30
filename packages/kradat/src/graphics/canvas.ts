import type { DocumentContext } from "../document/context";
import type { PdfLayer } from "../document/layers";
import type { PdfRef } from "../syntax/values";
import type { Color } from "./color";
import type { BlendMode, ContentWriter, Resources } from "./content";
import type { TextLink } from "./draw-layout";
import type { Gradient } from "./gradient";
import type { Box, Matrix, Point } from "./matrix";
import type { Pattern } from "./pattern";
import type { PdfTag, TaggedContent, TaggedOptions } from "./tags";

/** What all drawings have in common. */
export interface DrawOptions extends TaggedOptions {
  /** From 0 for invisible to 1. Defaults to 1 */
  opacity?: number;
  /** How colors mix with what is behind them, as in CSS. Defaults to `Normal` */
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

export interface DrawRectangleOptions extends ShapeOptions {
  /** How round the corners are, in points. Defaults to 0 */
  radius?: number;
}

/** A circle has a `radius` around `x` and `y`, and an ellipse has one for each direction. */
export type Ellipse = Point &
  (
    | {
        /** For a circle, in points */
        radius: number;
      }
    | {
        /** Half of the width, in points */
        radiusX: number;
        /** Half of the height, in points */
        radiusY: number;
      }
  );

/** The ends of a line. */
export interface Line {
  /** Where the line starts */
  from: Point;
  /** Where the line ends */
  to: Point;
}

export interface DrawLineOptions extends Omit<DrawOptions, "rotate">, StrokeOptions {}

export interface DrawPathOptions extends ShapeOptions {
  /** Where the 0 of the path is, from the left edge. Defaults to 0 */
  x?: number;
  /** Where the 0 of the path is, from the top edge. Defaults to 0 */
  y?: number;
  /** How much larger to draw it. Defaults to 1 */
  scale?: number;
  /** What is inside where outlines are in each other, as in SVG. Defaults to `nonzero` */
  fillRule?: "nonzero" | "evenodd";
}

/**
 * Where something is that has a size of its own. A `width` or a `height` is an option for it, so a box does not
 * fit: its size would do nothing here.
 */
export interface Place extends Point {
  /** Only the options have that */
  width?: never;
  /** Only the options have that */
  height?: never;
}

/** What to do with text that is laid out already. */
export interface DrawLayoutOptions extends DrawOptions {
  /**
   * Whether `y` is where the letters of the first line stand, instead of the top of the text.
   * Defaults to false
   */
  baseline?: boolean;
}

/** What images, stamps, pages and SVG files have in common. */
export interface PictureOptions extends DrawOptions {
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

export interface DrawGroupOptions extends DrawOptions {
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
  /** The layer that it belongs to, from `addLayer()` or `getLayer()`. Without it, it can always be seen */
  layer?: PdfLayer;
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

/** A box that cuts off what is outside of it */
export interface Clip {
  box: Box;
  /** From the units of the box to those of the canvas */
  matrix: Matrix;
}

/** What is drawn together */
export interface Group {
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
  /** What is outside of any of them cannot be seen */
  clips: readonly Clip[];
  /** For what is drawn in a cell: how wide that is, in the units of a group with this matrix */
  space: { matrix: Matrix; width: number } | undefined;
}

/** How far drawings go to the right and to the bottom */
export interface Extent {
  width: number;
  height: number;
}

/**
 * Something to draw on: a page, its background, a stamp, or what the callback of `drawGroup()` gets.
 * Positions count from the top left corner, with y going down, in points of 1/72 inch.
 */
export abstract class Canvas {
  /**
   * How wide the page or the stamp is, in points. That is so in a group, a cell or a pattern as well. A cell gets its own
   * width besides
   */
  abstract readonly width: number;
  /** How high the page or the stamp is, in points, also in a group, a cell or a pattern */
  abstract readonly height: number;
  /** Only for TypeScript: not everything with a width and a height is something to draw on */
  declare protected readonly kind: "page" | "background" | "stamp";
  /** @internal What is drawn together now. Undefined outside of groups */
  group: Group | undefined;

  constructor(
    /** @internal */
    readonly context: DocumentContext,
  ) {}

  /** @internal Where drawings go that are in no group. */
  abstract target(): DrawingTarget;

  /** @internal Add a link for a text that is on it now. */
  abstract addTextLink(link: PlacedLink): void;

  /** @internal Where drawings go now. */
  get current(): DrawingTarget {
    return this.group?.target ?? this.target();
  }
}
