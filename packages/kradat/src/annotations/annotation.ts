import type { PdfPage } from "../document/page";
import { type Color, colorFrom } from "../graphics/color";
import { type Box, boxFromArray, type Point } from "../graphics/matrix";
import { placedIn, viewOf } from "../graphics/places";
import { parseDate } from "../syntax/date";
import { PdfError, reportValue } from "../syntax/errors";
import { needKind } from "../syntax/options";
import { deref, PdfDict, PdfRef, PdfString, type PdfValue, toDict } from "../syntax/values";
import { type Quad, quadsOf } from "../text/page-text";
import { HIDDEN, NO_VIEW } from "./appearance";
import { attachmentOf, type PdfAttachment } from "./attached-file";
import { readGivenLook } from "./default-appearance";
import { type MarkupStyle } from "./markup";
import { RemovedAnnotations } from "./removed-annotations";
import { innerBoxOf, lookOf } from "./shapes";
import { type LinkTarget, targetIn } from "./target";

/**
 * The type of an annotation. The names are those of PDF files (ISO 32000-1, table 169). Damaged
 * files can have other types, which TypeScript does not know
 */
export type AnnotationType =
  /** A link */
  | "Link"
  /** A note: an icon that shows a text */
  | "Text"
  /** A text box */
  | "FreeText"
  /** Marked text */
  | MarkupStyle
  /** A stamp */
  | "Stamp"
  /** A line or an arrow */
  | "Line"
  /** A rectangle, including those that are not square */
  | "Square"
  /** An ellipse, including those that are not round */
  | "Circle"
  /** A polygon: an area with any number of corners */
  | "Polygon"
  /** A line with corners */
  | "PolyLine"
  /** Lines that somebody wrote or drew by hand */
  | "Ink"
  /** A mark for text to insert */
  | "Caret"
  /** A file that belongs to a place on the page */
  | "FileAttachment"
  /** An area to redact */
  | "Redact"
  /** A watermark, which is printed in the same place on every paper size */
  | "Watermark"
  /** A sound */
  | "Sound"
  /** A film */
  | "Movie"
  /** An area that plays a film or other media */
  | "Screen"
  /** A film, a sound or other media, in a newer format */
  | "RichMedia"
  /** A 3D object */
  | "3D"
  /** Data for a 3D view */
  | "Projection"
  /** A printer's mark, such as where to cut */
  | "PrinterMark"
  /** Overlapping colors in print, which avoid gaps between them (trapping) */
  | "TrapNet";

/** Draws a text box with another text. Gives false if there are no letters for it */
export type RedrawTextBox = (annotation: PdfAnnotation, text: string) => void;

/**
 * Something on top of a page that is not part of its content, such as a link or a comment. Get the
 * annotations of a page with `getAnnotations()`.
 */
export class PdfAnnotation<T extends AnnotationType = AnnotationType> {
  /** @internal For a text box that was just added, which still knows its fonts */
  redraw?: RedrawTextBox;

  /** @internal */
  constructor(
    /** The page of the annotation */
    readonly page: PdfPage,
    /** The raw object of the annotation, for everything that the functions do not cover */
    readonly dict: PdfDict,
  ) {}

  /** The reference to the raw object, if it has one */
  get ref(): PdfRef | undefined {
    return this.page.context.objects.refOf(this.dict);
  }

  /** The type, such as `Link` or `Highlight` */
  get type(): T {
    return (this.dict.name("Subtype") ?? "") as T;
  }

  /**
   * The position on the page. For a rectangle or an ellipse, this is the box that it was drawn
   * with, so half of its line is outside
   */
  get box(): Readonly<Box> {
    const { dict } = this;
    const isShape = this.type === "Square" || this.type === "Circle";
    const rect =
      (isShape ? innerBoxOf(dict, Math.max(0, lookOf(dict, 1).strokeWidth) / 2) : undefined) ??
      boxFromArray(dict.numbers("Rect"));

    return placedIn(
      viewOf(this.page),
      (rect && this.page.matrix.inverse?.applyToBox(rect)) ?? { x: 0, y: 0, width: 0, height: 0 },
    );
  }

  /**
   * The marked areas of the page, one for each line of text. If the file does not have them, this
   * is the `box`. So you can pass an annotation as an area to functions such as `extractTextIn()`
   * and `redact()`.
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

    if (quads.length === 0) {
      quads.push(...quadsOf(this.box));
    }

    placedIn(viewOf(this.page), quads, ...quads);

    return quads;
  }

  /** The text of a comment, or a description of any other annotation */
  get contents(): string | undefined {
    return this.dict.text("Contents");
  }

  /** The author */
  get author(): string | undefined {
    return this.dict.text("T");
  }

  /** The date when it was created, if the file has it */
  get created(): Date | undefined {
    return parseDate(this.dict.text("CreationDate"));
  }

  /** The date of the last change, if the file has it */
  get modified(): Date | undefined {
    return parseDate(this.dict.text("M"));
  }

  /**
   * The color of an icon or a mark, or of the text in a text box, if the file has one. Lines and
   * shapes have a `stroke` and a `fill` instead
   */
  get color(): Color | undefined {
    if (this.type === "FreeText") {
      return readGivenLook(this.dict.string("DA")).color;
    }

    return SHAPES.has(this.type) ? undefined : colorFrom(this.dict.numbers("C"));
  }

  /**
   * The color of a line, or of the line around a shape. Undefined if there is none, and for other
   * annotations.
   */
  get stroke(): Color | undefined {
    return SHAPES.has(this.type) ? colorFrom(this.dict.numbers("C")) : undefined;
  }

