/** Lets the tags of a page know that parts of it are gone (ISO 32000-1, 14.7.4). */

import { kidsOf, type TagTree, WORDS } from "../graphics/tags";
import { deref, type PdfDict, PdfRef, toDict } from "../syntax/values";
import type { AreaChanges } from "./edit-area";
import type { PdfPage } from "./page";
import { drawnBy } from "./used-resources";

/** Let the tags know what is gone, and what is in the place of it. */
export function changeTags({ context, dict, entry }: PdfPage, changes: AreaChanges): void {
  const { replaced, copies, parts, added } = changes;
  const { tags } = context;

  if (!tags) {
    return;
  }

  const shown = drawnBy([dict]);

  for (const { owner, cut, lost } of parts) {
    const parents = tags.knownParentsOf(owner) ?? [];

    forgetWords([...cut, ...lost].map(number => toDict(parents[number])));
  }

  for (const [object, heir] of replaced) {
    // It can be on the page more than once
    if (!shown.has(object)) {
      replaceObject(tags, object, dict, heir);
    }
  }

  for (const { part, after } of added) {
    const heir = toDict(replaced.get(after.owner));

    tags.addPart(part, { part: after, heir }, entry, copies.get(part.owner));
  }

  for (const { owner, heir, lost } of parts) {
    if (lost.size > 0 && (owner === dict || copies.has(heir))) {
      tags.lose(heir, lost);
    } else if (lost.size > 0 && !shown.has(owner)) {
      // All of it is gone here, but it can be on other pages
      tags.leave(owner, dict);
    }
  }
}

/** Another object is on a page now in the place of one, or nothing. The old one can still be on others. */
function replaceObject(
  tags: TagTree,
  object: PdfDict,
  page: PdfDict,
  heir: PdfRef | undefined,
): void {
  const parents = tags.knownParentsOf(object);
  const single = tags.parentOf(object);
  const elements = [...new Set([...(parents ?? []), single].map(toDict))].filter(
    element => element !== undefined,
  );
  const next = toDict(heir);

  if (elements.length === 0) {
    return;
  }

  if (single !== undefined) {
    forgetWords(elements);
  }

  if (!heir || !next) {
    tags.leave(object, page);

    return;
  }

  if (parents) {
    next.set("StructParents", tags.addParents([...parents]));
  } else if (single instanceof PdfRef) {
    next.set("StructParent", tags.addParents(single));
  }

  for (const element of elements) {
    element.set(
      "K",
      kidsOf(element).map(kid => {
        const part = toDict(kid);
        const key = part?.has("Obj") ? "Obj" : "Stm";

        return part &&
          !part.has("S") &&
          toDict(part.get(key)) === object &&
          toDict(part.raw("Pg") ?? element.raw("Pg")) === page
          ? part.clone().set(key, heir)
          : kid;
      }),
    );
  }
}

/** Forget what elements and all that they are in say in other words. */
function forgetWords(elements: ReadonlyArray<PdfDict | undefined>): void {
  const seen = new Set<PdfDict>();

  for (let element of elements) {
    for (; element && !seen.has(element); element = element.dict("P")) {
      seen.add(element);
      [...WORDS, "T"].forEach(key => element?.delete(key));
    }
  }
}
