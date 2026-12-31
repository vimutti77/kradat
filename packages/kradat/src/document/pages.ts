import { formOf } from "../forms/form";
import { PdfError, reportValue } from "../syntax/errors";
import { needKind, optionsOf } from "../syntax/options";
import { PdfDict, PdfName } from "../syntax/values";
import type { PdfDocument } from "./document";
import { finishRemoval } from "./lost-targets";
import { moveTags } from "./order-tags";
import { isRotation, PdfPage, type Rotation } from "./page";
import { checkIndex } from "./page-list";
import { type PageSize, sizeOf } from "./page-size";
import { keepColumns } from "./tag-tables";

export interface AddPageOptions {
  /**
   * The paper size: a name, or a width and a height in points. With a `rotation`, this is the size
   * before the page is rotated. Defaults to `a4`
   */
  size?: PageSize;
  /** Whether the longer side is at the top. Defaults to false */
  landscape?: boolean;
  /** How far viewers rotate the page, clockwise, in degrees. Defaults to 0 */
  rotation?: Rotation;
  /** The index of the new page: 0 makes it the first one. Defaults to the end */
  at?: number;
  /**
   * Whether to increase the numbers that viewers show for all pages after the new one. The new page
   * then takes the number of the page that was there. Defaults to false: all other pages keep their
   * numbers, and the new page continues from the page before it, such as "iv" after "iii". Without
   * page labels, pages are always numbered 1, 2, 3
   */
  shiftPageLabels?: boolean;
}

/** Add an empty page */
export function addPage(pdf: PdfDocument, options: AddPageOptions = {}): PdfPage {
  options = optionsOf(options, pdf.context, { size: "not renamed" });

  const { context, list } = pdf;
  const { at = list.pages.length } = options;
  const { width, height } = sizeOf(options.size, options.landscape, context);
  const rotation = isRotation(options.rotation ?? 0, context, ". Kradat does not rotate it")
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
 * Remove a page. When you save the document, Kradat leaves out everything that only this page used.
 * Links, buttons and bookmarks that lead to the page stay, but do nothing, and `savePdf()` gives a
 * warning for them. To give away only some pages of a document, use `extractPages()`. Nothing happens
 * if the page is not in the document anymore.
 *
 * @param page A page of this document, such as `pdf.pages[0]`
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
    context.noteRemoval("page", dict);
    objects.remove(ref);

    if (tags) {
      tags.keepColumns = keepColumns;
      tags.removed();
    }

    pdf.removedPages.set(ref, page);
    pdf.finishRemoval = finishRemoval;
  }
}

/** A page, and its new position */
export interface PageMove {
  /** A page of this document, such as `pdf.pages[0]` */
  page: PdfPage;
  /** The index of the page after the move: 0 is the first page */
  to: number;
}

/**
 * Move a page. Its tags move with it, so screen readers read it in the new place. Tags that
 * continue over several pages, such as those of a table, stay where they are.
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
  tags?.settle();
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
