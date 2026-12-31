/** Copies objects from one document to another, with everything they refer to. */

import { withoutCrypt } from "./filters";
import { type ObjectStore, sameValue } from "./store";
import { PdfDict, PdfName, PdfRef, PdfStream, type PdfValue } from "./values";

/** Numbers for the tags of a document, which are those of something else in another (14.7.4.4) */
const TAG_NUMBERS = new Set(["StructParent", "StructParents"]);

/** What pages are drawn with, by `/Type`. Many files do not say one. Everything else has a place in its document */
const SHARED_TYPES = new Set([
  undefined,
  ...["CMap", "Encoding", "ExtGState", "Font", "FontDescriptor", "Group", "Halftone", "Mask"],
  ...["Metadata", "Pattern", "XObject"],
]);
/** Fonts go through about five objects. More levels are for forms in forms */
const MAX_SHARED_DEPTH = 16;
/** Files can have thousands of streams that only differ a little. This many are compared */
const MAX_COMPARED = 4;

/**
 * What a document got from others for drawing, such as a logo that is in each of a hundred invoices.
 * That way, it is in the document only once.
 */
export class SharedObjects {
  private readonly known = new Map<string, Array<{ ref: PdfRef; owner: PdfValue }>>();

  constructor(private readonly store: ObjectStore) {}

  /**
   * Add an object, or give the one that is the same.
   *
   * @param owner What it is a part of, if that has to be the same as well
   */
  add(value: PdfValue, owner: PdfValue = null): PdfRef {
    const key = `${outlineOf(value)} ${outlineOf(owner)}`;
    const similar = this.known.get(key) ?? [];
    const same = similar.find(
      known => sameValue(known.ref.value, value) && sameValue(known.owner, owner),
    );

    if (same) {
      return same.ref;
    }

    const ref = this.store.add(value);

    if (similar.length < MAX_COMPARED) {
      this.known.set(key, [...similar, { ref, owner }]);
    }

    return ref;
  }
}

/**
 * Whether it is something that pages are drawn with, and the same wherever it is.
 *
 * @param isPart Whether something like that refers to it
 */
function canBeShared(value: PdfValue, isPart: boolean): boolean {
  const isStream = value instanceof PdfStream;
  const dict = isStream ? value.dict : value;

  if (!(dict instanceof PdfDict)) {
    return isPart;
  }

  const isContent = isStream && (dict.name("Subtype") === "Form" || dict.has("PatternType"));

  return (
    SHARED_TYPES.has(dict.name("Type")) &&
    // Without any of them, it can be anything, and mostly is what a single page draws
    (isPart || dict.has("Type") || (isStream && (dict.has("Subtype") || dict.has("N")))) &&
    // Old files have forms that use the resources of the page that they are on (7.8.3)
    (!isContent || dict.has("Resources")) &&
    !dict.has("StructParent") &&
    !dict.has("StructParents")
  );
}

/** Something short that is mostly the same for the same values, and another one for others. */
function outlineOf(value: PdfValue): string {
  if (value instanceof PdfStream) {
    const { data, dict } = value;
    // Of large ones only some of the bytes, because most of them are there once
    const step = Math.max(Math.floor(data.length / 1024), 1);
    let hash = 0;

    for (let at = 0; at < data.length; at += step) {
      hash = Math.imul(hash ^ data[at], 0x01000193);
    }

    return `${data.length} ${hash} ${outlineOf(dict)}`;
  }

  if (value instanceof PdfDict) {
    const entries = value.entries().map(([key, item]) => `${key} ${outlineOf(item)}`);

    return `<${entries.join(" ")}>`;
  }

  if (Array.isArray(value)) {
    // The widths of a font can be thousands
    return `[${value.length} ${value.slice(0, 8).map(outlineOf).join(" ")}]`;
  }

  return value instanceof PdfRef
    ? `${value.num} R`
    : value instanceof PdfName
      ? value.text
      : typeof value === "number"
        ? `${value}`
        : typeof value;
}

/**
 * Keep one for each pair of documents: it remembers what it has copied, so that pages
 * copied one after the other still share their fonts and images.
 */
export class ObjectCopier {
  private readonly copies = new Map<number, PdfValue>();
  /** Objects that belong to their document, or are being looked at */
  private readonly unshared = new Set<number>();
  /** Objects that have their number already, but not their content */
  private readonly pending: Array<[from: PdfRef, to: PdfRef]> = [];
  /** What is copied of something that has resources, which take long to look at */
  private readonly prepared = new Map<PdfDict, PdfDict | PdfStream>();

