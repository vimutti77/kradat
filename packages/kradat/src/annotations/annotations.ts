import type { PdfPage } from "../document/page";
import { type Drawable, type Placement, sizeFor } from "../graphics/canvas";
import { type Color, componentsOf } from "../graphics/color";
import { firstColor } from "../graphics/gradient";
import { type Box, boxAround, boxToArray, type Point } from "../graphics/matrix";
import type { PdfStamp } from "../graphics/stamp";
import type { PdfTag } from "../graphics/tags";
import { layoutText, type TextContent, type TextOptions } from "../graphics/text-layout";
import { deref, PdfDict, PdfName, PdfString } from "../syntax/values";
import { type Area, type Quad, quadsOf } from "../text/page-text";
import {
  type PdfAnnotation,
  PdfLink,
  PdfTextMarkup,
  removeAll,
  toAnnotation,
  typeOf,
} from "./annotation";
import { newAppearance, PRINT } from "./appearance";
import { writeDefaultAppearance } from "./default-appearance";
import { drawMarkup, markupColor, type MarkupStyle } from "./markup";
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
  /** How to mark the text. Defaults to `highlight` */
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

export interface StampOptions
  extends CommentOptions, Omit<Placement, "blend" | "rotate" | "opacity" | "tag" | "alt"> {}

/** Notes have the same size in all viewers */
const NOTE_SIZE = 20;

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
    const quads = quadsOf(area);
    const dict = this.newDict("Link", boxAround(quads.flat()), {
      // Without it, viewers draw a frame
      Border: [0, 0, 0],
      QuadPoints: "quads" in area ? this.quadPoints(quads) : undefined,
    });

    setTarget(dict, target, this.page.context.objects);

    const words = contents ?? (this.page.context.tags && urlOf(dict));

    if (words !== undefined) {
      dict.set("Contents", PdfString.ofText(words));
    }

    return this.add(new PdfLink(this.page, dict), tag);
  }

  /**
   * Highlight, underline or cross out text.
   *
   * @param area What `find()` gives, or a box
   */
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
      options.tag,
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
      options.tag,
    );
  }

  /** Put text on the page that people can move and change, unlike that of `drawText()`. */
  addTextBox(content: TextContent, options: TextBoxOptions): PdfAnnotation {
    const {
      x,
      y,
      padding = 4,
      fill,
      stroke,
      strokeWidth,
      author,
      opacity,
      tag,
      ...style
    } = options;
    const { context } = this.page;
    const inner = (size: number | undefined) => size && Math.max(0, size - 2 * padding);
    const layout = layoutText(
      content,
      // Nothing in it can have a link, so nothing should look like one
      { ...style, width: inner(options.width), height: inner(options.height), linkStyle: false },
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
              // That cannot be a gradient
              color: firstColor(style.color) ?? "#000",
            }),
            Q: ["left", "center", "right"].indexOf(style.align ?? "left") || undefined,
            C: fill && [...componentsOf(fill)],
            BS: new PdfDict({ W: line }),
            AP: new PdfDict({ N: stamp.ref }),
          },
        ),
      ),
      tag,
    );
  }

  /**
   * Put a stamp on the page that people can move and remove, unlike with `drawStamp()`.
   *
   * @param stamp What `pdf.createStamp()` has made
   */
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
      options.tag,
    );
  }

  /**
   * Make what the annotations look like a part of the page, so that nobody can change them. Links
   * stay, and so does what the file does not say the look of: the result has those.
   */
  flatten(): PdfAnnotation[] {
    const annotations = this.all.filter(({ type }) => type !== "link");
    const drawn = new Set(annotations.filter(annotation => annotation.draw()));

    removeAll(this.page, [...drawn]);

    return annotations.filter(annotation => !drawn.has(annotation));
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

  private add<T extends PdfAnnotation>(annotation: T, tag: PdfTag | undefined): T {
    const { dict, context } = this.page;

    if (tag) {
      context.tags?.checkAnnotation(tag);
    }

    context.tags?.addAnnotation(annotation.dict, this.page, tag);
    dict.set("Annots", [
      ...(dict.array("Annots") ?? []),
      context.objects.refOf(annotation.dict) ?? context.objects.add(annotation.dict),
    ]);
    this.known.set(annotation.dict, annotation);

    return annotation;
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
