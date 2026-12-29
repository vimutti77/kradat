import type { PdfPage } from "../document/page";
import type { Drawable, EllipseOptions, Placement } from "../graphics/canvas";
import { type Color, componentsOf } from "../graphics/color";
import { findNoPlace, PlaceError } from "../graphics/content";
import { drawGroup } from "../graphics/draw-group";
import { drawObject, sizeFor } from "../graphics/draw-image";
import { drawPath, drawRectangle, NO_RADIUS } from "../graphics/draw-shapes";
import { drawText } from "../graphics/draw-text";
import { firstColor } from "../graphics/gradient";
import { type Box, boxAround, boxToArray, Matrix, type Point } from "../graphics/matrix";
import type { PdfStamp } from "../graphics/stamp";
import type { PdfTag } from "../graphics/tags";
import { layOut, type TextContent, type TextOptions } from "../graphics/text-layout";
import { opacityOf, strokeOf } from "../graphics/values";
import { PdfError } from "../syntax/errors";
import {
  deref,
  type DictEntries,
  PdfDict,
  PdfName,
  type PdfRef,
  PdfString,
  toDict,
} from "../syntax/values";
import { type Area, type Quad, quadsOf } from "../text/page-text";
import { PdfAnnotation, PdfLink, PdfTextMarkup, removeAll, toAnnotation } from "./annotation";
import { newAppearance, PRINT } from "./appearance";
import { type AttachOptions, newFile } from "./attached-file";
import { writeDefaultAppearance } from "./default-appearance";
import { drawMarkup, markupColor, type MarkupStyle, markupStyleOf } from "./markup";
import { scaleOf, shapeOf } from "./shapes";
import { type LinkTarget, setTarget, urlOf } from "./target";

/** What all comments have in common. */
export interface CommentOptions {
  /** The text that viewers show for it */
  contents?: string;
  /** Who wrote it */
  author?: string;
  /** From 0 for invisible to 1. Defaults to 1 */
  opacity?: number;
  /** The tag to put it in, for screen readers. Only documents with tags have that */
  tag?: PdfTag;
}

export interface LinkOptions {
  /** Where it leads to, in words. In documents with tags, it is the web address by default */
  contents?: string;
  /** The tag of the text of the link, or the one to put the link in */
  tag?: PdfTag;
}

export interface MarkupOptions extends CommentOptions {
  /** How to mark the text. Defaults to `Highlight` */
  style?: MarkupStyle;
  /** The color of the mark. Defaults to yellow for highlights, and to red for lines */
  color?: Color;
}

export interface NoteOptions extends CommentOptions, Point {
  /** The text that viewers show for it */
  contents: string;
  /** The color of the sign. Defaults to yellow */
  color?: Color;
}

export interface TextBoxOptions extends Omit<CommentOptions, "contents">, TextOptions, Point {
  /** In points. Defaults to what the text needs */
  width?: number;
  /** In points. Defaults to what the text needs */
  height?: number;
  /** Space between the text and the edge, in points. Defaults to 4 */
  padding?: number;
  /** The color of the area. Without it, people see the page behind the text */
  fill?: Color;
  /** The color of the edge. Without it, there is none */
  stroke?: Color;
  /** How wide the edge is, in points. Defaults to 1 */
  strokeWidth?: number;
}

/** How a file is put on a page. */
export interface FileCommentOptions extends CommentOptions, AttachOptions, Point {
  /** The text that viewers show for it. Defaults to the `description`, or the name of the file */
  contents?: string;
  /** The color of the paper clip. Defaults to dark gray */
  color?: Color;
}

export interface ReplyOptions {
  /** Who wrote the answer */
  author?: string;
}

export interface StampOptions
  extends CommentOptions, Omit<Placement, "blend" | "rotate" | "opacity" | "tag" | "alt"> {}

/** What is at an end of a line. The names are those of PDF files (ISO 32000-1, table 176). */
export type LineEnd =
  /** Two lines that meet at the end */
  | "OpenArrow"
  /** A triangle with its tip at the end */
  | "ClosedArrow"
  /** An open arrow the other way round, whose tip is towards the line */
  | "ROpenArrow"
  /** A closed arrow the other way round, whose tip is towards the line */
  | "RClosedArrow"
  /** A circle around the end */
  | "Circle"
  /** A square around the end */
  | "Square"
  /** A square that stands on a corner, around the end */
  | "Diamond"
  /** A short line across the end */
  | "Butt"
  /** A short line across the end that leans to one side */
  | "Slash";

