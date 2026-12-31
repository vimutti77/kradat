/** Finds what only removed pages have drawn, but the lists of other pages still have (ISO 32000-1, 7.8.3). */

import { deref, PdfDict, PdfStream, type PdfValue, toDict } from "../syntax/values";
import type { PdfPage } from "./page";
import { pageResources } from "./page-content";
import { type Drawing, drawingOf, looksOn, maskOf, shapeOf, usedResources } from "./used-resources";

/**
 * What is in the lists of removed pages and of others, but no other page draws. Many programs write one list for all
 * pages, with the images of all of them.
 */
export function drawnOnlyBy(removed: Iterable<PdfPage>, others: readonly PdfPage[]): Set<PdfDict> {
  const [here, there] = [listedFor(removed), listedFor(others)];
  const both = [...here].filter(object => there.has(object));
  const used = new Set<PdfDict>();

  // Most often, the first page has all that is on each of them, such as a logo
  for (const page of others) {
    if (both.every(object => used.has(object))) {
      break;
    }

    for (const { dict, stream, resources } of drawersOf(page)) {
      findUsed(drawingOf(dict, stream), resources, used);
    }
  }

  return new Set(both.filter(object => !used.has(object)));
}

/** A page and its annotations, which can have resources of their own. */
const drawersOf = ({
  dict,
  entry,
}: PdfPage): Array<{ dict: PdfDict; stream?: PdfStream; resources?: PdfDict }> => [
  { dict, resources: pageResources(entry) },
  ...looksOn(dict).map(look => ({
    ...{ dict: look.dict, stream: look },
    resources: look.dict.dict("Resources"),
  })),
];

/** All that the lists of pages have, and the lists of what is in them. */
function listedFor(pages: Iterable<PdfPage>): Set<PdfDict> {
  const found = new Set<PdfDict>();
  const lists = new Set<PdfDict>();
  const add = (resources: PdfDict | undefined): void => {
    // All pages can have the same one, with something for each of them
    if (!resources || lists.has(resources)) {
      return;
    }

    lists.add(resources);

    for (const [kind, value] of entriesOf(resources)) {
      const dict = kind === "ExtGState" ? maskOf(value) : toDict(value);

      // Nearly all pages share their fonts. Only fonts of type 3 can show something else than letters
      if (dict && (kind !== "Font" || dict.has("CharProcs"))) {
        found.add(dict);
      }
    }
  };

  for (const page of pages) {
    drawersOf(page).forEach(({ resources }) => add(resources));
  }

  // The set grows on the way
  found.forEach(dict => add(dict.dict("Resources")));

  return found;
}

const entriesOf = (resources: PdfDict): Array<[kind: string, value: PdfValue]> =>
  ["XObject", "Pattern", "ExtGState", "Font", "Properties"].flatMap(kind =>
    (resources.dict(kind)?.entries() ?? []).map(([, value]): [string, PdfValue] => [kind, value]),
  );

/** Find all objects that content draws, or draws with, also through others. */
function findUsed(
  drawing: Drawing | undefined,
  resources: PdfDict | undefined,
  found: Set<PdfDict>,
): void {
  for (const [kind, value] of drawing && resources
    ? entriesOf(usedResources(drawing, resources))
    : []) {
    const object = kind === "ExtGState" ? shapeOf(value) : deref(value);
    const [dict, stream] = object instanceof PdfStream ? [object.dict, object] : [toDict(object)];

    if (dict && !found.has(dict)) {
      found.add(dict);
      findUsed(drawingOf(dict, stream), dict.dict("Resources"), found);
    }
  }
}
