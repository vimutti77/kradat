import { formOf } from "../forms/form";
import { PdfError, reportValue } from "../syntax/errors";
import { needKind, optionsOf } from "../syntax/options";
import { PdfDict, PdfName } from "../syntax/values";
import type { PdfDocument } from "./document";
import { tellRemovedTargets } from "./lost-targets";
import { moveTags } from "./order-tags";
import { isRotation, PdfPage, type Rotation } from "./page";
import { checkIndex } from "./page-list";
import { type PageSize, sizeOf } from "./page-size";

export interface AddPageOptions {
  /**
   * The size of the paper: a name, or a width and a height in points. With a `rotation`, it is the size before the
   * page is turned. Defaults to `a4`
   */
  size?: PageSize;
  /** Whether the longer side is at the top. Defaults to false */
  landscape?: boolean;
  /** How far viewers turn the page, clockwise, in degrees. Defaults to 0 */
  rotation?: Rotation;
  /** Where to put the page: 0 makes it the first one. Defaults to the end */
  at?: number;
  /**
   * Whether the numbers that viewers show for the pages behind it go up by one: the page takes the
   * number of the one that was there. Defaults to false: all other pages keep their numbers, and the
   * new one goes on from the page in front of it, such as "iv" after "iii". If the pages are only
   * counted 1, 2, 3, that goes on, too
   */
  shiftPageLabels?: boolean;
}

/** Add an empty page. */
export function addPage(pdf: PdfDocument, options: AddPageOptions = {}): PdfPage {
  options = optionsOf(options, pdf.context, { size: "not renamed" });

  const { context, list } = pdf;
  const { at = list.pages.length } = options;
  const { width, height } = sizeOf(options.size, options.landscape, context);
  const rotation = isRotation(options.rotation ?? 0, context, ". It is not turned")
    ? options.rotation
    : undefined;
  const dict = new PdfDict({
    Type: PdfName.of("Page"),
    MediaBox: [0, 0, width, height],
    Resources: new PdfDict(),
    Rotate: rotation || undefined,
  });

  checkIndex(at, list.pages.length);
  list.numbers.add(at, options.shiftPageLabels);

  const page = new PdfPage(context, {
    ref: context.objects.add(dict),
    dict,
    inherited: new PdfDict(),
  });

  list.insert(page, at);

  return page;
}

/**
 * Remove a page. What only this page used is left out when the document is saved. Links, buttons and bookmarks that
 * lead to it stay, and do nothing: `savePdf()` gives a warning for them. Nothing happens if the page is not in the
 * document anymore.
 *
 * @param page One of this document, such as `pdf.pages[0]`
 */
export function removePage(pdf: PdfDocument, page: PdfPage): void {
  checkOwner(pdf, page);

  const { context, ref, dict } = page;
  const { list, objects, tags } = context;

  if (!list.pages.includes(page)) {
    return;
  }

  const index = list.indexOf(page);
  // Damaged files can have a page twice
  const isLast = !list.pages.some((other, i) => i !== index && other.ref === ref);

  if (isLast && dict.has("Annots")) {
    const form = formOf(context);

    form.leave(form.objects.onlyOn(page));
  }

  list.remove(index);

  // Bookmarks and links can still refer to it, and would keep all of it in the file
  if (isLast) {
    objects.remove(ref);
    tags?.removed();
    pdf.removedPages.add(ref);
    pdf.tellRemovedTargets = tellRemovedTargets;
  }
}

/** A page, and where to move it. */
export interface PageMove {
  /** One of this document, such as `pdf.pages[0]` */
  page: PdfPage;
  /** The place that it has afterwards: 0 is the first one */
  to: number;
}

/**
 * Move a page. Screen readers read it there, too: its tags go with it, except for what goes on from one
 * page to another, such as a table.
 *
 * @example
 * k.movePage(pdf, { page: pdf.pages[3], to: 0 });
 */
export function movePage(pdf: PdfDocument, move: PageMove): void {
  const { page, to } = move;

  checkOwner(pdf, page);

  const { list, tags } = page.context;
  const index = list.indexOf(page);

  checkIndex(to, list.pages.length - 1);
  list.move(index, to);

  if (tags && index !== to) {
    moveTags(tags, list.pages, to);
  }
}

/** Nothing in the document that a caller names would change with a page of another one. */
function checkOwner(pdf: PdfDocument, page: PdfPage): void {
  needKind(page, "object", "page");

  if (page.context !== pdf.context) {
    throw new PdfError("foreign-object", "The page belongs to another document");
  }
}
