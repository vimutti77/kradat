/** Takes parts of pages out of the document for good. */

import {
  annotationsWhere,
  getAnnotations,
  PdfAnnotation,
  removeAll,
} from "../annotations/annotation";
import { formOf } from "../forms/form";
import { removeFieldsAt } from "../forms/remove-field";
import { type Color, colorOf } from "../graphics/color";
import type { DrawingContext } from "../graphics/context";
import { drawPath } from "../graphics/draw-shapes";
import { boxFromArray, Matrix, type Point } from "../graphics/matrix";
import { Region } from "../graphics/region";
import type { PdfTag } from "../graphics/tags";
import type { FontChoice } from "../graphics/text-layout";
import { PdfError, whatIs } from "../syntax/errors";
import { optionsOf } from "../syntax/options";
import { PdfDict, PdfStream, type PdfValue, toDict } from "../syntax/values";
import { type Area, type Quad, quadsOf } from "../text/page-text";
import type { PdfDocument } from "./document";
import { type AreaChanges, AreaEditor, type Place } from "./edit-area";
import { forgetCopies, forgetObjects } from "./forget-objects";
import { PdfPage } from "./page";
import { countMarks, pageContent, pageResources } from "./page-content";
import { between, drawLabel, type Label, labelOf } from "./redact-label";
import { optionsForMark } from "./redact-mark";
import { changeTags } from "./redact-tags";

/**
 * The look of an area after its content is removed. An annotation of the type `Redact`, which marks
 * an area in a viewer, can define all of this itself. These options then replace its settings.
 */
export interface RedactOptions {
  /** The color that covers the area, or `false` for none. Defaults to black */
  fill?: Color | false;
  /**
   * The text to write on each area, such as `[Name]`, or `false` for none. If there is not enough
   * space, the text gets smaller. Without it, there is only the color
   */
  text?: string | false;
  /**
   * The font of the text. If you pass several fonts, Kradat writes each letter with the first font
   * that has it. Defaults to Helvetica
   */
  font?: FontChoice | readonly FontChoice[];
  /**
   * The size of the text in points, or `auto` to fill the area. If the text does not fit, it gets
   * smaller. Defaults to `auto`
   */
  fontSize?: number | "auto";
  /** The color of the text. Defaults to white or black, whichever is easier to read on `fill` */
  color?: Color;
  /** The alignment of the text in the area. Defaults to `left` */
  align?: "left" | "center" | "right";
}

/** An area of a page, such as a match of `findText()` */
export type AreaOnPage = Area & { readonly page: PdfPage };

/** What can have a picture of a page, its text once more, or the file that it was made from */
const COPIES = ["Thumb", "PieceInfo", "Metadata", "AF"];
/** How much of a comment or a link has to be free on each side, because their boxes have some room */
const MARGIN = 0.15;

/**
 * Permanently remove everything in some areas of the pages, and cover them. This includes invisible
 * text, lines, the pixels of images, comments, links and form fields. It does not include the
 * title, the bookmarks and the attachments.
 *
 * An invalid area, such as one with `NaN` or on a page of another document, is always an error,
 * also in production. Nothing is removed then, so that you never get a file that still contains the
 * content.
 *
 * @param areas Matches of `findText()`, or boxes with their `page`
 * @example
 * k.redact(pdf, k.findText(pdf, /\d{3}-\d{2}-\d{4}/));
 */
export function redact(
  pdf: PdfDocument,
  areas: AreaOnPage | readonly AreaOnPage[] | undefined,
  options?: RedactOptions,
): void;
/**
 * Permanently remove everything in some areas of one page.
 *
 * @param page The page with the area
 * @param area A box, or matches of `findText()` for this page
 * @example
 * k.redact(page, { x: 400, y: 40, width: 150, height: 60 });
 */
