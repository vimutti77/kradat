import type { PdfPage } from "../document/page";
import type { Canvas } from "../graphics/canvas";
import { type Color, colorFrom } from "../graphics/color";
import { drawGroup } from "../graphics/draw-group";
import { type Box, boxFromArray, type Point } from "../graphics/matrix";
import type { Tag } from "../graphics/tags";
import { parseDate } from "../syntax/date";
import { type PdfDict, PdfName, PdfRef, PdfString, type PdfValue, toDict } from "../syntax/values";
import type { Quad } from "../text/page-text";
import type { ReplyOptions } from "./annotations";
import { drawAppearance, HIDDEN, NO_VIEW } from "./appearance";
import { fileName, PdfAttachment } from "./attached-file";
import type { Destination } from "./destination";
import { drawMarkup, type MarkupStyle } from "./markup";
import { shapeOf } from "./shapes";
import { destinationOf, type LinkTarget, setTarget, urlOf } from "./target";

/** What an annotation is. The names are those of PDF files (ISO 32000-1, table 169) */
export type AnnotationType =
  /** A link */
  | "Link"
  /** A note: a small sign that shows a text */
  | "Text"
  /** A text box */
  | "FreeText"
  /** Text that is marked */
  | MarkupStyle
  /** A stamp */
  | "Stamp"
  /** A line or an arrow */
  | "Line"
  /** A rectangle, also one that is not square */
  | "Square"
  /** An ellipse, also one that is not round */
  | "Circle"
  /** An area with any number of corners */
  | "Polygon"
  /** A line with corners */
  | "PolyLine"
  /** What somebody wrote or drew by hand */
  | "Ink"
  /** A sign for where text is to be added */
  | "Caret"
  /** A file that belongs to a place on the page */
  | "FileAttachment"
  /** Any other name that a file has */
  | (string & Record<never, never>);

/**
 * Something on top of a page that is not a part of it, such as a link or a comment. Get them from
 * `page.annotations`.
 */
export class PdfAnnotation {
  /** @internal */
  constructor(
    /** The page that it is on */
    readonly page: PdfPage,
    /** The object of the annotation, for what this class does not cover */
    readonly dict: PdfDict,
  ) {}

  /** The reference to its object, if it has one of its own. */
  get ref(): PdfRef | undefined {
    return this.page.context.objects.refOf(this.dict);
  }

  /** What it is, such as `Link` or `Highlight`. */
  get type(): AnnotationType {
    return this.dict.name("Subtype") ?? "";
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

  /** When it was made, if the file says so. */
  get created(): Date | undefined {
    return parseDate(this.dict.text("CreationDate"));
  }

  /** When it was changed for the last time, if the file says so. */
  get modified(): Date | undefined {
    return parseDate(this.dict.text("M"));
  }

  /** Its color, if the file says one. */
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

    return dict && this.page.annotations.of(dict);
  }

  /** The answers to this comment, but not the answers to those. */
  get replies(): PdfAnnotation[] {
    return this.page.annotations.where(dict => answeredBy(dict) === this.dict);
  }

  /**
   * Answer it. Viewers list the answers with the comment, and show nothing of them on the page. If the
   * comment belongs together with another one, such as a line through a text with the text that takes
   * its place, the answer can be for the other one, which viewers look at.
   *
   * @param contents The text of the answer
   */
  reply(contents: string, options: ReplyOptions = {}): PdfAnnotation {
    return this.page.annotations.addReply(this, contents, options);
  }

  /** The file of a comment that has one, as `addFile()` makes them. It is not in `pdf.attachments`. */
  get file(): PdfAttachment | undefined {
    const file = this.type === "FileAttachment" ? this.dict.dict("FS") : undefined;

    return file?.has("EF") ? new PdfAttachment(fileName("", file), file) : undefined;
  }

  /** Remove it from the page, with the answers to it. */
  remove(): void {
    removeAll(this.page, [this]);
  }

  /**
   * Make what it looks like a part of the page, and remove the annotation with its answers, and its
   * file if it has one. Gives false, and changes nothing, if nobody can say how it looks.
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

    // Viewers only list most answers. If they were gone, nothing on the page would have their text
    if (this.replyTo && !(this.visible && this.box.width > 0 && this.box.height > 0)) {
      return false;
    }

    if (drawAppearance(page, dict, () => this.flatTag)) {
      return true;
    }

    // Some programs leave it to the viewer how it looks
    const draw = this.usualLook();

    if (draw && this.visible) {
      const layer = dict.ref("OC");

      drawGroup(page, { layer: layer && { ref: layer }, tag: this.flatTag }, draw);
    }

    return draw !== undefined;
  }

  /** What it is for screen readers when it is a part of the page */
  private get flatTag(): Tag {
    const { type, contents, dict } = this;
    const { tags } = this.page.context;
    const isText = type === "FreeText";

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

    return draw && (canvas => drawGroup(canvas, { opacity }, draw));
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
    const { objects, list } = this.page.context;
    const catalog = objects.trailer.dict("Root");

    return catalog && destinationOf(this.dict, catalog, list.pages);
  }

  /**
   * Let it lead to somewhere else.
   *
   * @param target A web address as `{ url }`, or a place in the document, such as `{ page }`
   */
  setTarget(target: LinkTarget): void {
    setTarget(this.dict, target, this.page.context);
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
  // The window that shows the text of a comment is an annotation too (12.5.6.14)
  const gone = new Set<PdfDict | undefined>(
    annotations.flatMap(({ dict }) => [dict, dict.dict("Popup") ?? dict]),
  );
  const isGone = (item: PdfValue): boolean => {
    const other = toDict(item);

    return (
      other !== undefined &&
      [other, other.dict("Parent"), other.dict("IRT")].some(dict => dict && gone.has(dict))
    );
  };
  const all = page.dict.array("Annots") ?? [];

  // Answers can have answers, which go with them
  for (let known = -1; known < gone.size;) {
    known = gone.size;
    all.filter(isGone).forEach(item => gone.add(toDict(item)));
  }

  page.dict.set("Annots", orNothing(all.filter(item => !isGone(item))));

  for (const ref of new Set([...annotations.map(({ ref }) => ref), ...all.filter(isGone)])) {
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

export function toAnnotation(page: PdfPage, dict: PdfDict): PdfAnnotation {
  switch (dict.name("Subtype")) {
    case "Link":
      return new PdfLink(page, dict);
    case "Highlight":
    case "Underline":
    case "StrikeOut":
    case "Squiggly":
      return new PdfTextMarkup(page, dict);
    default:
      return new PdfAnnotation(page, dict);
  }
}
