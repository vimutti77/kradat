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

/** The options that all drawings have */
export interface DrawOptions extends TaggedOptions {
  /** The opacity, from 0 for invisible to 1 for solid. Defaults to 1 */
  opacity?: number;
  /** How the colors mix with the colors behind them, as in CSS. Defaults to `Normal` */
  blend?: BlendMode;
  /** The rotation in degrees, clockwise around `x` and `y`. Defaults to 0 */
  rotate?: number;
}

/** The look of a line */
export interface StrokeOptions {
  /**
   * The color of the line, or a gradient. Without it, `drawLine()` draws a black line, and shapes
   * have no line
   */
  stroke?: Color | Gradient;
  /** The width of the line, in points. Defaults to 1 */
  strokeWidth?: number;
  /**
   * The dash pattern: the lengths of dashes and gaps in turns, such as `[4, 2]`. Without it, the
   * line is solid
   */
  dash?: readonly number[];
  /** The position in the dash pattern where the line starts. Defaults to 0 */
  dashOffset?: number;
  /** The shape at the ends of lines. Defaults to `butt` */
  cap?: "butt" | "round" | "square";
  /** The shape of corners. Defaults to `miter` */
  join?: "miter" | "round" | "bevel";
  /**
   * The maximum length of the tip of a `miter`, as a multiple of the line width. Longer tips are
   * cut off, as with `bevel`. Defaults to 10
   */
  miterLimit?: number;
}

/** The look of a shape. Without a `fill` and a `stroke`, the area is black, as in SVG. */
export interface ShapeOptions extends DrawOptions, StrokeOptions {
  /**
   * The color of the area, a gradient, or a pattern. Without it, the area is black, or empty if
   * there is a `stroke`
   */
  fill?: Color | Gradient | Pattern;
}

export interface DrawRectangleOptions extends ShapeOptions {
  /** The radius of the corners, in points. Defaults to 0 */
  radius?: number;
}

/** The center and the size: a `radius` for a circle, or `radiusX` and `radiusY` for an ellipse. */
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

/** The ends of a line */
export interface Line {
  /** The start of the line */
  from: Point;
  /** The end of the line */
  to: Point;
}

export interface DrawLineOptions extends Omit<DrawOptions, "rotate">, StrokeOptions {}

export interface DrawPathOptions extends ShapeOptions {
  /** The position of the point 0, 0 of the path, from the left edge. Defaults to 0 */
  x?: number;
  /** The position of the point 0, 0 of the path, from the top edge. Defaults to 0 */
  y?: number;
  /** The scale: 2 is twice as large. Defaults to 1 */
  scale?: number;
  /** The rule for which parts are inside if outlines overlap, as in SVG. Defaults to `nonzero` */
  fillRule?: "nonzero" | "evenodd";
}

/**
 * The position of something that has its own size. To change the size, use the options `width` and
 * `height`.
 */
export interface Place extends Point {
  /** Only the options have that */
  width?: never;
  /** Only the options have that */
  height?: never;
}

/** The options for text that already has a layout */
export interface DrawLayoutOptions extends DrawOptions {
  /**
   * Whether `y` is the baseline of the first line, instead of the top of the text. Defaults to
   * false
   */
  baseline?: boolean;
}

/** The options that images, stamps, pages and SVG files have */
export interface PictureOptions extends DrawOptions {
  /**
   * The width in points. Without it, it follows from the `height` and the proportions. Without
   * both, the size stays as it is, which is one point for each pixel of an image
   */
  width?: number;
  /** The height in points. Without it, it follows from the `width` and the proportions */
  height?: number;
  /**
   * How to fit into a `width` and a `height` with other proportions: show everything and center it,
   * fill the space and cut off the rest, or distort it. Defaults to `contain`.
   */
  fit?: "contain" | "cover" | "stretch";
}

export interface DrawGroupOptions extends DrawOptions {
  /**
   * The distance of the group from the left edge. Positions in the group are measured from there.
   * Defaults to 0
   */
  x?: number;
  /**
   * The distance of the group from the top edge. Positions in the group are measured from there.
   * Defaults to 0
   */
  y?: number;
  /** The scale of the group: 2 is twice as large. Defaults to 1 */
  scale?: number;
  /**
   * Any other transformation, which is applied before `scale`, `x` and `y`. Without it, there is
   * none
   */
  transform?: Matrix;
  /**
   * Cut off everything outside a box, or outside an SVG path. Uses the coordinates of the group.
   * Without it, nothing is cut off
   */
  clip?: (Box & { radius?: number }) | string;
  /** The rule for which parts are inside if outlines of `clip` overlap. Defaults to `nonzero` */
  clipRule?: "nonzero" | "evenodd";
  /**
   * Draws a mask, in the coordinates of the group. The group is visible where the mask is white,
   * partly transparent where it is gray, and hidden where it is black or empty. Without it, the
   * whole group is visible
   */
  mask?: (canvas: Canvas) => void;
  /**
   * Whether a `blend` inside the group only mixes with the rest of the group, and not with what is
   * behind it, as with `isolation` in CSS. Defaults to false
   */
  isolate?: boolean;
  /**
   * The layer of the group, from `addLayer()` or `getLayer()`. Without it, the group is always
   * visible
   */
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
 * Something that you can draw on: a page, its background, a stamp, or the canvas that `drawGroup()`
 * passes to your function. Positions are measured from the top left corner, with y going down, in
 * points of 1/72 inch.
 */
export abstract class Canvas {
  /**
   * The width of the page or the stamp, in points. In a group, a cell or a pattern, this is also
   * the width of the page or the stamp. The function for a cell gets the width of the cell as a
   * parameter
   */
  abstract readonly width: number;
  /** The height of the page or the stamp, in points, also in a group, a cell or a pattern */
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