export interface OutlineOptions extends CommentOptions {
  /** The color of the line. Defaults to red, or to no line for an area with a `fill` */
  stroke?: Color;
  /** How wide the line is, in points. Defaults to 1 */
  strokeWidth?: number;
  /**
   * Lengths of dashes and of the gaps between them, in turns, such as `[4, 2]`. Without it, the
   * line has no gaps
   */
  dash?: readonly number[];
}

export interface PolyLineCommentOptions extends OutlineOptions {
  /** What is where the line starts, such as `Circle`. Without it, there is nothing */
  start?: LineEnd;
  /** What is where the line ends, such as `ClosedArrow`. Without it, there is nothing */
  end?: LineEnd;
  /** The color inside of a closed `start` or `end`. Defaults to that of the line */
  fill?: Color;
}

export interface LineCommentOptions extends PolyLineCommentOptions {
  /** Where the line starts */
  from: Point;
  /** Where the line ends */
  to: Point;
}

export interface ShapeCommentOptions extends OutlineOptions {
  /** The color of the area. Without it, people see the page inside of the line */
  fill?: Color;
}

/** Notes have the same size in all viewers */
const NOTE_SIZE = 20;
const CLIP =
  "M 14 6 V 13.5 A 4 4 0 0 1 6 13.5 V 5 A 2.75 2.75 0 0 1 11.5 5 V 13 A 1.25 1.25 0 0 1 9 13 V 6.5";

const LINE_COLOR = markupColor("Line");

/** The space that a line needs on each side of its points, as a multiple of its width: half of it is there */
const EDGE = 0.5;
/** Sharp corners are longer than the line is wide, up to 10 times (8.4.3.5) */
const CORNERS = 5;
/** Arrows are as large as the line is wide, and those at the end of a short one go beyond its start */
const ENDS = 10.5;

/**
 * Links and comments on a page. Form fields are not among them, but in `pdf.form`, although they
 * are annotations in PDF files too.
 */
export class PdfAnnotations implements Iterable<PdfAnnotation> {
  private readonly known = new WeakMap<PdfDict, PdfAnnotation>();

  /** @internal */
  constructor(private readonly page: PdfPage) {}

  /** How many there are. */
  get size(): number {
    return this.all.length;
  }

  [Symbol.iterator](): Iterator<PdfAnnotation> {
    return this.all[Symbol.iterator]();
  }

  /**
   * Let an area lead to a web address, or to a place in the document.
   *
   * @param area A box, or what `find()` gives, to make a link of text
   * @param target A web address as `{ url }`, or a place in the document, such as `{ page }`
   */
  addLink(area: Area, target: LinkTarget, { contents, tag }: LinkOptions = {}): PdfLink {
    const { context } = this.page;
    const quads = quadsOf(area);

    return this.add(PdfLink, "Link", boxAround(quads.flat()), tag, ({ dict }) => {
      setTarget(dict, target, context);

      const words = contents ?? (context.tags && urlOf(dict));

      assign(dict, {
        // Without it, viewers draw a frame
        Border: [0, 0, 0],
        QuadPoints: "quads" in area ? this.quadPoints(quads) : undefined,
        Contents: words === undefined ? undefined : PdfString.ofText(words),
      });
    });
  }

  /**
   * Highlight, underline or cross out text.
   *
   * @param area What `find()` gives, or a box
   */
  addMarkup(area: Area, options: MarkupOptions = {}): PdfTextMarkup {
    const { context } = this.page;
    const style = markupStyleOf(options.style, context);
    const { color = markupColor(style) } = options;
    const quads = quadsOf(area);
    const box = boxAround(quads.flat());

    return this.addComment(
      PdfTextMarkup,
      style,
      box,
      options,
      () => ({ C: [...componentsOf(color, context)], QuadPoints: this.quadPoints(quads) }),
      (look, { annotation, opacity }) =>
        drawMarkup(
          look,
          quads.map(([a, b, c, d]) => [
            within(box, a),
            within(box, b),
            within(box, c),
            within(box, d),
          ]),
          { style, color: annotation.color, opacity },
        ),
    );
  }

