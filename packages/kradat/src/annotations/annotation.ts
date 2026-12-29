import type { PdfPage } from "../document/page";
import type { Canvas } from "../graphics/canvas";
import { type Color, colorFrom } from "../graphics/color";
import { type Box, boxFromArray, type Point } from "../graphics/matrix";
import type { Tag } from "../graphics/tags";
import { parseDate } from "../syntax/date";
import { deref, PdfDict, PdfName, PdfRef, PdfString, type PdfValue } from "../syntax/values";
import type { Quad } from "../text/page-text";
import { drawAppearance, HIDDEN, NO_VIEW } from "./appearance";
import type { Destination } from "./destination";
import { drawMarkup, type MarkupStyle } from "./markup";
import { shapeOf } from "./shapes";
import { destinationOf, type LinkTarget, setTarget, urlOf } from "./target";

/** The names that PDF files have for kinds of annotations, where they are not the ones used here */
const TYPES: Record<string, string> = {
  Text: "note",
  FreeText: "textBox",
  StrikeOut: "strikeout",
};

/** What an annotation is. Others than these are named as in PDF files, with a small first letter. */
export type AnnotationType =
  | "link"
  | "note"
  | "textBox"
  | MarkupStyle
  | "stamp"
  | "line"
  | "square"
  | "circle"
  | "polygon"
  | "polyLine"
  | "ink"
  | "fileAttachment"
  | (string & Record<never, never>);

/**
 * Something on top of a page that is not a part of it, such as a link or a comment. Get them from
 * `page.annotations`.
 */
export class PdfAnnotation {
  /** @internal */
  constructor(
    readonly page: PdfPage,
    /** The object of the annotation, for what this class does not cover */
    readonly dict: PdfDict,
  ) {}

  get ref(): PdfRef | undefined {
    return this.page.context.objects.refOf(this.dict);
  }

  get type(): AnnotationType {
    return typeOf(this.dict);
  }

  /** Where it is on the page. */
  get box(): Box {
    const rect = boxFromArray(this.dict.numbers("Rect"));

    return (
      (rect && this.page.matrix.inverse?.applyToBox(rect)) ?? { x: 0, y: 0, width: 0, height: 0 }
    );
  }

  /** The text of a comment, or a description of anything else. */
  get contents(): string | undefined {
    return this.dict.text("Contents");
  }

  set contents(value: string | undefined) {
    this.dict.set("Contents", value === undefined ? undefined : PdfString.ofText(value));
    // The same text with its formatting, which viewers would go on to show
    this.dict.delete("RC");
    this.touch();
  }

  /** Who wrote it. */
  get author(): string | undefined {
    return this.dict.text("T");
  }

  set author(value: string | undefined) {
    this.dict.set("T", value === undefined ? undefined : PdfString.ofText(value));
    this.touch();
  }

  get created(): Date | undefined {
    return parseDate(this.dict.text("CreationDate"));
  }

  get modified(): Date | undefined {
    return parseDate(this.dict.text("M"));
  }

  get color(): Color | undefined {
    return colorFrom(this.dict.numbers("C"));
  }

  /** Whether viewers show it. */
  get visible(): boolean {
    return (this.flags & (HIDDEN | NO_VIEW)) === 0;
  }

  set visible(value: boolean) {
    this.dict.set("F", value ? this.flags & ~(HIDDEN | NO_VIEW) : this.flags | HIDDEN);
  }

  /** The comment that this one is an answer to. */
  get replyTo(): PdfAnnotation | undefined {
    const dict = answeredBy(this.dict);

    return dict && [...this.page.annotations].find(other => other.dict === dict);
  }

  /** The answers to this comment, but not the answers to those. */
  get replies(): PdfAnnotation[] {
    return [...this.page.annotations].filter(({ dict }) => answeredBy(dict) === this.dict);
  }

  /** Remove it from the page, with the answers to it. */
  remove(): void {
    removeAll(this.page, [this]);
  }

  /**
   * Make what it looks like a part of the page, and remove the annotation. Gives false, and
   * changes nothing, if nobody can say how it looks.
   */
  flatten(): boolean {
    const isDrawn = this.draw();

    if (isDrawn) {
      this.remove();
    }

    return isDrawn;
  }

  /** @internal Draw what it looks like on the page. Gives false if nobody can say it. */
  draw(): boolean {
    const { page, dict } = this;

    if (drawAppearance(page, dict, () => this.flatTag)) {
      return true;
    }

    // Some programs leave it to the viewer how it looks
    const draw = this.usualLook();

    if (draw && this.visible) {
      const layer = dict.ref("OC");

      page.drawGroup({ layer: layer && { ref: layer }, tag: this.flatTag }, draw);
    }

    return draw !== undefined;
  }

  /** What it is for screen readers when it is a part of the page */
  private get flatTag(): Tag {
    const { type, contents, dict } = this;
    const { tags } = this.page.context;
    const isText = type === "textBox";

    if (!tags || !(isText || contents)) {
      return "Artifact";
    }

    const tag = tags.tagOf(dict);

    if (tag.dict.name("S") === "Annot") {
      tag.dict
        .set("S", PdfName.of(isText ? "P" : "Figure"))
        .set("Alt", isText ? undefined : dict.raw("Contents"));
    }

    return tag;
  }