  /**
   * The color of the area of a shape or a text box, or inside the ends of a line. Undefined if
   * there is none.
   */
  get fill(): Color | undefined {
    return SHAPES.has(this.type)
      ? colorFrom(this.dict.numbers("IC"))
      : this.type === "FreeText"
        ? colorFrom(this.dict.numbers("C"))
        : undefined;
  }

  /** Whether viewers show it */
  get visible(): boolean {
    return ((this.dict.number("F") ?? 0) & (HIDDEN | NO_VIEW)) === 0;
  }

  /** The comment that this reply belongs to */
  get replyTo(): AnyAnnotation | undefined {
    const dict = answeredBy(this.dict);

    return dict && annotationOf(this.page, dict);
  }

  /** The replies to this comment, without the replies to those */
  get replies(): readonly AnyAnnotation[] {
    return annotationsWhere(this.page, dict => answeredBy(dict) === this.dict);
  }

  /**
   * The file of an annotation from `addFileAnnotation()`. `getAttachments()` does not return this
   * file.
   */
  get file(): PdfAttachment | undefined {
    const file = this.type === "FileAttachment" ? this.dict.dict("FS") : undefined;

    return file?.has("EF") ? attachmentOf(file, this.page.context, undefined) : undefined;
  }

  /**
   * What a link opens: a place with its `page`, or a `url`. Undefined if the link does something else, such as opening another
   * PDF file. The action is then in `dict`.
   */
  get target(): Readonly<LinkTarget> | undefined {
    return this.type === "Link" ? targetIn(this.dict, this.page.context) : undefined;
  }

  /** @internal */
  get opacity(): number {
    return Math.min(1, Math.max(0, this.dict.number("CA") ?? 1));
  }
}

/** What has a line, and what is inside of it (12.5.6.7 to 12.5.6.13) */
const SHAPES: ReadonlySet<string> = new Set([
  ...["Line", "Square", "Circle", "Polygon", "PolyLine", "Ink"],
]);

/** A link: an area that opens another place when people click on it. */
export class PdfLink extends PdfAnnotation<"Link"> {}

/** Text that is highlighted, underlined or crossed out */
export class PdfTextMarkup extends PdfAnnotation<MarkupStyle> {}

/** An annotation of any type. Its `type` tells you which one. */
export type AnyAnnotation =
  PdfLink | PdfTextMarkup | PdfAnnotation<Exclude<AnnotationType, "Link" | MarkupStyle>>;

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
 *
 * @returns All that are gone
 */
export function removeAll(
  page: PdfPage,
  annotations: readonly PdfAnnotation[],
): ReadonlySet<PdfDict> {
  const { context } = page;
  // The window that shows the text of a comment is an annotation too (12.5.6.14)
  const gone = new Set<PdfDict>(
    annotations.flatMap(({ dict }) => [dict, dict.dict("Popup") ?? dict]),
  );
  const all = page.dict.array("Annots") ?? [];
  // What belongs to another one goes with it: the window, and answers
  const below = new Map<PdfDict, PdfDict[]>();

  for (const dict of all.flatMap(item => toDict(item) ?? [])) {
    for (const above of [dict.dict("Parent"), dict.dict("IRT")]) {
      if (above) {
        const others = below.get(above) ?? [];

        others.push(dict);
        below.set(above, others);
      }
    }
  }

  // Answers can have answers. A set goes on with what is added to it
  for (const dict of gone) {
    below.get(dict)?.forEach(other => gone.add(other));
  }

  const isGone = (item: PdfValue): boolean => {
    const dict = toDict(item);

    return dict !== undefined && gone.has(dict);
  };

  page.dict.set("Annots", orNothing(all.filter(item => !isGone(item))));

  for (const ref of new Set([...annotations.map(({ ref }) => ref), ...all.filter(isGone)])) {
    if (ref instanceof PdfRef) {
      (context.removedAnnotations ??= new RemovedAnnotations(context)).add(ref, page.dict);
    }
  }

  return gone;
}

const orNothing = <T>(items: T[]): T[] | undefined => (items.length > 0 ? items : undefined);

/** What a comment answers. Some only belong together, such as a line through a text and a new one */
const answeredBy = (dict: PdfDict): PdfDict | undefined =>
  dict.name("RT") === "Group" ? undefined : dict.dict("IRT");

/**
 * Get the links and comments of a page. Form fields are not included: get them with `getFields()`.
 */
export const getAnnotations = (page: PdfPage): AnyAnnotation[] =>
  annotationsWhere(page, () => true);

/**
 * Remove an annotation from its page, together with its replies. Nothing happens if it is not on
 * the page anymore.
 *
 * @param annotation An annotation of this page, such as from `getAnnotations()`
 */
export function removeAnnotation(page: PdfPage, annotation: PdfAnnotation): void {
  if (isOnPage(page, annotation)) {
    page.context.noteRemoval("annotation", annotation.dict);
    removeAll(page, [annotation]);
  }
}

/** Whether an annotation is still on its page. An error if that is not the page that the caller names. */
export function isOnPage(page: PdfPage, annotation: PdfAnnotation): boolean {
  needKind(annotation, "object", "annotation");

  if (annotation.page !== page) {
    throw new PdfError("foreign-object", "The annotation is on another page");
  }

  return annotationOf(page, annotation.dict) !== undefined;
}

/** The annotation with this dictionary, if it is on the page. */
export function annotationOf(page: PdfPage, dict: PdfDict): AnyAnnotation | undefined {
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
): AnyAnnotation[] {
  const annotations: AnyAnnotation[] = [];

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
function toAnnotation(page: PdfPage, dict: PdfDict): AnyAnnotation | undefined {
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
        annotation = new PdfAnnotation(page, dict) as AnyAnnotation;
    }

    page.known.set(dict, annotation);
  }

  return annotation;
}
