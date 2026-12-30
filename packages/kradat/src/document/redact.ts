/** Takes parts of pages out of the document for good. */

import { getAnnotations, removeAll } from "../annotations/annotation";
import { formOf } from "../forms/form";
import { removeFieldsAt } from "../forms/remove-field";
import type { Color } from "../graphics/color";
import { drawPath } from "../graphics/draw-shapes";
import { boxFromArray, Matrix, type Point } from "../graphics/matrix";
import { Region } from "../graphics/region";
import { PdfError } from "../syntax/errors";
import { PdfDict, PdfStream, toDict } from "../syntax/values";
import { type Area, type Quad, quadsOf } from "../text/page-text";
import type { PdfDocument } from "./document";
import { type AreaChanges, AreaEditor } from "./edit-area";
import { forgetCopies, forgetObjects } from "./forget-objects";
import { PdfPage } from "./page";
import { pageContent, pageResources } from "./page-content";
import { changeTags } from "./redact-tags";

export interface RedactOptions {
  /** The color that covers the area, or `false` for none. Defaults to black */
  fill?: Color | false;
}

/** A part of one of the pages, such as what `findText()` gives */
export type AreaOnPage = Area & { readonly page: PdfPage };

/** What can have a picture of a page, its text once more, or the file that it was made from */
const COPIES = ["Thumb", "PieceInfo", "Metadata", "AF"];
/** How much of a comment or a link has to be free on each side, because their boxes have some room */
const MARGIN = 0.15;

/**
 * Remove everything in some parts of pages, and cover them: text, also if nobody can see it, lines,
 * and the pixels of images, with the comments, links and form fields there. Nobody can find it in the
 * file after that. It does not look at the title, bookmarks and attachments.
 *
 * An area without a place, such as with `NaN`, or on a page of another document, is always an error, and
 * nothing is removed then: otherwise the file could have something that everyone believes is gone.
 *
 * @param areas What `findText()` gives, or boxes that say on which `page` they are
 *
 * @example
 * redact(pdf, findText(pdf, /\d{3}-\d{2}-\d{4}/));
 */
export function redact(
  pdf: PdfDocument,
  areas: AreaOnPage | readonly AreaOnPage[] | undefined,
  options?: RedactOptions,
): void;
/**
 * The same for one page.
 *
 * @param page The page that has the area
 * @param area A box, or what `findText()` gives for this page, or several of them
 *
 * @example
 * redact(page, { x: 400, y: 40, width: 150, height: 60 });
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
  // Without TypeScript, it could be the areas, and then nobody would know that nothing was removed
  if (!target?.context) {
    throw new PdfError(
      "invalid-use",
      "redact() needs the document or the page first. Nothing was removed",
    );
  }

  const pages = new Map<PdfPage, Quad[]>();

  // Without an area, nothing was found
  for (const area of [areas ?? []].flat()) {
    const page = pageOf(target, area);
    const quads = placesOf(area);
    const known = pages.get(page);

    if (known) {
      known.push(...quads);
    } else {
      pages.set(page, quads);
    }
  }

  // All of them have a place, also those on the last page
  pages.forEach((quads, page) => redactPage(page, quads, options));
}

/**
 * The page that an area is on. If it says another one than the caller, nobody knows which of them has what
 * has to go.
 */
function pageOf(target: PdfDocument | PdfPage, area: Area): PdfPage {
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

function redactPage(page: PdfPage, quads: readonly Quad[], { fill = "#000" }: RedactOptions): void {
  const { context, dict, entry } = page;

  if (quads.length === 0) {
    return;
  }

  context.settle();

  const region = new Region(quads);
  const changes: AreaChanges = { replaced: new Map(), words: new Set(), parts: [] };
  const editor = new AreaEditor({
    ...{ region, changes, context },
    resources: pageResources(entry),
    ...{ width: page.width, height: page.height, matrix: Matrix.identity },
    fonts: context.fontCache,
  });
  // This can fail, so nothing is changed before it
  const left = editor.apply(pageContent(dict), page.matrix.inverse ?? Matrix.identity, dict);

  removeAnnotations(page, region);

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

  if (fill === false) {
    return;
  }

  for (const [a, b, c, d] of quads) {
    const path = [a, b, c, d].map(({ x, y }) => `${x} ${y}`).join(" L ");

    drawPath(page, `M ${path} Z`, { fill, ...(context.tags && { tag: "Artifact" as const }) });
  }
}

/** Where an area is. If it is nowhere, nobody knows what to remove. */
function placesOf(area: Area): Quad[] {
  const quads = [...quadsOf(area)];

  for (const quad of quads) {
    const numbers = quad.flatMap(({ x, y }) => [x, y]);

    if (!numbers.every(number => Number.isFinite(number))) {
      throw new PdfError(
        "invalid-use",
        `Not an area of a page, with the corners ${numbers.join(" ")}. Nothing was removed`,
      );
    }
  }

  return quads;
}

/** Comments, links and form fields can say what was there. */
function removeAnnotations(page: PdfPage, region: Region): void {
  const { context, dict, matrix } = page;
  const toPage = matrix.inverse ?? Matrix.identity;
  const isGone = (annotation: PdfDict): boolean => {
    const box = boxFromArray(annotation.numbers("Rect"));

    if (!box) {
      return false;
    }

    const at = (x: number, y: number): Point =>
      toPage.apply({ x: box.x + box.width * x, y: box.y + box.height * y });
    const far = 1 - MARGIN;

    return region.touches([at(MARGIN, MARGIN), at(far, MARGIN), at(far, far), at(MARGIN, far)]);
  };

  // With the answers to them
  removeAll(
    page,
    getAnnotations(page).filter(({ dict: comment }) => isGone(comment)),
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

  if (widgets.size > 0) {
    // Damaged files can have some that do not belong to a field
    const left = (dict.array("Annots") ?? []).filter(item => !widgets.has(toDict(item)!));

    dict.set("Annots", left.length > 0 ? left : undefined);
  }
}
