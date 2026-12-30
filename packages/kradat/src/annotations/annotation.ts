import type { PdfPage } from "../document/page";
import { type Color, colorFrom } from "../graphics/color";
import { type Box, boxFromArray, type Point } from "../graphics/matrix";
import { parseDate } from "../syntax/date";
import { PdfError, reportValue } from "../syntax/errors";
import { canSet } from "../syntax/options";
import { deref, PdfDict, PdfRef, PdfString, type PdfValue, toDict } from "../syntax/values";
import { type Quad, quadsOf } from "../text/page-text";
import { HIDDEN, NO_VIEW } from "./appearance";
import { attachmentOf, type PdfAttachment } from "./attached-file";
import type { Destination } from "./destination";
import { type MarkupStyle } from "./markup";
import { innerBoxOf, lookOf } from "./shapes";
import { destinationOf, urlOf } from "./target";
import { redrawTextBox } from "./text-box";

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

/** Draws a text box with another text. Gives false if there are no letters for it */
export type RedrawTextBox = (annotation: PdfAnnotation, text: string) => boolean;

/**
 * Something on top of a page that is not a part of it, such as a link or a comment. Get them with
 * `getAnnotations()`.
 */
export class PdfAnnotation {
  /** @internal For a text box that was just added, which still knows its fonts */
  redraw?: RedrawTextBox;

