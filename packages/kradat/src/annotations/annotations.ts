import type { PdfPage } from "../document/page";
import {
  checkStroke,
  type Drawable,
  type EllipseOptions,
  type Placement,
  sizeFor,
} from "../graphics/canvas";
import { type Color, componentsOf } from "../graphics/color";
import { type Box, boxAround, boxToArray, Matrix, type Point } from "../graphics/matrix";
import type { PdfStamp } from "../graphics/stamp";
import { layoutText, type TextContent, type TextOptions } from "../graphics/text-layout";
import { PdfError } from "../syntax/errors";
import { deref, PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";
import { type Area, type Quad, quadsOf } from "../text/page-text";
import { type PdfAnnotation, PdfLink, PdfTextMarkup, toAnnotation, typeOf } from "./annotation";
import { newAppearance, PRINT } from "./appearance";
import { type AttachOptions, newFile } from "./attached-file";
import { writeDefaultAppearance } from "./default-appearance";
import { drawMarkup, markupColor, type MarkupStyle } from "./markup";
import { shapeOf } from "./shapes";
import { type LinkTarget, setTarget } from "./target";

/** What all comments have in common. */
export interface CommentOptions {
  /** The text that viewers show for it */
  contents?: string;
  /** Who wrote it */
  author?: string;
  /** From 0 for invisible to 1 */
  opacity?: number;
}

export interface MarkupOptions extends CommentOptions {
  /** Defaults to `highlight` */
  style?: MarkupStyle;
  /** Defaults to yellow for highlights, and to red for lines */
  color?: Color;
}

export interface NoteOptions extends CommentOptions, Point {
  contents: string;
  /** Defaults to yellow */
  color?: Color;
}

export interface TextBoxOptions extends Omit<CommentOptions, "contents">, TextOptions, Point {
  /** Defaults to what the text needs */
  width?: number;
  height?: number;
  /** Space between the text and the edge. Defaults to 4 */
  padding?: number;
  /** The color of the area */
  fill?: Color;
  /** The color of the edge. Without it, there is none */
  stroke?: Color;
  /** Defaults to 1 */
  strokeWidth?: number;
}

/** What the file is comes from `AttachOptions` */
export interface FileCommentOptions extends CommentOptions, AttachOptions, Point {
  /** Defaults to dark gray */
  color?: Color;
}

export interface ReplyOptions {
  /** Who wrote it */
  author?: string;
}

export interface StampOptions
  extends CommentOptions, Omit<Placement, "blend" | "rotate" | "opacity"> {}

/** What can be at the end of a line. The names are those of PDF files, with a small first letter. */
export type LineEnd =
  "openArrow" | "closedArrow" | "circle" | "square" | "diamond" | "butt" | "slash";

export interface OutlineOptions extends CommentOptions {
  /** The color of the line. Defaults to red if there is no `fill` */
  stroke?: Color;
  /** Defaults to 1 */
  strokeWidth?: number;
  /** Lengths of dashes and gaps */
  dash?: readonly number[];
}

export interface LineCommentOptions extends OutlineOptions {
  from: Point;
  to: Point;
  /** What is at `from` */
  start?: LineEnd;
  /** What is at `to` */
  end?: LineEnd;
}

export interface ShapeCommentOptions extends OutlineOptions {
  /** The color of the area */
  fill?: Color;
}

/** Notes have the same size in all viewers */
const NOTE_SIZE = 20;
const CLIP =
  "M 14 6 V 13.5 A 4 4 0 0 1 6 13.5 V 5 A 2.75 2.75 0 0 1 11.5 5 V 13 A 1.25 1.25 0 0 1 9 13 V 6.5";

const LINE_COLOR = markupColor("line");

/**
 * Links and comments on a page. Form fields are not among them, but in `pdf.form`, although they
 * are annotations in PDF files too.
 */
export class PdfAnnotations implements Iterable<PdfAnnotation> {
  private readonly known = new WeakMap<PdfDict, PdfAnnotation>();

  /** @internal */
  constructor(private readonly page: PdfPage) {}

  get size(): number {
    return this.all.length;
  }

  [Symbol.iterator](): Iterator<PdfAnnotation> {
    return this.all[Symbol.iterator]();
  }

  /**
   * Let an area lead to a web address, or to a place in the document. To make links of text, use
   * what `find()` gives as the area.
   */
  addLink(area: Area, target: LinkTarget): PdfLink {
    const quads = quadsOf(area);
    const dict = this.newDict("Link", boxAround(quads.flat()), {
      // Without it, viewers draw a frame
      Border: [0, 0, 0],
      QuadPoints: "quads" in area ? this.quadPoints(quads) : undefined,
    });

    setTarget(dict, target);

    return this.add(new PdfLink(this.page, dict));
  }

  /** Highlight, underline or cross out an area, such as what `find()` gives. */
  addMarkup(area: Area, options: MarkupOptions = {}): PdfTextMarkup {
    const { style = "highlight", color = markupColor(style), opacity } = options;
    const quads = quadsOf(area);
    const box = boxAround(quads.flat());
    const stamp = this.newStamp(box);

    drawMarkup(
      stamp,
      quads.map(([a, b, c, d]) => [within(box, a), within(box, b), within(box, c), within(box, d)]),
      { style, color, opacity },
    );

    const name = style === "strikeout" ? "StrikeOut" : capitalize(style);

    return this.add(
      new PdfTextMarkup(
        this.page,
        this.newDict(name, box, {
          ...comment(options),
          C: [...componentsOf(color)],
          QuadPoints: this.quadPoints(quads),
          AP: new PdfDict({ N: stamp.ref }),
        }),
      ),
    );
  }

  /** Put a small sign on the page that shows a text when someone points to it. */
  addNote({ x, y, color = "#ffe100", ...options }: NoteOptions): PdfAnnotation {
    const box = { x, y, width: NOTE_SIZE, height: NOTE_SIZE };
    const stamp = this.newStamp(box);

    stamp.drawGroup({ opacity: options.opacity }, () => {
      stamp.drawPath("M 2 2 H 18 V 13 L 13 18 H 2 Z", {
        fill: color,
        stroke: "#333",
        join: "round",
      });
      stamp.drawPath("M 18 13 H 13 V 18", { stroke: "#333", join: "round" });
      stamp.drawPath("M 5 6 H 15 M 5 9 H 15 M 5 12 H 10", { stroke: "#333" });
    });

    return this.add(
      toAnnotation(
        this.page,
        this.newDict("Text", box, {
          ...comment(options),
          C: [...componentsOf(color)],
          Name: PdfName.of("Note"),
          AP: new PdfDict({ N: stamp.ref }),
        }),
      ),
    );
  }

  /** Put a paper clip on the page with a file, which people can open and save. */
  addFile(name: string, data: Uint8Array, options: FileCommentOptions): PdfAnnotation {
    const { x, y, color = "#333", opacity, description } = options;
    const { objects } = this.page.context;
    const box = { x, y, width: NOTE_SIZE, height: NOTE_SIZE };
    const stamp = this.newStamp(box);

    stamp.drawPath(CLIP, { stroke: color, strokeWidth: 1.5, opacity, cap: "round" });

    return this.add(
      toAnnotation(
        this.page,
        this.newDict("FileAttachment", box, {
          ...comment({ ...options, contents: options.contents ?? description ?? name }),
          C: [...componentsOf(color)],
          Name: PdfName.of("Paperclip"),
          FS: objects.add(newFile(name, data, options, objects)),
          AP: new PdfDict({ N: stamp.ref }),
        }),
      ),
    );
  }

  /** @internal See `PdfAnnotation.reply()`. */
  addReply({ dict, type, box }: PdfAnnotation, contents: string, options: ReplyOptions) {
    const { page } = this;
    const { objects } = page.context;
    const items = page.dict.array("Annots") ?? [];

    if (type === "link" || !items.some(item => deref(item) === dict)) {
      throw new PdfError(
        "invalid-use",
        type === "link" ? "A link cannot have answers" : "The comment is not on the page anymore",
      );
    }

    let ref = objects.refOf(dict);

    if (!ref) {
      // Some files have the comment itself in the list, where nothing can refer to it
      ref = objects.add(dict);
      page.dict.set(
        "Annots",
        items.map(item => (item === dict ? ref! : item)),
      );
    }

    // Viewers that do not know answers would draw it over the comment, but not without a size
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2, width: 0, height: 0 };

    return this.add(
      toAnnotation(
        page,
        this.newDict("Text", middle, {
          ...comment({ ...options, contents }),
          Name: PdfName.of("Comment"),
          IRT: ref,
          RT: PdfName.of("R"),
        }),
      ),
    );
  }

  /** Put text on the page that people can move and change, unlike that of `drawText()`. */
  addTextBox(content: TextContent, options: TextBoxOptions): PdfAnnotation {
    const { x, y, padding = 4, fill, stroke, strokeWidth, author, opacity, ...style } = options;
    const { context } = this.page;
    const inner = (size: number | undefined) => size && Math.max(0, size - 2 * padding);
    const layout = layoutText(
      content,
      { ...style, width: inner(options.width), height: inner(options.height) },
      context,
    );
    const width = options.width ?? layout.width + 2 * padding;
    const height = options.height ?? layout.height + 2 * padding;
    const stamp = this.newStamp({ width, height });
    const line = stroke ? (strokeWidth ?? 1) : 0;
    // A text without a width is aligned to its position, and can be to the left of it
    const left = Math.min(0, ...layout.lines.map(line => line.x));

    stamp.drawGroup({ opacity }, () => {
      if (fill || stroke) {
        stamp.drawRectangle({
          x: line / 2,
          y: line / 2,
          width: width - line,
          height: height - line,
          fill,
          stroke,
          strokeWidth: line,
        });
      }

      stamp.drawText(layout, { x: padding - left, y: padding });
    });

    const text =
      typeof content === "string"
        ? content
        : content.map(run => (typeof run === "string" ? run : run.text)).join("");

    return this.add(
      toAnnotation(
        this.page,
        this.newDict(
          "FreeText",
          { x, y, width, height },
          {
            ...comment({ contents: text, author, opacity }),
            // Which font it is written with again when someone changes it (12.5.6.6)
            DA: writeDefaultAppearance({
              font: undefined,
              size: style.size ?? 12,
              color: style.color ?? "#000",
            }),
            Q: ["left", "center", "right"].indexOf(style.align ?? "left") || undefined,
            C: fill && [...componentsOf(fill)],
            BS: new PdfDict({ W: line }),
            AP: new PdfDict({ N: stamp.ref }),
          },
        ),
      ),
    );
  }

  /** Draw a line that people can move and remove, unlike that of `drawLine()`. */
  addLine({ from, to, start, end, ...options }: LineCommentOptions): PdfAnnotation {
    const { stroke = LINE_COLOR, strokeWidth = 1 } = options;
    const hasEnds = start !== undefined || end !== undefined;

    return this.addShape(
      "Line",
      // Arrows are as large as the line is wide
      around([from, to], strokeWidth * (hasEnds ? 9 : 0.5)),
      { ...options, fill: hasEnds ? stroke : undefined, stroke },
      {
        L: this.numbersOf([from, to]),
        LE: hasEnds ? [start, end].map(name => PdfName.of(capitalize(name ?? "none"))) : undefined,
      },
    );
  }

  /** Draw a rectangle that people can move and remove, unlike that of `drawRectangle()`. */
  addRectangle({ x, y, width, height, ...options }: Box & ShapeCommentOptions): PdfAnnotation {
    const corners = [
      { x, y },
      { x: x + width, y: y + height },
    ];

    return this.addShape("Square", around(corners, edgeOf(options) / 2), options);
  }

  /** Draw a circle or an ellipse around `x` and `y` that people can move and remove. */
  addEllipse(
    options: Pick<EllipseOptions, "x" | "y" | "radius" | "radiusX" | "radiusY"> &
      ShapeCommentOptions,
  ): PdfAnnotation {
    const { x, y, radius, radiusX = radius, radiusY = radius, ...others } = options;

    if (radiusX === undefined || radiusY === undefined) {
      throw new PdfError("invalid-use", "An ellipse needs a radius, or both radiusX and radiusY");
    }

    const corners = [
      { x: x - radiusX, y: y - radiusY },
      { x: x + radiusX, y: y + radiusY },
    ];

    return this.addShape("Circle", around(corners, edgeOf(others) / 2), others);
  }

  /** Draw an area with these corners that people can move and remove. */
  addPolygon(points: readonly Point[], options: ShapeCommentOptions = {}): PdfAnnotation {
    if (points.length < 3) {
      throw new PdfError("invalid-use", "An area needs three corners or more");
    }

    // Sharp corners are longer than the line is wide, up to 10 times (8.4.3.5)
    return this.addShape("Polygon", around(points, edgeOf(options) * 5), options, {
      Vertices: this.numbersOf(points),
    });
  }

  /** Draw what somebody wrote or drew by hand: lines through points. */
  addInk(lines: ReadonlyArray<readonly Point[]>, options: OutlineOptions = {}): PdfAnnotation {
    const { strokeWidth = 1 } = options;

    if (lines.length === 0 || lines.some(points => points.length === 0)) {
      throw new PdfError("invalid-use", "A line needs one point or more");
    }

    return this.addShape("Ink", around(lines.flat(), strokeWidth / 2), options, {
      InkList: lines.map(points => this.numbersOf(points)),
    });
  }

  /** Put a stamp on the page that people can move and remove, unlike with `drawStamp()`. */
  addStamp(stamp: Drawable, options: StampOptions): PdfAnnotation {
    const { x, y, fit, opacity } = options;
    const size = sizeFor(stamp, options);
    const look = this.newStamp(size);

    look.drawStamp(stamp, { x: 0, y: 0, ...size, fit, opacity });

    return this.add(
      toAnnotation(
        this.page,
        this.newDict(
          "Stamp",
          { x, y, ...size },
          { ...comment(options), AP: new PdfDict({ N: look.ref }) },
        ),
      ),
    );
  }

  /**
   * Make what the annotations look like a part of the page, so that nobody can change them. Links
   * stay, and so does what the file does not say the look of: the result has those.
   */
  flatten(): PdfAnnotation[] {
    return this.all.filter(annotation => annotation.type !== "link" && !annotation.flatten());
  }

  private get all(): PdfAnnotation[] {
    const annotations: PdfAnnotation[] = [];

    for (const item of this.page.dict.array("Annots") ?? []) {
      const dict = deref(item);

      // A popup is only the window that shows the text of another one
      if (dict instanceof PdfDict && !["widget", "popup", ""].includes(typeOf(dict))) {
        let annotation = this.known.get(dict);

        if (!annotation) {
          annotation = toAnnotation(this.page, dict);
          this.known.set(dict, annotation);
        }

        annotations.push(annotation);
      }
    }

    return annotations;
  }

  private add<T extends PdfAnnotation>(annotation: T): T {
    const { dict, context } = this.page;

    dict.set("Annots", [...(dict.array("Annots") ?? []), context.objects.add(annotation.dict)]);
    this.known.set(annotation.dict, annotation);

    return annotation;
  }

  /** Add a shape that viewers know how to draw. Here it is drawn for those that do not. */
  private addShape(
    type: string,
    box: Box,
    options: ShapeCommentOptions,
    entries: Record<string, PdfValue | undefined> = {},
  ): PdfAnnotation {
    const { fill, stroke = fill ? undefined : LINE_COLOR, strokeWidth = 1, dash } = options;
    const { inverse } = this.page.matrix;

    checkStroke(options);

    const dict = this.newDict(type, box, {
      ...comment(options),
      // Without a line, viewers would draw a black one
      C: stroke ? [...componentsOf(stroke)] : [],
      IC: fill && [...componentsOf(fill)],
      BS: new PdfDict({
        W: stroke ? strokeWidth : 0,
        S: PdfName.of(dash?.length ? "D" : "S"),
        D: dash?.length ? [...dash] : undefined,
      }),
      ...entries,
    });
    const stamp = this.newStamp(box);
    const draw = inverse && shapeOf(dict, inverse.then(Matrix.translate(-box.x, -box.y)));

    if (draw) {
      stamp.drawGroup({ opacity: options.opacity }, draw);
    }

    return this.add(toAnnotation(this.page, dict.set("AP", new PdfDict({ N: stamp.ref }))));
  }

  /** Points as PDF files have them */
  private numbersOf(points: readonly Point[]): number[] {
    return points.flatMap(point => {
      const { x, y } = this.page.matrix.apply(point);

      return [x, y];
    });
  }

  private newDict(type: string, box: Box, entries: ConstructorParameters<typeof PdfDict>[0]) {
    return new PdfDict({
      Type: PdfName.of("Annot"),
      Subtype: PdfName.of(type),
      Rect: boxToArray(this.page.matrix.applyToBox(box)),
      P: this.page.ref,
      F: PRINT,
      ...entries,
    });
  }

  private newStamp(size: { width: number; height: number }): PdfStamp {
    return newAppearance(this.page.context, size, this.page.matrix);
  }

  /** In the order that programs expect, see `PdfTextMarkup` */
  private quadPoints(quads: readonly Quad[]): number[] {
    return quads.flatMap(([topLeft, topRight, bottomRight, bottomLeft]) =>
      [topLeft, topRight, bottomLeft, bottomRight].flatMap(corner => {
        const { x, y } = this.page.matrix.apply(corner);

        return [x, y];
      }),
    );
  }
}

/** How wide the line around an area is. */
const edgeOf = ({ fill, stroke, strokeWidth = 1 }: ShapeCommentOptions): number =>
  stroke || !fill ? strokeWidth : 0;

/** The box around points, with some space on all sides. */
function around(points: readonly Point[], space: number): Box {
  const { x, y, width, height } = boxAround(points);

  return { x: x - space, y: y - space, width: width + 2 * space, height: height + 2 * space };
}

const within = (box: Box, { x, y }: Point): Point => ({ x: x - box.x, y: y - box.y });

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The entries of comments (Table 170) */
function comment({ contents, author, opacity }: CommentOptions) {
  const now = PdfString.ofDate(new Date());

  return {
    Contents: contents === undefined ? undefined : PdfString.ofText(contents),
    T: author === undefined ? undefined : PdfString.ofText(author),
    CA: opacity,
    CreationDate: now,
    M: now,
  };
}