  /** Put a small sign on the page that shows a text when someone points to it. */
  addNote({ x, y, color = "#ffe100", ...options }: NoteOptions): PdfAnnotation {
    return this.addComment(
      PdfAnnotation,
      "Text",
      { x, y, width: NOTE_SIZE, height: NOTE_SIZE },
      options,
      () => ({ C: [...componentsOf(color, this.page.context)], Name: PdfName.of("Note") }),
      (look, { annotation, opacity }) =>
        drawGroup(look, { opacity }, () => {
          drawPath(look, "M 2 2 H 18 V 13 L 13 18 H 2 Z", {
            fill: annotation.color,
            stroke: "#333",
            join: "round",
          });
          drawPath(look, "M 18 13 H 13 V 18", { stroke: "#333", join: "round" });
          drawPath(look, "M 5 6 H 15 M 5 9 H 15 M 5 12 H 10", { stroke: "#333" });
        }),
    );
  }

  /**
   * Put a paper clip on the page with a file, which people can open and save.
   *
   * @param name What the file is called, such as `prices.csv`
   * @param data The bytes of the file
   */
  addFile(
    name: string,
    data: Uint8Array,
    { x, y, color = "#333", ...options }: FileCommentOptions,
  ): PdfAnnotation {
    const { context } = this.page;
    const { contents = options.description ?? name } = options;

    return this.addComment(
      PdfAnnotation,
      "FileAttachment",
      { x, y, width: NOTE_SIZE, height: NOTE_SIZE },
      { ...options, contents },
      () => ({
        C: [...componentsOf(color, context)],
        Name: PdfName.of("Paperclip"),
        FS: context.objects.add(newFile(name, data, options, context)),
      }),
      (look, { annotation, opacity }) =>
        drawPath(look, CLIP, { stroke: annotation.color, strokeWidth: 1.5, opacity, cap: "round" }),
    );
  }

  /** @internal See `PdfAnnotation.reply()`. */
  addReply(comment: PdfAnnotation, contents: string, { author }: ReplyOptions): PdfAnnotation {
    const { type, box } = comment;
    const { context, matrix } = this.page;
    const items = this.page.dict.array("Annots") ?? [];
    // Viewers look for the answers to a group at its first comment (12.5.6.2)
    const first = comment.dict.name("RT") === "Group" ? comment.dict.dict("IRT") : undefined;
    const dict = first && this.of(first) ? first : comment.dict;
    const problem =
      type === "Link"
        ? "A link cannot have answers"
        : items.some(item => toDict(item) === dict)
          ? undefined
          : "The comment is not on the page anymore, so it cannot have answers";

    return this.add(
      PdfAnnotation,
      "Text",
      problem
        ? new PdfError("invalid-use", problem)
        : { x: box.x + box.width / 2, y: box.y + box.height / 2, width: 0, height: 0 },
      undefined,
      (reply, place) =>
        assign(reply.dict, {
          ...entriesOf({ contents, author }),
          Name: PdfName.of("Comment"),
          IRT: this.refTo(dict),
          RT: PdfName.of("R"),
          // Without a look, Chrome and Firefox would draw a sign over the comment, although it has no size
          AP: new PdfDict({ N: newAppearance(context, place, matrix).ref }),
        }),
      this.endOf(dict),
    );
  }

  /** The last answer to a comment, or to its last answer. The comment if there is none. */
  private endOf(comment: PdfDict): PdfDict {
    const seen = new Set([comment]);
    let last = comment;

    for (;;) {
      const next = this.of(last)?.replies.at(-1)?.dict;

      // Damaged files can have comments that answer each other
      if (!next || seen.has(next)) {
        return last;
      }

      seen.add(next);
      last = next;
    }
  }