  /**
   * What to copy instead of something that has resources. Everything by default. Only what copies a part of a document
   * sets this, so that apps without it are smaller.
   */
  prepare: ((value: PdfDict | PdfStream) => PdfDict | PdfStream) | undefined;

  /** Whether drawings come with what the program that made them has kept in them for itself (ISO 32000-1, 14.5) */
  keepPieceInfo = false;

  constructor(
    readonly from: ObjectStore,
    readonly to: ObjectStore,
    /**
     * Decides about an object that is about to be copied: gives what to put in the place
     * of the reference, or undefined for a copy.
     */
    private readonly replace: (ref: PdfRef) => PdfValue | undefined = () => undefined,
    /** What came from other documents already */
    private readonly shared = new SharedObjects(to),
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

  private copyValue(original: PdfValue): PdfValue {
    if (original instanceof PdfRef) {
      return original.document === this.from ? this.copyRef(original) : original;
    }

    const value = this.toCopy(original);

    if (Array.isArray(value)) {
      return value.map(item => this.copyValue(item));
    }

    if (value instanceof PdfDict) {
      return this.copyDict(value);
    }

    if (value instanceof PdfStream) {
      const { dict, data } = withoutCrypt(value);

      return new PdfStream(this.copyDict(dict), data);
    }

    return value;
  }

  private toCopy(value: PdfValue): PdfValue {
    const dict = value instanceof PdfStream ? value.dict : value;

    if (
      !this.prepare ||
      !(value instanceof PdfDict || value instanceof PdfStream) ||
      !(dict instanceof PdfDict && dict.has("Resources"))
    ) {
      return value;
    }

    const known = this.prepared.get(dict) ?? this.prepare(value);

    this.prepared.set(dict, known);

    return known;
  }

  private copyDict(dict: PdfDict): PdfDict {
    const copy = new PdfDict();

    // Resources can have any names, so only a drawing is asked for this one
    const isPrivate = (key: string): boolean =>
      key === "PieceInfo" && !this.keepPieceInfo && dict.name("Subtype") === "Form";

    for (const [key, value] of dict.stored) {
      if (!TAG_NUMBERS.has(key) && !isPrivate(key)) {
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
        copy = this.share(ref);
      }

      if (copy === undefined) {
        const target = this.to.add(null);

        this.pending.push([ref, target]);
        copy = target;
      }

      this.copies.set(ref.num, copy);
    }

    return copy;
  }

  /** The copy of something that pages are drawn with, unless it belongs to its document. */
  private share(ref: PdfRef, depth = 0, owner?: PdfValue): PdfValue | undefined {
    const { num } = ref;
    const known = this.copies.get(num);

    if (known !== undefined || this.unshared.has(num) || depth > MAX_SHARED_DEPTH) {
      return known;
    }

    // Until it is known, also for what contains itself
    this.unshared.add(num);

    const value = this.toCopy(ref.value);

    if (!canBeShared(value, depth > 0) || !this.shareAll(value, depth + 1)) {
      return undefined;
    }

    // In the same document, it is there already
    const copy = this.from === this.to ? ref : this.shared.add(this.copyValue(value), owner);

    this.copies.set(num, copy);

    return copy;
  }

  /** Whether everything that a value refers to can be shared, which it is then. */
  private shareAll(value: PdfValue, depth: number, owner?: PdfValue): boolean {
    if (value instanceof PdfRef) {
      return value.document === this.from && this.share(value, depth, owner) !== undefined;
    }

    if (value instanceof PdfDict && value.has("FontDescriptor")) {
      const rest = value.clone();

      rest.delete("FontDescriptor");

      // PDF.js takes fonts with the same descriptor for one, also if letters are not as wide in both
      return (
        this.shareAll(rest, depth) &&
        this.shareAll(value.raw("FontDescriptor") ?? null, depth, this.copyValue(rest))
      );
    }

    const parts =
      value instanceof PdfStream
        ? value.dict.entries().map(([, item]) => item)
        : value instanceof PdfDict
          ? value.entries().map(([, item]) => item)
          : Array.isArray(value)
            ? value
            : [];

    return parts.every(part => this.shareAll(part, depth));
  }
}
