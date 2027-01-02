/** Keeps the tags in the order of the pages, because that is how they are read (ISO 32000-1, 14.8.2.3). */

import { kidsOf, type TagTree } from "../graphics/tags";
import { type PdfArray, PdfDict, type PdfValue, toDict } from "../syntax/values";
import { MAX_DEPTH } from "./tag-places";

/** What only puts others together, so that something else can come between them */
const GROUPS = new Set<string | undefined>(["Document", "Part", "Art", "Sect", "Div"]);

type Pages = ReadonlyArray<{ readonly dict: PdfDict }>;

/**
 * Put elements that are nowhere yet in front of those that the next page begins with.
 *
 * @param pages All pages, with those of these elements from `from` to `to`
 */
export function placeTags(
  tree: TagTree,
  pages: Pages,
  added: PdfArray,
  from: number,
  to: number,
): void {
  const isRemoved = tree.removedParts();
  const next = firstWithTags(tree, pages.slice(to), isRemoved);
  const before = new Set<PdfDict | undefined>(pages.slice(0, from).map(({ dict }) => dict));
  let parent = tree.root.dict;
  let kids = kidsOf(parent);
  let index = kids.length;

  for (let depth = 0; next && depth < MAX_DEPTH; depth++) {
    const above = parent;
    const found = kids.findIndex(kid => {
      const dict = toDict(kid);

      return dict?.has("S")
        ? next.elements.has(dict)
        : pageOf(kid, above) === next.page && !isRemoved(kid, above);
    });
    const element = toDict(kids[found]);

    index = found < 0 ? kids.length : found;

    if (!element?.has("S") || !before.has(firstPage(element, isRemoved))) {
      break;
    }

    // It begins before the new pages, and ends behind them
    if (!isGroup(tree, element)) {
      index++;
      break;
    }

    parent = element;
    kids = kidsOf(element);
  }

  tree.setKids(parent, [...kids.slice(0, index), ...added, ...kids.slice(index)]);

  for (const element of added.map(toDict)) {
    if (element?.has("S")) {
      element.set("P", tree.objects.refOf(parent) ?? tree.objects.add(parent));
    }
  }
}

/**
 * Let the tags of a page go with it. What goes on from one page to another, such as a table, stays
 * where it is.
 *
 * @param to The place that the page has now
 */
export function moveTags(tree: TagTree, pages: Pages, to: number): void {
  const page = pages[to].dict;
  const isRemoved = tree.removedParts();
  const onPage = firstWithTags(tree, [pages[to]], isRemoved)?.elements;
  const known = new Map<PdfDict, boolean>();
  const moved: PdfArray = [];

  /** Whether all that is in an element is on this page */
  const isOnlyHere = (element: PdfDict, depth: number): boolean => {
    let result = known.get(element);

    if (result === undefined) {
      result =
        depth < MAX_DEPTH &&
        kidsOf(element).every(kid => {
          const dict = toDict(kid);

          return dict?.has("S")
            ? isOnlyHere(dict, depth + 1)
            : pageOf(kid, element) === page || isRemoved(kid, element);
        });
      known.set(element, result);
    }

    return result;
  };

  const take = (from: PdfDict, depth: number): void => {
    const kids = kidsOf(from);
    const left = kids.filter(kid => {
      const dict = toDict(kid);

      if (!dict || !onPage?.has(dict)) {
        return true;
      }

      if (isOnlyHere(dict, depth)) {
        moved.push(kid);

        return false;
      }

      if (depth < MAX_DEPTH && isGroup(tree, dict)) {
        take(dict, depth + 1);
      }

      return true;
    });

    if (left.length < kids.length) {
      tree.setKids(from, left);
    }
  };

  take(tree.root.dict, 0);

  if (moved.length > 0) {
    placeTags(tree, pages, moved, to, to + 1);
  }
}

const isGroup = (tree: TagTree, element: PdfDict): boolean => GROUPS.has(tree.typeOf(element));

/** The page that a part of an element is on. */
const pageOf = (part: PdfValue, element: PdfDict): PdfDict | undefined =>
  toDict(part)?.dict("Pg") ?? element.dict("Pg");

type IsRemoved = ReturnType<TagTree["removedParts"]>;

/** The first page that has elements, and these with all that they are in. */
function firstWithTags(
  tree: TagTree,
  pages: Pages,
  isRemoved: IsRemoved,
): { page: PdfDict; elements: Set<PdfDict> } | undefined {
  for (const { dict: page } of pages) {
    const found = new Set<PdfDict>();

    for (const element of new Set(tree.elementsOn(page))) {
      const parts = kidsOf(element).filter(kid => pageOf(kid, element) === page);

      if (parts.length > 0 && parts.every(part => isRemoved(part, element))) {
        continue;
      }

      let dict: PdfDict | undefined = element;

      while (dict && !found.has(dict)) {
        found.add(dict);
        dict = dict.dict("P");
      }
    }

    if (found.size > 0) {
      return { page, elements: found };
    }
  }

  return undefined;
}

/** The page that an element begins on. */
function firstPage(element: PdfDict, isRemoved: IsRemoved, depth = 0): PdfDict | undefined {
  for (const kid of depth < MAX_DEPTH ? kidsOf(element) : []) {
    const dict = toDict(kid);
    const page = dict?.has("S")
      ? firstPage(dict, isRemoved, depth + 1)
      : isRemoved(kid, element)
        ? undefined
        : pageOf(kid, element);

    if (page) {
      return page;
    }
  }

  return undefined;
}