  /** Put text on the page that people can move and change, unlike that of `drawText()`. */
  addTextBox(content: TextContent, options: TextBoxOptions): PdfAnnotation {
    const { x, y, padding = 4, fill, stroke, author, opacity, tag, ...style } = options;
    const { context, matrix } = this.page;
    const { strokeWidth = 1 } = strokeOf({ strokeWidth: options.strokeWidth }, context);
    const inner = (size: number | undefined) => size && Math.max(0, size - 2 * padding);
    const layout = layOut(
      content,
      // Nothing in it can have a link, so nothing should look like one
      { ...style, width: inner(options.width), height: inner(options.height), linkStyle: false },
      context,
    );
    const width = options.width ?? layout.width + 2 * padding;
    const height = options.height ?? layout.height + 2 * padding;
    const line = stroke ? strokeWidth : 0;
    // A text without a width is aligned to its position, and can be to the left of it
    const left = Math.min(0, ...layout.lines.map(line => line.x));
    const { size = 12 } = style;
    const contents =
      typeof content === "string"
        ? content
        : content.map(run => (typeof run === "string" ? run : run.text)).join("");

    return this.addComment(
      PdfAnnotation,
      "FreeText",
      { x, y, width, height },
      { contents, author, opacity, tag },
      () => ({
        // Which font it is written with again when someone changes it (12.5.6.6)
        DA: writeDefaultAppearance(
          {
            font: undefined,
            size: (size > 0 ? size : 12) * scaleOf(matrix),
            // That cannot be a gradient
            color: firstColor(style.color) ?? "#000",
          },
          // Whoever has to know that the color is none hears of it when the text is drawn
          { report: () => {} },
        ),
        Q: ["left", "center", "right"].indexOf(style.align ?? "left") || undefined,
        C: fill && [...componentsOf(fill, context)],
        BS: new PdfDict({ W: line * scaleOf(matrix) }),
      }),
      (look, { annotation, opacity }) =>
        drawGroup(look, { opacity }, () => {
          if (fill || stroke) {
            drawRectangle(look, {
              x: line / 2,
              y: line / 2,
              width: width - line,
              height: height - line,
              fill: annotation.color,
              stroke,
              strokeWidth: line,
            });
          }

          drawText(look, layout, { x: padding - left, y: padding });
        }),
    );
  }

  /** Draw a line that people can move and remove, unlike that of `drawLine()`. */
  addLine({ from, to, ...options }: LineCommentOptions): PdfAnnotation {
    return this.addOpenLine("Line", [from, to], options);
  }

  /**
   * Draw a line with corners that people can move and remove, such as an arrow around something.
   *
   * @param points Where the line starts, its corners, and where it ends
   */
  addPolyLine(points: readonly Point[], options: PolyLineCommentOptions = {}): PdfAnnotation {
    return this.addOpenLine(
      "PolyLine",
      points.length < 2 ? new PdfError("invalid-use", "A line needs two points or more") : points,
      options,
    );
  }

  /** Draw a rectangle that people can move and remove, unlike that of `drawRectangle()`. */
  addRectangle({ x, y, width, height, ...options }: Box & ShapeCommentOptions): PdfAnnotation {
    const corners = [
      { x, y },
      { x: x + width, y: y + height },
    ];

    return this.addShape("Square", corners, options, EDGE);
  }

  /** Draw a circle or an ellipse around `x` and `y` that people can move and remove. */
  addEllipse(
    options: Pick<EllipseOptions, "x" | "y" | "radius" | "radiusX" | "radiusY"> &
      ShapeCommentOptions,
  ): PdfAnnotation {
    const { x, y, radius, radiusX = radius, radiusY = radius, ...others } = options;
    const corners =
      radiusX === undefined || radiusY === undefined
        ? new PdfError("invalid-use", NO_RADIUS)
        : [
            { x: x - radiusX, y: y - radiusY },
            { x: x + radiusX, y: y + radiusY },
          ];

    return this.addShape("Circle", corners, others, EDGE);
  }

  /**
   * Draw an area with any number of corners that people can move and remove.
   *
   * @param points Its corners, three or more
   */
  addPolygon(points: readonly Point[], options: ShapeCommentOptions = {}): PdfAnnotation {
    return this.addShape(
      "Polygon",
      points.length < 3
        ? new PdfError("invalid-use", "An area needs three corners or more")
        : points,
      options,
      CORNERS,
      () => ({ Vertices: this.numbersOf(points) }),
    );
  }

  /**
   * Draw what somebody wrote or drew by hand, which people can move and remove.
   *
   * @param lines The points of each line. One with a single point is a dot, and one without is left out
   */
  addInk(lines: ReadonlyArray<readonly Point[]>, options: OutlineOptions = {}): PdfAnnotation {
    // People can touch a screen without drawing anything
    const drawn = lines.filter(points => points.length > 0);

    return this.addShape(
      "Ink",
      drawn.length === 0
        ? new PdfError("invalid-use", "There is no line with a point in it")
        : drawn.flat(),
      options,
      EDGE,
      () => ({ InkList: drawn.map(points => this.numbersOf(points)) }),
    );
  }