export function redact(
  page: PdfPage,
  area: Area | readonly Area[] | undefined,
  options?: RedactOptions,
): void;
export function redact(
  target: PdfDocument | PdfPage,
  areas: Area | readonly Area[] | undefined,
  options: RedactOptions = {},
): void {
  options = optionsOf(options, target.context);

  // Without TypeScript, it could be the areas, and then nobody would know that nothing was removed
  if (!target?.context) {
    throw new PdfError(
      "invalid-use",
      "The first argument of redact() has to be a document or a page. Nothing was removed",
    );
  }

  const pages = new Map<PdfPage, CoveredPlace[]>();
  let usual: Cover | undefined;

  // Without an area, nothing was found
  for (const area of areas === undefined ? [] : [areas].flat()) {
    const page = pageOf(target, area);
    const place = placeOf(area, page);
    // All this is before anything is removed, so that nothing is left half done if there is an error
    const cover =
      area instanceof PdfAnnotation && area.type === "Redact"
        ? coverOf(optionsForMark(area, options), target.context)
        : (usual ??= coverOf(options, target.context));

    const known = pages.get(page);

    if (known) {
      known.push({ place, cover });
    } else {
      pages.set(page, [{ place, cover }]);
    }
  }

  const gone = new Set([...pages].flatMap(([page, places]) => redactPage(page, places)));

  if (gone.size > 0) {
    // Files can have the same comment on several pages, and it says there what nobody should read anymore
    for (const page of target.context.list.pages) {
      leaveOut(page, gone);
    }
  }
}

interface CoveredPlace {
  place: Place;
  cover: Cover;
}

/** What is drawn on the areas */
interface Cover {
  fill: Color | false;
  label: Label | undefined;
}

function coverOf(options: RedactOptions, context: DrawingContext): Cover {
  const { fill = "#000" } = options;
  const color = fill === false ? fill : (colorOf(fill, context) ?? "#000");

  return { fill: color, label: labelOf(options, color, context) };
}

/**
 * The page that an area is on. If it says another one than the caller, nobody knows which of them has what
 * has to go.
 */
function pageOf(target: PdfDocument | PdfPage, area: Area): PdfPage {
  if (typeof area !== "object" || area === null) {
    throw new PdfError(
      "invalid-use",
      `The area has to be an object, and cannot be ${whatIs(area)}. Nothing was removed`,
    );
  }

  const own = "page" in area && area.page instanceof PdfPage ? area.page : undefined;
  const page = target instanceof PdfPage ? target : own;

  if (!page) {
    throw new PdfError(
      "invalid-use",
      "The area does not say on which page it is. Nothing was removed",
    );
  }

  if ((own && own !== page) || page.context !== target.context) {
    throw new PdfError(
      "foreign-object",
      `The area is on ${own === page ? "a page of another document" : "another page"}. Nothing was removed`,
    );
  }

  return page;
}

/** @returns The comments, links and places of fields that were there, with what belongs to them */
function redactPage(page: PdfPage, places: readonly CoveredPlace[]): PdfDict[] {
  const { context, dict, entry } = page;
  const quads = places.flatMap(({ place }) => place);
  const labeled = places.flatMap(({ place, cover: { label } }) =>
    label && place.length > 0 ? [{ place, label }] : [],
  );

  if (quads.length === 0) {
    return [];
  }

  context.settle();

  const region = new Region(quads);
  const content = pageContent(dict);
  const resources = pageResources(entry);
  const changes: AreaChanges = {
    ...{ replaced: new Map(), copies: new Map(), words: new Set() },
    ...{ parts: [], added: [], places: new Map() },
    // Before anything gets a number, because objects that come later have some already
    nextNumber: labeled.length > 0 && context.tags ? countMarks(content, resources) : 0,
  };
  const editor = new AreaEditor({
    ...{ region, changes, context },
    resources,
    ...{ width: page.width, height: page.height, matrix: Matrix.identity },
    fonts: context.fontCache,
    labels:
      labeled.length > 0
        ? new Map(labeled.flatMap(({ place }) => place.map(quad => [quad, place])))
        : undefined,
  });
  // This can fail, so nothing is changed before it
  const left = editor.apply(content, page.matrix.inverse ?? Matrix.identity, dict);

  const gone = removeAnnotations(page, region);

  if (left) {
    dict
      .set("Contents", context.objects.add(new PdfStream(new PdfDict(), left.content)))
      .set("Resources", left.resources);
    page.restart();
    changeTags(page, changes);
    [...changes.replaced.keys(), ...changes.words].forEach(object => context.gone.add(object));
    context.forgetObjects = forgetObjects;
  }

  COPIES.forEach(key => dict.delete(key));
  forgetCopies(context);

  context.revision++;
  context.isCleaned = true;

  for (const { place, cover } of places) {
    const { fill } = cover;

    for (const [a, b, c, d] of place) {
      if (fill === false) {
        break;
      }

      const path = [a, b, c, d].map(({ x, y }) => `${x} ${y}`).join(" L ");

      drawPath(page, `M ${path} Z`, { fill, ...(context.tags && { tag: "Artifact" as const }) });
    }
  }

  // Each goes right behind what it is about, so the last one is the first
  const tags = labeled.toReversed().map(({ place }) => tagIn(page, place, changes));

  labeled.forEach(({ place, label }, i) => drawLabel(page, place, label, tags.at(-1 - i)));

  return gone;
}

