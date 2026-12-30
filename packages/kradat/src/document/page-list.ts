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
  /** What the numbers of pages in the file mean, from before the first change. Undefined if that is still so */
  private counted: readonly PdfPage[] | undefined;
  /** Whether a caller has the list. It has to stay as it is for them, who can be going through it */
  private isShared = false;

  constructor(context: DocumentContext, catalog: PdfDict) {
    this.tree = new PageTree(context.objects, catalog);
    this.items = this.tree.entries.map(entry => new PdfPage(context, entry));
    this.numbers = new PageNumbers(catalog, () => this.items.length);
  }

  /** The pages, for whoever does not keep the list. */
  get pages(): readonly PdfPage[] {
    return this.items;
  }

  /** The pages, for callers. */
  share(): readonly PdfPage[] {
    this.isShared = true;

    return this.items;
  }

  /** The page with a reference, if it is in the document. */
  withRef(ref: PdfRef): PdfPage | undefined {
    const index = this.tree.indexOf(ref);

    return index === undefined ? undefined : this.items[index];
  }

  /** The page that a number in the file means. It can have been removed. */
  numbered(number: number): PdfPage | undefined {
    return (this.counted ?? this.items)[number];
  }

  /** Whether numbers in the file mean other pages now. */
  get isReordered(): boolean {
    return this.counted?.some((page, i) => page !== this.items[i]) ?? false;
  }

  /** Forget what numbers in the file have meant, because it has none anymore. */
  nowNumbered(): void {
    this.counted = undefined;
  }

  /** Put a page into the list. Its number is not changed. */
  insert(page: PdfPage, at: number): void {
    this.tree.insert(page.entry, at);

    if (at === this.items.length && !this.isReordered) {
      // All numbers go on to mean the same pages, and one that had no page means this one
      this.counted = undefined;
    } else {
      this.count();
    }

    this.own().splice(at, 0, page);
  }

  remove(index: number): void {
    this.numbers.remove(index);
    this.tree.remove(index);
    this.count();
    this.own().splice(index, 1);
  }

  move(from: number, to: number): void {
    this.count();
    this.numbers.move(from, to);
    this.tree.insert(this.tree.remove(from), to);

    const items = this.own();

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

  /** Remember what the numbers of pages in the file mean, before that changes. */
  private count(): void {
    this.counted ??= [...this.items];
  }

  /** The list, to change it. It is only copied if a caller has it. */
  private own(): PdfPage[] {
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