  /**
   * Put a stamp on the page that people can move and remove, unlike with `drawStamp()`.
   *
   * @param stamp What `createStamp()` has made
   */
  addStamp(stamp: Drawable, options: StampOptions): PdfAnnotation {
    const { x, y, fit } = options;
    const size = sizeFor(stamp, options);

    return this.addComment(
      PdfAnnotation,
      "Stamp",
      { x, y, ...size },
      options,
      () => ({}),
      (look, { opacity }) => drawObject(look, stamp, { x: 0, y: 0, ...size, fit, opacity }),
    );
  }

  /**
   * Make what the annotations look like a part of the page, so that nobody can change them. Links and
   * files stay, because nobody could open them after that. So does what the file does not say the look
   * of: the result has those. Answers go or stay with their comment.
   */
  flatten(): PdfAnnotation[] {
    const annotations = this.all.filter(({ type, file }) => type !== "Link" && !file);
    const drawn = new Set(annotations.filter(annotation => annotation.draw()));
    const left = annotations.filter(annotation => !drawn.has(annotation) && !annotation.replyTo);

    removeAll(this.page, [...drawn]);

    return left;
  }

  /** @internal The annotation with this dictionary, if it is on this page */
  of(dict: PdfDict): PdfAnnotation | undefined {
    const annots = this.page.dict.array("Annots") ?? [];
    const { objects } = this.page.context;

    // Most are objects of their own, and that is quick to see
    return annots.includes(objects.refOf(dict) ?? dict) ? this.wrap(dict) : undefined;
  }

  /**
   * @internal Those with the dictionaries that are looked for. A page can have thousands, so nothing is made
   * for the others.
   */
  where(isWanted: (dict: PdfDict) => boolean): PdfAnnotation[] {
    const annotations: PdfAnnotation[] = [];

    for (const item of this.page.dict.array("Annots") ?? []) {
      const dict = deref(item);

      if (dict instanceof PdfDict && isWanted(dict)) {
        const annotation = this.wrap(dict);

        if (annotation) {
          annotations.push(annotation);
        }
      }
    }

    return annotations;
  }

  private get all(): PdfAnnotation[] {
    return this.where(() => true);
  }

  /** Undefined for what is an annotation only in files. */
  private wrap(dict: PdfDict): PdfAnnotation | undefined {
    let annotation = this.known.get(dict);

    // A popup is only the window that shows the text of another one
    if (!annotation && !["Widget", "Popup", ""].includes(dict.name("Subtype") ?? "")) {
      annotation = toAnnotation(this.page, dict);
      this.known.set(dict, annotation);
    }

    return annotation;
  }

  /**
   * Make an annotation, and put it on the page. If something is wrong with its place, and that is no reason
   * to stop, it is not there.
   *
   * @param complete Gives it what it has besides. Not called for one without a place
   */
  private add<T extends PdfAnnotation>(
    Kind: new (page: PdfPage, dict: PdfDict) => T,
    type: string,
    place: Box | PdfError,
    tag: PdfTag | undefined,
    complete: (annotation: T, box: Box) => void,
    after?: PdfDict,
  ): T {
    const { page } = this;
    const { context } = page;
    const dict = new PdfDict({ Type: PdfName.of("Annot"), Subtype: PdfName.of(type) });
    const annotation = new Kind(page, dict);
    const box = place instanceof PdfError ? place : checkPlace(place);

    if (box instanceof PdfError) {
      context.report(box, [box.message], ". It is not added to the page");

      return annotation;
    }

    if (tag) {
      context.tags?.checkAnnotation(tag);
    }

    assign(dict, { Rect: boxToArray(page.matrix.applyToBox(box)), P: page.ref, F: PRINT });
    complete(annotation, box);
    context.tags?.addAnnotation(dict, page, tag, after);
    page.dict.set("Annots", [
      ...(page.dict.array("Annots") ?? []),
      context.objects.refOf(dict) ?? context.objects.add(dict),
    ]);
    this.known.set(dict, annotation);

    return annotation;
  }

  /** Add a comment, and draw it for viewers that do not know what it looks like. */
  private addComment<T extends PdfAnnotation>(
    Kind: new (page: PdfPage, dict: PdfDict) => T,
    type: string,
    place: Box | PdfError,
    options: CommentOptions,
    entries: () => DictEntries,
    draw: (look: PdfStamp, comment: { annotation: T; box: Box; opacity?: number }) => void,
  ): T {
    const { context, matrix } = this.page;

    return this.add(Kind, type, place, options.tag, (annotation, box) => {
      const opacity = opacityOf(options.opacity, context);
      const look = newAppearance(context, box, matrix);

      assign(annotation.dict, {
        ...entriesOf({ ...options, opacity }),
        ...entries(),
        AP: new PdfDict({ N: look.ref }),
      });
      draw(look, { annotation, box, opacity });
    });
  }

