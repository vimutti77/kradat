/**
 * Links that have the number of a page instead of the page. That is only right for links to other files (12.6.4.3), but
 * some programs write it, and viewers follow them. The number means another page when pages were added, moved or removed.
 */

import { actionsIn, placesIn } from "../annotations/actions";
import { readNameTree } from "../syntax/name-tree";
import { deref, type PdfArray, PdfDict, type PdfValue } from "../syntax/values";
import { eachBookmark } from "./bookmarks";
import type { PdfDocument } from "./document";

/** Let everything in a document that has the number of a page lead to the page itself. */
export function nameNumberedPages({ catalog, list }: PdfDocument): void {
  const places = new Set<PdfArray>();
  /** Links to other files, where the number is right */
  const others: PdfDict[] = [];
  const add = (place: PdfValue | undefined): void => {
    const value = deref(place);
    // Places with a name can be in a dictionary
    const target = value instanceof PdfDict ? value.array("D") : value;

    if (Array.isArray(target) && typeof target[0] === "number") {
      places.add(target);
    }
  };
  const addAll = (dict: PdfDict): void => {
    for (const [holder, key] of placesIn(dict)) {
      add(holder.raw(key));
    }

    others.push(...[...actionsIn(dict)].filter(action => action.name("S") !== "GoTo"));
  };

  for (const { dict } of list.pages) {
    addAll(dict);

    for (const item of dict.array("Annots") ?? []) {
      const annotation = deref(item);

      if (annotation instanceof PdfDict) {
        addAll(annotation);
      }
    }
  }

  eachBookmark(catalog, addAll);
  // What is shown first is a place or an action
  addAll(new PdfDict({ A: catalog.raw("OpenAction"), Dest: catalog.raw("OpenAction") }));

  for (const place of readNameTree(catalog.dict("Names")?.dict("Dests")).values()) {
    add(place);
  }

  for (const [, place] of catalog.dict("Dests")?.entries() ?? []) {
    add(place);
  }

  // Programs that make files smaller let things that look the same share one object
  for (const action of others) {
    const place = action.array("D");

    if (place && places.has(place)) {
      action.set("D", [...place]);
    }
  }

  for (const place of places) {
    place[0] = list.numbered(Number(place[0]))?.ref ?? null;
  }
}
