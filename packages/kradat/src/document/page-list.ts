import { PdfError } from "../syntax/errors";
import type { PdfDict, PdfRef } from "../syntax/values";
import type { DocumentContext } from "./context";
import { PdfPage } from "./page";
import { PageNumbers } from "./page-labels";
import { PageTree } from "./page-tree";

/** The pages of a document in their order, with the numbers that viewers show for them. */
export class PageList {
  readonly tree: PageTree;
  readonly numbers: PageNumbers;
  private items: PdfPage[];
  /** Whether a caller has the list. It has to stay as it is for them, who can be going through it */
  private isShared = false;
  /** The pages by their objects, once somebody has looked for one */
  private byRef: Map<PdfRef, PdfPage> | undefined;

  constructor(context: DocumentContext, catalog: PdfDict) {
    this.tree = new PageTree(context.objects, catalog);
    this.items = this.tree.entries.map(entry => new PdfPage(context, entry));
    this.numbers = new PageNumbers(catalog, () => this.items.length, context);
  }

  /** The pages, for whoever does not keep the list. */
  get pages(): readonly PdfPage[] {
    return this.items;
  }

  /** The page with this object. Damaged files can have one several times: it is the first of them then. */
  pageOf(ref: PdfRef): PdfPage | undefined {
    if (!this.byRef) {
      this.byRef = new Map();

      for (const page of this.items) {
        if (!this.byRef.has(page.ref)) {
          this.byRef.set(page.ref, page);
        }
      }
    }

    return this.byRef.get(ref);
  }

  /** The pages, for callers. */
  share(): readonly PdfPage[] {
    this.isShared = true;

    return this.items;
  }

  /** Put a page into the list. Its number is not changed. */
  insert(page: PdfPage, at: number): void {
    this.tree.insert(page.entry, at);
    this.own().splice(at, 0, page);
  }

  remove(index: number): void {
    this.numbers.remove(index);
    this.tree.remove(index);
    this.own().splice(index, 1);
  }

  move(from: number, to: number): void {
    const items = this.own();

    this.numbers.move(from, to);
    this.tree.insert(this.tree.remove(from), to);
    items.splice(to, 0, ...items.splice(from, 1));
  }

  /** Where a page is. An error if it is not in the document, or not anymore. */
  indexOf(page: PdfPage): number {
    const index = this.items.indexOf(page);

    if (index < 0) {
      throw new PdfError("invalid-use", "The page is not in the document anymore");
    }

    return index;
  }

  /** The list, to change it. It is only copied if a caller has it. */
  private own(): PdfPage[] {
    this.byRef = undefined;

    if (this.isShared) {
      this.items = [...this.items];
      this.isShared = false;
    }

    return this.items;
  }
}

/** Make sure that there is a page, or a place for one. */
export function checkIndex(index: number, last: number): void {
  if (!Number.isInteger(index) || index < 0 || index > last) {
    throw new PdfError(
      "invalid-use",
      last < 0 ? "The document has no pages" : `There is no page ${index}, only 0 to ${last}`,
    );
  }
}