  private addOpenLine(
    type: "Line" | "PolyLine",
    points: readonly Point[] | PdfError,
    { start, end, fill, ...options }: PolyLineCommentOptions,
  ): PdfAnnotation {
    const { stroke = LINE_COLOR } = options;
    const hasEnds = start !== undefined || end !== undefined;

    return this.addShape(
      type,
      points,
      { ...options, stroke, fill: hasEnds ? (fill ?? stroke) : undefined },
      hasEnds ? ENDS : type === "Line" ? EDGE : CORNERS,
      () => ({
        [type === "Line" ? "L" : "Vertices"]:
          points instanceof PdfError ? undefined : this.numbersOf(points),
        LE: hasEnds ? [start, end].map(name => PdfName.of(name ?? "None")) : undefined,
      }),
    );
  }

  /**
   * Add a shape that viewers know how to draw.
   *
   * @param space How much space its line needs around the points, as a multiple of its width
   */
  private addShape(
    type: string,
    points: readonly Point[] | PdfError,
    given: ShapeCommentOptions,
    space: number,
    entries: () => DictEntries = () => ({}),
  ): PdfAnnotation {
    const { context, matrix } = this.page;
    const options = strokeOf(given, context);
    const { fill, stroke = fill ? undefined : LINE_COLOR, strokeWidth = 1, dash } = options;
    const width = stroke ? strokeWidth : 0;
    // Files have lengths in the units of the page, which are larger than a point on some
    const unit = scaleOf(matrix);

    return this.addComment(
      PdfAnnotation,
      type,
      points instanceof PdfError ? points : around(points, width * space),
      options,
      () => ({
        // Without a line, viewers would draw a black one
        C: stroke ? [...componentsOf(stroke, context)] : [],
        IC: fill && [...componentsOf(fill, context)],
        BS: new PdfDict({
          W: width * unit,
          S: PdfName.of(dash?.length ? "D" : "S"),
          D: dash?.length ? dash.map(length => length * unit) : undefined,
        }),
        ...entries(),
      }),
      (look, { annotation: { dict }, box, opacity }) => {
        const toLook = matrix.inverse?.then(Matrix.translate(-box.x, -box.y));
        const draw = toLook && shapeOf(dict, toLook);

        if (draw) {
          drawGroup(look, { opacity }, draw);
        }
      },
    );
  }

  /** The reference to an annotation, which some files have themselves in the list of the page */
  private refTo(annotation: PdfDict): PdfRef {
    const { context, dict } = this.page;
    const known = context.objects.refOf(annotation);

    if (known) {
      return known;
    }

    const ref = context.objects.add(annotation);

    dict.set(
      "Annots",
      dict.array("Annots")?.map(item => (item === annotation ? ref : item)),
    );

    return ref;
  }

  /** Points as PDF files have them */
  private numbersOf(points: readonly Point[]): number[] {
    return points.flatMap(point => {
      const { x, y } = this.page.matrix.apply(point);

      return [x, y];
    });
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

/** Gives the box again if it is one that a file can have. */
function checkPlace(box: Box): Box | PdfError {
  const noPlace = findNoPlace([box.x, box.y, box.width, box.height]);

  return noPlace === undefined ? box : new PlaceError(noPlace);
}

function assign(dict: PdfDict, entries: DictEntries): void {
  for (const [key, value] of Object.entries(entries)) {
    dict.set(key, value);
  }
}

/** The box around points, with some space on all sides. */
function around(points: readonly Point[], space: number): Box {
  const { x, y, width, height } = boxAround(points);

  return { x: x - space, y: y - space, width: width + 2 * space, height: height + 2 * space };
}

const within = (box: Box, { x, y }: Point): Point => ({ x: x - box.x, y: y - box.y });

/** The entries of comments (Table 170) */
function entriesOf({ contents, author, opacity }: CommentOptions) {
  const now = PdfString.ofDate(new Date());

  return {
    Contents: contents === undefined ? undefined : PdfString.ofText(contents),
    T: author === undefined ? undefined : PdfString.ofText(author),
    CA: opacity,
    CreationDate: now,
    M: now,
  };
}
