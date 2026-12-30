/**
 * Links that have the number of a page instead of the page. That is only right for links to other files (12.6.4.3), but
 * some programs write it, and viewers follow them. The number means another page when pages were added, moved or removed.
 */

import { placesIn } from "../annotations/actions";
import { readNameTree } from "../syntax/name-tree";
import { deref, PdfDict, type PdfValue } from "../syntax/values";
import { eachBookmark } from "./bookmarks";
import type { PdfDocument } from "./document";

/** Let everything in a document that has the number of a page lead to the page itself. */
export function nameNumberedPages({ catalog, list }: PdfDocument): void {
  const change = (place: PdfValue | undefined): void => {
    const value = deref(place);
    // Places with a name can be in a dictionary
    const target = value instanceof PdfDict ? value.array("D") : value;

    if (Array.isArray(target) && typeof target[0] === "number") {
      target[0] = list.numbered(target[0])?.ref ?? null;
    }
  };
  const changeIn = (dict: PdfDict): void => {
    for (const [holder, key] of placesIn(dict)) {
      change(holder.raw(key));
    }
  };

  for (const { dict } of list.pages) {
    changeIn(dict);

    for (const item of dict.array("Annots") ?? []) {
      const annotation = deref(item);

      if (annotation instanceof PdfDict) {
        changeIn(annotation);
      }
    }
  }

  eachBookmark(catalog, changeIn);
  // What is shown first is a place or an action
  changeIn(new PdfDict({ A: catalog.raw("OpenAction"), Dest: catalog.raw("OpenAction") }));

  for (const place of readNameTree(catalog.dict("Names")?.dict("Dests")).values()) {
    change(place);
  }

  for (const [, place] of catalog.dict("Dests")?.entries() ?? []) {
    change(place);
  }
}
