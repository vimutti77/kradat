/**
 * Compares the structure that screen readers use (ISO 32000-1, 14.7). Programs add new signatures
 * and comments to it, which is fine as long as everything else is still read in the same way.
 */

import { type PdfArray, PdfDict, PdfRef, type PdfValue } from "../syntax/values";
import { type Raw, valueOf, type Versions } from "./versions";

/** The root and then all elements that are in both versions */
type Pairs = [before: PdfDict, after: PdfDict][];

/** Find the elements that are in both versions. This has to come before anything is compared. */
export function pairTags(versions: Versions, before: PdfDict, after: PdfDict): Pairs {
  const pairs: Pairs = [[before, after]];

  versions.pair(before, after);

  for (let i = 0; i < pairs.length; i++) {
    const [old, now] = pairs[i].map(elementsIn);

    for (const [num, element] of old) {
      const partner = now.get(num);

      if (partner && !versions.isPaired(element, partner)) {
        versions.pair(element, partner);
        pairs.push([element, partner]);
      }
    }
  }

  return pairs;
}

/** Whether nothing was changed but that elements for annotations were added. */
export function hasOnlyNewTags(versions: Versions, pairs: Pairs): boolean {
  return pairs.every(([before, after], i) => {
    const isFine = (key: string): boolean => {
      if (key === "K") {
        return hasOnlyNewKids(versions, before, after);
      }

      if (i > 0) {
        return false;
      }

      switch (key) {
        case "Type":
          return !before.has(key);
        case "ParentTreeNextKey":
          return true;
        case "ParentTree":
          return isExtended(versions, numbersIn(before.dict(key)), numbersIn(after.dict(key)));
        case "RoleMap":
          return isExtended(versions, entriesIn(before.dict(key)), entriesIn(after.dict(key)));
        default:
          return false;
      }
    };

    return versions.changedKeys(before, after).every(isFine);
  });
}

function hasOnlyNewKids(versions: Versions, before: PdfDict, after: PdfDict): boolean {
  const old = kidsOf(before);
  let next = 0;

  for (const kid of kidsOf(after)) {
    if (next < old.length && versions.same(old[next], kid)) {
      next++;
    } else if (!isForAnnotation(kid)) {
      return false;
    }
  }

  return next === old.length;
}

/** Whether an element has only annotations in it, and no text that would be read aloud instead */
function isForAnnotation(element: Raw): boolean {
  // Each only once: in damaged files, several can have the same ones in them, or themselves
  const all = new Set([valueOf(element)]);

  for (const item of all) {
    if (!(item instanceof PdfDict)) {
      return false;
    }

    if (item.name("Type") !== "OBJR") {
      if (!item.has("S") || item.has("ActualText")) {
        return false;
      }

      kidsOf(item).forEach(kid => all.add(valueOf(kid)));
    }
  }

  return true;
}

/** What is in an element, which does not need a list for a single thing */
function kidsOf(element: PdfDict): PdfArray {
  const kids = element.get("K");

  return Array.isArray(kids) ? kids : kids === undefined ? [] : [element.raw("K") ?? null];
}

/** The elements below one, by the numbers of their objects */
const elementsIn = (element: PdfDict): Map<number, PdfDict> =>
  new Map(
    kidsOf(element).flatMap((kid): [number, PdfDict][] => {
      const dict = valueOf(kid);

      return kid instanceof PdfRef && dict instanceof PdfDict && dict.has("S")
        ? [[kid.num, dict]]
        : [];
    }),
  );

/** Whether everything that was there is still the same */
const isExtended = <K>(
  versions: Versions,
  before: ReadonlyMap<K, PdfValue>,
  after: ReadonlyMap<K, PdfValue>,
): boolean => [...before].every(([key, value]) => versions.same(value, after.get(key)));

const entriesIn = (dict: PdfDict | undefined): Map<string, PdfValue> => new Map(dict?.entries());

/** The entries of a number tree (7.9.7) */
function numbersIn(tree: PdfDict | undefined): Map<PdfValue, PdfValue> {
  const entries = new Map<PdfValue, PdfValue>();
  const nodes = tree ? [tree] : [];
  const seen = new Set(nodes);

  for (const node of nodes) {
    const numbers = node.array("Nums") ?? [];

    for (let i = 0; i + 1 < numbers.length; i += 2) {
      entries.set(valueOf(numbers[i]), numbers[i + 1]);
    }

    for (const kid of node.array("Kids") ?? []) {
      const dict = valueOf(kid);

      if (dict instanceof PdfDict && !seen.has(dict)) {
        seen.add(dict);
        nodes.push(dict);
      }
    }
  }

  return entries;
}
