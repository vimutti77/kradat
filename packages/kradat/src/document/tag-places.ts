/** Finds the tags of pages (ISO 32000-1, 14.7), to copy them together. */

import { kidsOf, type TagTree } from "../graphics/tags";
import { type PdfDict, toDict } from "../syntax/values";
import { readTable, type TableRows } from "./tag-tables";

/** Deeper than the tags of any document. Damaged files can have elements that contain themselves */
export const MAX_DEPTH = 500;

/** Elements, each with the places of some of the things in it */
type Parts = Map<PdfDict, Set<number>>;

/**
 * Where the content of all tags is. A document needs it only once, and not for each page that is
 * copied: books can have 100,000 tags.
 */
export class TagPlaces {
  /** What each element is in, and where */
  private readonly places = new Map<PdfDict, { parent: PdfDict; index: number }>();
  /** The elements that have content on a page, with the places of this content in them */
  private readonly onPages = new Map<PdfDict, Parts>();
  /** Elements with others in them that have no content, on any page */
  private readonly empty: Parts = new Map();
  private readonly tables = new Map<PdfDict, TableRows>();

  constructor(readonly tree: TagTree) {
    this.visit(tree.dict, 0);
  }

  /** Whether an element is at a place in another one. In damaged files, it can be at several. */
  isAt(element: PdfDict, parent: PdfDict, index: number): boolean {
    const place = this.places.get(element);

    return place?.parent === parent && place.index === index;
  }

  /** The places of elements that have no content. */
  emptyIn(element: PdfDict): ReadonlySet<number> {
    return this.empty.get(element) ?? new Set();
  }

  /** Whether an element has content, but none on these pages. */
  isOnOthers(element: PdfDict, wanted: ReadonlyMap<PdfDict, ReadonlySet<number>>): boolean {
    const place = this.places.get(element);

    return (
      place !== undefined && !wanted.has(element) && !this.emptyIn(place.parent).has(place.index)
    );
  }

  /** Where the cells of a table are. */
  table(element: PdfDict): TableRows {
    let table = this.tables.get(element);

    if (!table) {
      table = readTable(element, this.tree);
      this.tables.set(element, table);
    }

    return table;
  }

  /** The elements with content on some pages, and those that they are in. */
  on(pages: Iterable<PdfDict>): Parts {
    const found: Parts = new Map();

    for (const page of pages) {
      for (const [element, content] of this.onPages.get(page) ?? []) {
        content.forEach(index => add(found, element, index));

        let place = this.places.get(element);

        while (place && !found.get(place.parent)?.has(place.index)) {
          add(found, place.parent, place.index);
          place = this.places.get(place.parent);
        }
      }
    }

    return found;
  }

  /** Go through an element. Says if there is content in it. */
  private visit(element: PdfDict, depth: number): boolean {
    let hasContent = false;

    kidsOf(element).forEach((kid, index) => {
      const dict = toDict(kid);

      if (!dict?.has("S")) {
        const page = dict?.dict("Pg") ?? element.dict("Pg");

        if (page) {
          const elements = this.onPages.get(page) ?? new Map();

          this.onPages.set(page, elements);
          add(elements, element, index);
          hasContent = true;
        }
      } else if (!this.places.has(dict) && depth < MAX_DEPTH) {
        this.places.set(dict, { parent: element, index });

        if (this.visit(dict, depth + 1)) {
          hasContent = true;
        } else {
          add(this.empty, element, index);
        }
      }
    });

    return hasContent;
  }
}

function add(parts: Parts, element: PdfDict, index: number): void {
  const known = parts.get(element);

  if (known) {
    known.add(index);
  } else {
    parts.set(element, new Set([index]));
  }
}
