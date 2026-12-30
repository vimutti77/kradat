import { formOf } from "../forms/form";
import { reportValue } from "../syntax/errors";
import { deref, PdfDict, PdfName } from "../syntax/values";
import type { PdfDocument } from "./document";
import { moveTags } from "./order-tags";
import { isRotation, PdfPage, type Rotation } from "./page";
import { checkIndex } from "./page-list";
import { type PageSize, sizeOf } from "./page-size";

export interface AddPageOptions {
  /** The size of the paper: a name, or a width and a height in points. Defaults to `a4` */
  size?: PageSize;
  /** Whether the longer side is at the top. Defaults to false */
  landscape?: boolean;
  /** How far viewers turn the page, clockwise, in degrees. Defaults to 0 */
  rotation?: Rotation;
  /** Where to put the page: 0 makes it the first one. Defaults to the end */
  at?: number;
  /**
   * Whether viewers number it like the page in front of it, such as "iv" after "iii". Defaults to
   * false: it takes the number of the page whose place it takes, such as "1"
   */
  continuePageLabels?: boolean;
}

/** Add an empty page. */
export function addPage(pdf: PdfDocument, options: AddPageOptions = {}): PdfPage {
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
  list.numbers.add(at, options.continuePageLabels);

  const page = new PdfPage(context, {
    ref: context.objects.add(dict),
    dict,
    inherited: new PdfDict(),
  });

  list.insert(page, at);

  return page;
}

/**
 * Remove a page from its document. What only this page used is left out when the document is saved.
 *
 * @param page Such as `pdf.pages[0]`
 */
export function removePage(page: PdfPage): void {
  const { context, ref, dict } = page;
  const { list, objects, tags } = context;
  const index = list.indexOf(page);
  // Damaged files can have a page twice
  const isLast = !list.pages.some((other, i) => i !== index && other.ref === ref);

  if (isLast && dict.has("Annots")) {
    const form = formOf(context);
    const onPage = new Set((dict.array("Annots") ?? []).map(deref));

    form.leave(widget => onPage.has(widget) && form.objects.pageOf(widget) === page);
  }

  list.remove(index);

  // Bookmarks and links can still refer to it, and would keep all of it in the file
  if (isLast) {
    objects.remove(ref);
    tags?.removed();
  }
}

/**
 * Move a page in its document. Screen readers read it there, too: its tags go with it, except for
 * what goes on from one page to another, such as a table.
 *
 * @param page Such as `pdf.pages[0]`
 * @param to The place that it has afterwards: 0 is the first one
 */
export function movePage(page: PdfPage, to: number): void {
  const { list, tags } = page.context;
  const index = list.indexOf(page);

  checkIndex(to, list.pages.length - 1);
  list.move(index, to);

  if (tags && index !== to) {
    moveTags(tags, list.pages, to);
  }
}
