/** Tells of links, buttons and bookmarks that lead to pages which are not there. Viewers do nothing then, without a word. */

import { placeIn, urlOf } from "../annotations/target";
import { PdfError } from "../syntax/errors";
import { removeFromNameTree } from "../syntax/name-tree";
import { deref, PdfDict, PdfRef, type PdfValue, toDict } from "../syntax/values";
import { eachBookmark } from "./bookmarks";
import type { DocumentContext } from "./context";
import type { PdfDocument } from "./document";
import { leaveParts } from "./document-parts";
import { forgetObjects } from "./forget-objects";
import type { PdfPage } from "./page";
import { drawnOnlyBy } from "./removed-resources";

/** How many there are of each kind */
export interface LostTargets {
  links: number;
  buttons: number;
  bookmarks: number;
}

const annotationsOf = (page: PdfPage): readonly PdfValue[] => page.dict.array("Annots") ?? [];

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
    for (const item of annotationsOf(page)) {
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
    const message = `${names} ${lead} to pages that ${what}, so nothing happens when somebody clicks on ${them}`;

    context.warn(new PdfError("invalid-use", message), [message]);
  }
}

/**
 * Leave out what is still in the document of the pages that `removePage()` has removed, and tell what leads to them. What
 * led to nowhere before is not its fault.
 */
export function finishRemoval(pdf: PdfDocument, incremental: boolean): void {
  const { catalog, context, list, removedPages } = pdf;
  const { objects } = context;
  const removed = [...removedPages.values()].flatMap(page => page.dict.array("Annots") ?? []);
  const left = new Set(removed.length > 0 ? list.pages.flatMap(annotationsOf) : []);

  for (const item of removed) {
    // Comments on other pages can answer one of these. Fields are gone already, or have other places
    if (item instanceof PdfRef && !left.has(item) && toDict(item)?.name("Subtype") !== "Widget") {
      objects.remove(item);
    }
  }

  leaveParts(removedPages.values(), list.pages, objects);

  // Otherwise, the file still has all of it anyway
  const gone = incremental ? new Set<PdfDict>() : drawnOnlyBy(removedPages.values(), list.pages);

  if (gone.size > 0) {
    forgetObjects({ gone, objects, tree: list.tree });
  }

  const isLost = (dict: PdfDict): boolean => leadsToRemoved(dict, pdf);
  const lost = countLostTargets(list.pages, isLost);

  eachBookmark(catalog, bookmark => {
    if (isLost(bookmark)) {
      lost.bookmarks++;
    }
  });

  warnOfLostTargets(context, lost, "were removed");
  removeNames(pdf);
}

/**
 * What led to a removed page when the document was saved before, and how. If that was a name, it is gone since then, but
 * the next time has the same to tell
 */
const lostBefore = new WeakMap<PdfDict, PdfValue>();

/** Whether a link, a button or a bookmark leads to a page that `removePage()` has removed. */
export function leadsToRemoved(dict: PdfDict, pdf: PdfDocument): boolean {
  const { catalog, list, removedPages } = pdf;
  const target = dict.raw("Dest") ?? dict.raw("A");

  if (removedPages.size === 0 || target === undefined || urlOf(dict) !== undefined) {
    return false;
  }

  const place = placeIn(dict, catalog);
  const page = place?.[0];

  // Some files have the number of the page
  if (removedPages.has(typeof page === "number" ? list.numbered(page)?.ref : page)) {
    lostBefore.set(dict, target);

    return true;
  }

  return !place && lostBefore.get(dict) === target;
}

/**
 * Remove the names of places on pages that were removed. Nobody sees them, but they can say what was there, such as the
 * heading that a program made them from. If changes are added at the end of the file, the old names are still in it. But
 * nobody could find out later that they have to go from a new file.
 */
function removeNames({ catalog, removedPages }: PdfDocument): void {
  const trees = catalog.dict("Names");
  const old = catalog.dict("Dests");
  const isGone = (value: PdfValue): boolean => {
    const target = deref(value);
    const place = target instanceof PdfDict ? target.get("D") : target;

    return removedPages.has(value) || (Array.isArray(place) && removedPages.has(place[0]));
  };

  // Names for places, and for pages themselves (7.7.4)
  for (const key of ["Dests", "Pages"]) {
    const tree = trees?.dict(key);

    if (tree && !removeFromNameTree(tree, isGone)) {
      trees?.delete(key);
    }
  }

  // Before PDF 1.2 (12.3.2.3)
  for (const [name, value] of old?.entries() ?? []) {
    if (isGone(value)) {
      old?.delete(name);
    }
  }
}
