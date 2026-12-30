/** Tells of links, buttons and bookmarks that lead to pages which are not there. Viewers do nothing then, without a word. */

import { placeIn, urlOf } from "../annotations/target";
import { PdfError } from "../syntax/errors";
import { deref, PdfDict } from "../syntax/values";
import { eachBookmark } from "./bookmarks";
import type { DocumentContext } from "./context";
import type { PdfDocument } from "./document";
import type { PdfPage } from "./page";

/** How many there are of each kind */
export interface LostTargets {
  links: number;
  buttons: number;
  bookmarks: number;
}

/**
 * Find the links and buttons on pages that lead to what is lost.
 *
 * @param isLost Whether that is so for one of them. If a damaged file has a web address as well, viewers follow that
 */
export function countLostTargets(
  pages: Iterable<PdfPage>,
  isLost: (dict: PdfDict) => boolean,
): LostTargets {
  const count = { links: 0, buttons: 0, bookmarks: 0 };

  for (const page of pages) {
    for (const item of page.dict.array("Annots") ?? []) {
      const dict = deref(item);
      const kind = dict instanceof PdfDict ? dict.name("Subtype") : undefined;

      if (dict instanceof PdfDict && (kind === "Link" || kind === "Widget") && isLost(dict)) {
        count[kind === "Link" ? "links" : "buttons"]++;
      }
    }
  }

  return count;
}

/**
 * Tell it.
 *
 * @param what What happened to the pages, such as "were removed"
 */
export function warnOfLostTargets(
  context: DocumentContext,
  { links, buttons, bookmarks }: LostTargets,
  what: string,
): void {
  const all = [
    [links, "link"],
    [buttons, "button"],
    [bookmarks, "bookmark"],
  ] as const;
  const parts = all.flatMap(([count, name]) =>
    count > 0 ? [`${count} ${name}${count > 1 ? "s" : ""}`] : [],
  );

  if (parts.length > 0) {
    const [lead, them] = links + buttons + bookmarks === 1 ? ["leads", "it"] : ["lead", "them"];
    const names = parts.join(", ").replace(/, (?=[^,]*$)/, " and ");
    const message = `${names} ${lead} to pages that ${what}, so that nothing happens with a click on ${them}`;

    context.warn(new PdfError("invalid-use", message), [message]);
  }
}

/** Tell what leads to pages that `removePage()` has removed. What led to nowhere before is not its fault. */
export function tellRemovedTargets(pdf: PdfDocument): void {
  const { catalog, context, list, removedPages } = pdf;

  const isLost = (dict: PdfDict): boolean =>
    removedPages.has(placeIn(dict, catalog)?.[0]) && urlOf(dict) === undefined;

  const lost = countLostTargets(list.pages, isLost);

  eachBookmark(catalog, bookmark => {
    if (isLost(bookmark)) {
      lost.bookmarks++;
    }
  });

  warnOfLostTargets(context, lost, "were removed");
}