  /** @internal */
  constructor(
    /** The page that it is on */
    readonly page: PdfPage,
    /** The object of the annotation, for what the functions do not cover */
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

  /**
   * Where it is on the page. For a rectangle or an ellipse, that is what it was drawn around: half of its line is
   * outside of it
   */
  get box(): Readonly<Box> {
    const { dict } = this;
    const isShape = this.type === "Square" || this.type === "Circle";
    const rect =
      (isShape ? innerBoxOf(dict, Math.max(0, lookOf(dict, 1).strokeWidth) / 2) : undefined) ??
      boxFromArray(dict.numbers("Rect"));

    return (
      (rect && this.page.matrix.inverse?.applyToBox(rect)) ?? { x: 0, y: 0, width: 0, height: 0 }
    );
  }

  /**
   * The parts of the page that it is about, with one for each line of marked text. If the file does not
   * say them, it is the `box`. So functions such as `extractTextIn()` and `redact()` take it as an area.
   */
  get quads(): readonly Quad[] {
    const { inverse } = this.page.matrix;
    const numbers = this.dict.numbers("QuadPoints") ?? [];
    const quads: Quad[] = [];

    for (let i = 0; inverse && i + 8 <= numbers.length; i += 8) {
      const point = (at: number): Point =>
        inverse.apply({ x: numbers[i + at * 2], y: numbers[i + at * 2 + 1] });

      quads.push(toQuad([point(0), point(1), point(2), point(3)]));
    }

    return quads.length > 0 ? quads : [...quadsOf(this.box)];
  }

  /** The text of a comment, or a description of anything else. */
  get contents(): string | undefined {
    return this.dict.text("Contents");
  }

  set contents(value: string | undefined) {
    const { context } = this.page;

    if (!canSet(value, "text or nothing", "contents of a comment", context)) {
      return;
    }

    const redraw = this.redraw ?? context.redrawTextBox;

    this.checkThere();
    // Its text is on the page as well
    if (this.type === "FreeText" && redraw?.(this, value ?? "") === false) {
      reportValue(
        context,
        "No font of the document has all letters for the text box. Remove it, and add another one with a font",
        ". It stays as it was",
      );

      return;
    }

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
    if (!canSet(value, "text or nothing", "author of a comment", this.page.context)) {
      return;
    }

    this.checkThere();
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

  /**
   * The color of a sign or a mark, or of the text in a text box, if the file says one. Lines and shapes have a
   * `stroke` and a `fill`
   */
  get color(): Color | undefined {
    if (this.type === "FreeText") {
      return textColorIn(this.dict);
    }

    return SHAPES.has(this.type) ? undefined : colorFrom(this.dict.numbers("C"));
  }

  /** The color of a line, or of the line around a shape. Undefined for others, and if there is none. */
  get stroke(): Color | undefined {
    return SHAPES.has(this.type) ? colorFrom(this.dict.numbers("C")) : undefined;
  }

  /** The color of the area of a shape or a text box, or inside of the ends of a line, if there is one. */
  get fill(): Color | undefined {
    return SHAPES.has(this.type)
      ? colorFrom(this.dict.numbers("IC"))
      : this.type === "FreeText"
        ? colorFrom(this.dict.numbers("C"))
        : undefined;
  }

  /** Whether viewers show it. */
  get visible(): boolean {
    return (this.flags & (HIDDEN | NO_VIEW)) === 0;
  }

  set visible(value: boolean) {
    if (!canSet(value, "no text", "visible of a comment", this.page.context)) {
      return;
    }

    this.checkThere();
    this.dict.set("F", value ? this.flags & ~(HIDDEN | NO_VIEW) : this.flags | HIDDEN);
  }

  /** The comment that this one is an answer to. */
  get replyTo(): PdfAnnotation | undefined {
    const dict = answeredBy(this.dict);

    return dict && annotationOf(this.page, dict);
  }

  /** The answers to this comment, but not the answers to those. */
  get replies(): readonly PdfAnnotation[] {
    return annotationsWhere(this.page, dict => answeredBy(dict) === this.dict);
  }

  /** The file, if it has one, as `addFileAnnotation()` adds them. It is not among those of `getAttachments()`. */
  get file(): PdfAttachment | undefined {
    const file = this.type === "FileAttachment" ? this.dict.dict("FS") : undefined;

    return file?.has("EF") ? attachmentOf(file, this.page.context, undefined) : undefined;
  }

  /** The web address that it leads to, if it is a link to one. */
  get url(): string | undefined {
    return this.type === "Link" ? urlOf(this.dict) : undefined;
  }

  /** Where it leads to in this document, if it is a link to that. */
  get destination(): Readonly<Destination> | undefined {
    const { objects, list } = this.page.context;
    const catalog = this.type === "Link" ? objects.trailer.dict("Root") : undefined;

    return catalog && destinationOf(this.dict, catalog, list);
  }

  /** @internal */
  get opacity(): number {
    return Math.min(1, Math.max(0, this.dict.number("CA") ?? 1));
  }

  /** @internal Tell that nobody will see a change, because the annotation or its page was removed. */
  checkThere(): void {
    const { page, dict } = this;

    if (page.isRemoved || !annotationOf(page, dict)) {
      reportValue(
        page.context,
        `The ${this.type} is not on a page of the document`,
        ". Nobody will see the change",
      );
    }
  }

  private get flags(): number {
    return this.dict.number("F") ?? 0;
  }

  private touch(): void {
    this.dict.set("M", PdfString.ofDate(new Date()));
  }
}

/** What has a line, and what is inside of it (12.5.6.7 to 12.5.6.13) */
const SHAPES: ReadonlySet<string> = new Set([
  ...["Line", "Square", "Circle", "Polygon", "PolyLine", "Ink"],
]);

/** What `/DA` says about the color: the last one counts. Undefined if it says nothing. */
function textColorIn(dict: PdfDict): Color | undefined {
  const source = String.fromCharCode(...(dict.string("DA")?.bytes ?? []));
  const last = [...source.matchAll(/((?:[-+.\d]+\s+)+)(?:rg|g|k)(?=\s|$)/g)].at(-1);

  return colorFrom(last?.[1].trim().split(/\s+/).map(Number));
}

/** An area that leads to another place when someone clicks on it. */
export class PdfLink extends PdfAnnotation {}

/** Text that is highlighted, underlined or crossed out. */
export class PdfTextMarkup extends PdfAnnotation {}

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

/** Links and comments on a page. Form fields are not among them: get them with `getFields()`. */
export function getAnnotations(page: PdfPage): PdfAnnotation[] {
  // Only for those who can change them, because it takes all that draws text
  page.context.redrawTextBox = redrawTextBox;

  return annotationsWhere(page, () => true);
}

/**
 * Remove an annotation from its page, with the answers to it. Nothing happens if it is not there anymore.
 *
 * @param annotation One of this page, such as from `getAnnotations()`
 */
export function removeAnnotation(page: PdfPage, annotation: PdfAnnotation): void {
  if (isOnPage(page, annotation)) {
    removeAll(page, [annotation]);
  }
}

/** Whether an annotation is still on its page. An error if that is not the page that the caller names. */
export function isOnPage(page: PdfPage, annotation: PdfAnnotation): boolean {
  if (annotation.page !== page) {
    throw new PdfError("foreign-object", "The annotation is on another page");
  }

  return annotationOf(page, annotation.dict) !== undefined;
}

/** The annotation with this dictionary, if it is on the page. */
export function annotationOf(page: PdfPage, dict: PdfDict): PdfAnnotation | undefined {
  const annots = page.dict.array("Annots") ?? [];

  // Most are objects of their own, and that is quick to see
  return annots.includes(page.context.objects.refOf(dict) ?? dict)
    ? toAnnotation(page, dict)
    : undefined;
}

/**
 * Those with the dictionaries that are looked for. A page can have thousands, so nothing is made for
 * the others.
 */
export function annotationsWhere(
  page: PdfPage,
  isWanted: (dict: PdfDict) => boolean,
): PdfAnnotation[] {
  const annotations: PdfAnnotation[] = [];

  for (const item of page.dict.array("Annots") ?? []) {
    const dict = deref(item);

    if (dict instanceof PdfDict && isWanted(dict)) {
      const annotation = toAnnotation(page, dict);

      if (annotation) {
        annotations.push(annotation);
      }
    }
  }

  return annotations;
}

/** It is always the same object. Undefined for what is an annotation only in files */
function toAnnotation(page: PdfPage, dict: PdfDict): PdfAnnotation | undefined {
  let annotation = page.known.get(dict);

  if (!annotation) {
    switch (dict.name("Subtype") ?? "") {
      // The last one is only the window that shows the text of another annotation
      case "":
      case "Widget":
      case "Popup":
        return undefined;
      case "Link":
        annotation = new PdfLink(page, dict);
        break;
      case "Highlight":
      case "Underline":
      case "StrikeOut":
      case "Squiggly":
        annotation = new PdfTextMarkup(page, dict);
        break;
      default:
        annotation = new PdfAnnotation(page, dict);
    }

    page.known.set(dict, annotation);
  }

  return annotation;
}