  /** How viewers draw it if the file does not say how it looks. */
  protected usualLook(): ((canvas: Canvas) => void) | undefined {
    const { page, dict, opacity } = this;
    const draw = page.matrix.inverse && shapeOf(dict, page.matrix.inverse);

    return draw && (canvas => canvas.drawGroup({ opacity }, draw));
  }

  protected get opacity(): number {
    return Math.min(1, Math.max(0, this.dict.number("CA") ?? 1));
  }

  private get flags(): number {
    return this.dict.number("F") ?? 0;
  }

  private touch(): void {
    this.dict.set("M", PdfString.ofDate(new Date()));
  }
}

/** An area that leads to another place when someone clicks on it. */
export class PdfLink extends PdfAnnotation {
  /** The web address that it leads to. */
  get url(): string | undefined {
    return urlOf(this.dict);
  }

  /** Where it leads to in this document. */
  get destination(): Destination | undefined {
    const { objects, pages } = this.page.context;
    const catalog = objects.trailer.dict("Root");

    return catalog && destinationOf(this.dict, catalog, pages());
  }

  /** Let it lead to somewhere else. */
  setTarget(target: LinkTarget): void {
    setTarget(this.dict, target, this.page.context.objects);
  }
}

/** Text that is highlighted, underlined or crossed out. */
export class PdfTextMarkup extends PdfAnnotation {
  /** The parts of the page that are marked, with one for each line of the text. */
  get quads(): Quad[] {
    const { inverse } = this.page.matrix;
    const numbers = this.dict.numbers("QuadPoints") ?? [];
    const quads: Quad[] = [];

    for (let i = 0; inverse && i + 8 <= numbers.length; i += 8) {
      const point = (at: number): Point =>
        inverse.apply({ x: numbers[i + at * 2], y: numbers[i + at * 2 + 1] });

      quads.push(toQuad([point(0), point(1), point(2), point(3)]));
    }

    return quads;
  }

  protected override usualLook(): (canvas: Canvas) => void {
    const { type: style, color, quads, opacity } = this;

    return canvas => {
      drawMarkup(canvas, quads, { style, color, opacity });
    };
  }
}

/**
 * The corners of a marked area. The specification goes around it from the bottom left, but
 * nearly all programs write both ends of the top, and then both of the bottom.
 */
function toQuad([a, b, c, d]: readonly [Point, Point, Point, Point]): Quad {
  const isAround = (b.x - a.x) * (d.x - c.x) + (b.y - a.y) * (d.y - c.y) < 0;
  const [topLeft, topRight, bottomRight, bottomLeft] = isAround ? [d, c, b, a] : [a, b, d, c];
  // Some begin with the bottom. The way down is to the right of the way along the text
  const isUpright =
    (topRight.x - topLeft.x) * (bottomLeft.y - topLeft.y) -
      (topRight.y - topLeft.y) * (bottomLeft.x - topLeft.x) >=
    0;

  return isUpright
    ? [topLeft, topRight, bottomRight, bottomLeft]
    : [bottomLeft, bottomRight, topRight, topLeft];
}

/**
 * Take annotations off a page, with the answers to them. All at once, because each time takes a
 * look at everything that is there.
 */
export function removeAll(page: PdfPage, annotations: readonly PdfAnnotation[]): void {
  const { objects, tags } = page.context;
  const refs = new Set<PdfValue | undefined>(annotations.flatMap(({ ref }) => ref ?? []));
  // The window that shows the text of a comment is an annotation too (12.5.6.14)
  const dicts = new Set<PdfValue>(
    annotations.flatMap(({ dict }) => [dict, dict.dict("Popup") ?? dict]),
  );
  const isGone = (item: PdfValue): boolean => {
    const other = deref(item);

    return (
      dicts.has(other) ||
      (other instanceof PdfDict && (refs.has(other.raw("Parent")) || refs.has(other.raw("IRT"))))
    );
  };
  const all = page.dict.array("Annots") ?? [];

  // Answers can have answers, which go with them
  for (let known = -1; known < refs.size;) {
    known = refs.size;
    all.filter(item => item instanceof PdfRef && isGone(item)).forEach(ref => refs.add(ref));
  }

  page.dict.set("Annots", orNothing(all.filter(item => !isGone(item))));

  for (const ref of refs) {
    if (ref instanceof PdfRef) {
      objects.remove(ref);
      tags?.removed();
    }
  }
}

const orNothing = <T>(items: T[]): T[] | undefined => (items.length > 0 ? items : undefined);

/** What a comment answers. Some only belong together, such as a line through a text and a new one */
const answeredBy = (dict: PdfDict): PdfDict | undefined =>
  dict.name("RT") === "Group" ? undefined : dict.dict("IRT");

export function typeOf(dict: PdfDict): AnnotationType {
  const name = dict.name("Subtype") ?? "";

  return TYPES[name] ?? name.charAt(0).toLowerCase() + name.slice(1);
}

export function toAnnotation(page: PdfPage, dict: PdfDict): PdfAnnotation {
  switch (typeOf(dict)) {
    case "link":
      return new PdfLink(page, dict);
    case "highlight":
    case "underline":
    case "strikeout":
    case "squiggly":
      return new PdfTextMarkup(page, dict);
    default:
      return new PdfAnnotation(page, dict);
  }
}