/** A tag for the text on an area, where screen readers had what is gone. Undefined for one at the end of all. */
function tagIn({ context }: PdfPage, place: Place, changes: AreaChanges): PdfTag | undefined {
  const part = changes.places.get(place);

  return part && context.tags?.addInPlaceOf(part, toDict(changes.replaced.get(part.owner)));
}

/** Where an area is. If it is nowhere, nobody knows what to remove. */
function placeOf(area: Area, page: PdfPage): Place {
  const quads = quadsOf(area, page);

  if ("width" in area && (area.width === 0 || area.height === 0)) {
    throw new PdfError(
      "invalid-use",
      `The area cannot be ${area.width} × ${area.height} large. Nothing was removed`,
    );
  }

  for (const quad of quads) {
    const numbers = quad.flatMap(({ x, y }) => [x, y]);

    if (!numbers.every(number => Number.isFinite(number))) {
      throw new PdfError(
        "invalid-use",
        `The area has invalid corners: ${numbers.join(" ")}. Nothing was removed`,
      );
    }
  }

  // The same area can be there twice, and then something is written on it twice
  return quads.map(quad => [...quad]);
}

/** Comments, links and form fields can say what was there. */
function removeAnnotations(page: PdfPage, region: Region): PdfDict[] {
  const { context, dict, matrix } = page;
  const toPage = matrix.inverse ?? Matrix.identity;
  const isGone = (annotation: PdfDict): boolean => {
    const box = boxFromArray(annotation.numbers("Rect"));

    return box !== undefined && isIn(quadsOf(toPage.applyToBox(box))[0]);
  };
  const isIn = ([a, b, c, d]: Quad): boolean => {
    const at = (x: number, y: number): Point => between(between(a, b, x), between(d, c, x), y);
    const far = 1 - MARGIN;

    return region.touches([at(MARGIN, MARGIN), at(far, MARGIN), at(far, far), at(MARGIN, far)]);
  };

  // With the answers to them
  const comments = removeAll(
    page,
    // What marks the end of a line and the start of the next has a box around both of them
    getAnnotations(page).filter(({ dict: comment, quads }) => isGone(comment) || quads.some(isIn)),
  );

  const items = dict.array("Annots") ?? [];
  const widgets = new Set(
    items
      .map(toDict)
      .filter(item => item !== undefined)
      .filter(item => item.name("Subtype") === "Widget" && isGone(item)),
  );

  // All places of a field show the same value, so they all go
  removeFieldsAt(formOf(context), widgets);

  // Damaged files can have some that do not belong to a field
  leaveOut(page, widgets);

  return [...comments, ...widgets];
}

/** Take annotations off a page. */
function leaveOut(page: PdfPage, gone: ReadonlySet<PdfDict>): void {
  const items = page.dict.array("Annots") ?? [];
  const isGone = (item: PdfValue): boolean => {
    const dict = toDict(item);

    return dict !== undefined && gone.has(dict);
  };

  if (items.some(isGone)) {
    // With the answers to them, and with their tags
    removeAll(
      page,
      annotationsWhere(page, dict => gone.has(dict)),
    );

    const left = (page.dict.array("Annots") ?? []).filter(item => !isGone(item));

    page.dict.set("Annots", left.length > 0 ? left : undefined);
  }
}
