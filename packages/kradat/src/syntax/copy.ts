/** Copies objects from one document to another, with everything they refer to. */

import type { ObjectStore } from "./store";
import { PdfDict, PdfRef, PdfStream, type PdfValue } from "./values";

/** Numbers for the tags of a document, which are those of something else in another (14.7.4.4) */
const TAG_NUMBERS = new Set(["StructParent", "StructParents"]);

/**
 * Keep one for each pair of documents: it remembers what it has copied, so that pages
 * copied one after the other still share their fonts and images.
 */
export class ObjectCopier {
  private readonly copies = new Map<number, PdfValue>();
  /** Objects that have their number already, but not their content */
  private readonly pending: Array<[from: PdfRef, to: PdfRef]> = [];

  constructor(
    readonly from: ObjectStore,
    readonly to: ObjectStore,
    /**
     * Decides about an object that is about to be copied: gives what to put in the place
     * of the reference, or undefined for a copy.
     */
    private readonly replace: (ref: PdfRef) => PdfValue | undefined = () => undefined,
  ) {}

  /** Copy a value, and all objects that can be reached from it. */
  copy<T extends PdfValue>(value: T): T;
  copy(value: PdfValue): PdfValue {
    const copy = this.copyValue(value);

    // Not by recursion: chains of objects, such as bookmarks, can be very long
    for (let next = this.pending.pop(); next; next = this.pending.pop()) {
      this.to.set(next[1], this.copyValue(next[0].value));
    }

    return copy;
  }

  /** What stands for an object in the other document, if it was copied. */
  copyOf(ref: PdfRef): PdfValue | undefined {
    return this.copies.get(ref.num);
  }

  /** Use this value wherever the object is referred to. */
  assign(ref: PdfRef, value: PdfValue): void {
    this.copies.set(ref.num, value);
  }

  private copyValue(value: PdfValue): PdfValue {
    if (value instanceof PdfRef) {
      return value.document === this.from ? this.copyRef(value) : value;
    }

    if (Array.isArray(value)) {
      return value.map(item => this.copyValue(item));
    }

    if (value instanceof PdfDict) {
      return this.copyDict(value);
    }

    return value instanceof PdfStream
      ? new PdfStream(this.copyDict(value.dict), value.data)
      : value;
  }

  private copyDict(dict: PdfDict): PdfDict {
    const copy = new PdfDict();

    for (const [key, value] of dict.entries()) {
      if (!TAG_NUMBERS.has(key)) {
        copy.set(key, this.copyValue(value));
      }
    }

    return copy;
  }

  private copyRef(ref: PdfRef): PdfValue {
    let copy = this.copies.get(ref.num);

    if (copy === undefined) {
      copy = this.replace(ref);

      if (copy === undefined) {
        const target = this.to.add(null);

        this.pending.push([ref, target]);
        copy = target;
      }

      this.copies.set(ref.num, copy);
    }

    return copy;
  }
}
