import type { DocumentContext } from "../document/context";
import { type PdfDict, PdfRef, toDict } from "../syntax/values";

/**
 * Annotations that were removed from a page. Files can have one on several pages, such as a stamp that is the same on all
 * of them. So its object only goes if no page has it when somebody looks at the objects. To look at all pages each time
 * would take too long, because apps remove thousands one by one.
 */
export class RemovedAnnotations {
  /** The pages that they were on */
  private readonly pages = new Map<PdfRef, PdfDict[]>();

  constructor(private readonly context: DocumentContext) {}

  add(ref: PdfRef, page: PdfDict): void {
    this.pages.set(ref, [...(this.pages.get(ref) ?? []), page]);
    this.context.tags?.removed();
  }

  /** Remove the objects of those that are on no page anymore. */
  write(): void {
    const { pages, context } = this;
    const { list, objects, tags } = context;

    if (pages.size === 0) {
      return;
    }

    for (const page of list.pages) {
      for (const item of page.dict.array("Annots") ?? []) {
        const left = item instanceof PdfRef ? pages.get(item) : undefined;

        if (left) {
          left.filter(dict => dict !== page.dict).forEach(dict => tags?.leave(toDict(item)!, dict));
          pages.delete(item as PdfRef);
        }
      }
    }

    for (const ref of pages.keys()) {
      objects.remove(ref);
      tags?.removed();
    }

    pages.clear();
  }
}
