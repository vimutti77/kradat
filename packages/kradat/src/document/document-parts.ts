/** The parts of a document that say what its pages are about, such as the customer of a letter (ISO 32000-2, 14.12). */

import type { ObjectStore } from "../syntax/store";
import { deref, type PdfDict, toDict } from "../syntax/values";
import type { PdfPage } from "./page";

/** Take the pages that were removed out of their parts. A part without pages goes, with what it says about them. */
export function leaveParts(
  removed: Iterable<PdfPage>,
  others: readonly PdfPage[],
  objects: ObjectStore,
): void {
  const parts = new Set([...removed].flatMap(({ dict }) => dict.dict("DPart") ?? []));
  const left = new Map<PdfDict, PdfPage[]>();

  if (parts.size === 0) {
    return;
  }

  for (const page of others) {
    const part = page.dict.dict("DPart");

    if (part) {
      left.set(part, [...(left.get(part) ?? []), page]);
    }
  }

  for (const part of parts) {
    const pages = left.get(part);

    if (pages) {
      part.set("Start", pages[0].ref).set("End", pages.length > 1 ? pages.at(-1)!.ref : undefined);
    } else {
      removePart(part, objects);
    }
  }
}

/** Remove a part, and those above it that have no other one. */
function removePart(part: PdfDict, objects: ObjectStore): void {
  const above = part.dict("Parent");
  const lists = above?.array("DParts");
  const ref = objects.refOf(part);

  // In damaged files, parts can be above each other in a circle
  part.delete("Parent");

  if (ref) {
    objects.remove(ref);
  }

  if (!above || !lists) {
    return;
  }

  const left = lists
    .map(list => [deref(list)].flat().filter(item => item !== ref && toDict(item) !== undefined))
    .filter(list => list.length > 0);

  above.set("DParts", left);

  if (left.length === 0) {
    removePart(above, objects);
  }
}
