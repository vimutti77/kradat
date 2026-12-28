/**
 * The values a PDF file is made of (ISO 32000-1, 7.3).
 *
 * Null, booleans, numbers and arrays are plain JavaScript values. The other kinds
 * are the classes below.
 */

import { formatDate, parseDate } from "./date";
import { decodeText, encodeText } from "./text-string";

export type PdfValue =
  null | boolean | number | PdfName | PdfString | PdfDict | PdfStream | PdfRef | PdfArray;

/** Items can be references: read them with {@link deref}, or `PdfDict.array()`. */
export type PdfArray = PdfValue[];

/** A name such as `/Type`. The same text always gives the same object, so `===` works. */
export class PdfName {
  private static readonly cache = new Map<string, WeakRef<PdfName>>();
  private static readonly registry = new FinalizationRegistry<string>(text => {
    if (!PdfName.cache.get(text)?.deref()) {
      PdfName.cache.delete(text);
    }
  });

  /** Only for TypeScript, which takes classes with the same members for the same */
  declare private readonly kind: "name";

  private constructor(readonly text: string) {}

  static of(text: string): PdfName {
    let name = PdfName.cache.get(text)?.deref();

    if (!name) {
      name = new PdfName(text);
      PdfName.cache.set(text, new WeakRef(name));
      PdfName.registry.register(name, text);
    }

    return name;
  }

  toString(): string {
    return `/${this.text}`;
  }
}

/** A string of bytes: text, or binary data such as a signature. */
export class PdfString {
  declare private readonly kind: "string";

  constructor(
    readonly bytes: Uint8Array,
    /** Whether to write it as `<48656C6C6F>` instead of `(Hello)` */
    readonly hex = false,
  ) {}

  static ofText(text: string): PdfString {
    return new PdfString(encodeText(text));
  }

  static ofDate(date: Date): PdfString {
    return PdfString.ofText(formatDate(date));
  }

  /** The bytes as a text string: UTF-16, UTF-8 or PDFDocEncoding. */
  get text(): string {
    return decodeText(this.bytes);
  }

  /** The bytes as a date, such as `D:20261231235959Z`, or undefined if it is none. */
  get date(): Date | undefined {
    return parseDate(this.text);
  }

  toString(): string {
    return this.text;
  }
}

/** Where references look up their object. */
export interface RefTarget {
  /** The object with this number, or null if there is none. */
  get(num: number): PdfValue;
}

/**
 * A reference to an object of a document, such as `12 0 R`.
 *
 * It knows its document, and a document has only one for each object, so `===` works.
 */
export class PdfRef {
  constructor(
    readonly document: RefTarget,
    readonly num: number,
  ) {}

  /** The object, or null if there is none. */
  get value(): Exclude<PdfValue, PdfRef> {
    return deref(this.document.get(this.num));
  }

  toString(): string {
    return `${this.num} 0 R`;
  }
}

/** Damaged files can have references that go in circles */
const MAX_REFS = 32;

/** The value itself, or what the reference points to. */
export function deref(value: PdfValue | undefined): Exclude<PdfValue, PdfRef> {
  let current = value ?? null;

  for (let i = 0; current instanceof PdfRef; i++) {
    current = i < MAX_REFS ? current.document.get(current.num) : null;
  }

  return current;
}

export type DictEntries = Record<string, PdfValue | undefined>;

/**
 * A dictionary.
 *
 * Reading follows references, and gives `undefined` for a missing or null entry and
 * for one of another type. `raw()` gives the reference itself.
 */
export class PdfDict {
  private readonly map = new Map<string, PdfValue>();

  constructor(entries: DictEntries = {}) {
    for (const key in entries) {
      this.set(key, entries[key]);
    }
  }

  get size(): number {
    return this.map.size;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  keys(): string[] {
    return [...this.map.keys()];
  }

  /** The entries as they are stored, references included. */
  entries(): Array<[string, PdfValue]> {
    return [...this.map];
  }

  raw(key: string): PdfValue | undefined {
    return this.map.get(key);
  }

  /** The reference stored under a key, if it is one. */
  ref(key: string): PdfRef | undefined {
    const value = this.map.get(key);

    return value instanceof PdfRef ? value : undefined;
  }

  get(key: string): Exclude<PdfValue, PdfRef | null> | undefined {
    return deref(this.map.get(key)) ?? undefined;
  }

  bool(key: string): boolean | undefined {
    const value = this.get(key);

    return typeof value === "boolean" ? value : undefined;
  }

  number(key: string): number | undefined {
    const value = this.get(key);

    return typeof value === "number" ? value : undefined;
  }

  /** The text of a name, without the slash. */
  name(key: string): string | undefined {
    const value = this.get(key);

    return value instanceof PdfName ? value.text : undefined;
  }

  string(key: string): PdfString | undefined {
    const value = this.get(key);

    return value instanceof PdfString ? value : undefined;
  }

  text(key: string): string | undefined {
    return this.string(key)?.text;
  }

  /** The array itself. Its items can be references. */
  array(key: string): PdfArray | undefined {
    const value = this.get(key);

    return Array.isArray(value) ? value : undefined;
  }

  /** An array of numbers, or undefined if anything else is in it. */
  numbers(key: string): number[] | undefined {
    return toNumbers(this.get(key));
  }

  /** The dictionary, also that of a stream. */
  dict(key: string): PdfDict | undefined {
    return toDict(this.get(key));
  }

  stream(key: string): PdfStream | undefined {
    const value = this.get(key);

    return value instanceof PdfStream ? value : undefined;
  }

  /** Set an entry. `undefined` and `null` remove it, which means the same in a PDF. */
  set(key: string, value: PdfValue | undefined): this {
    if (value === undefined || value === null) {
      this.map.delete(key);
    } else {
      this.map.set(key, value);
    }

    return this;
  }

  delete(key: string): boolean {
    return this.map.delete(key);
  }

  /** A copy that shares its values. */
  clone(): PdfDict {
    const copy = new PdfDict();

    for (const [key, value] of this.map) {
      copy.map.set(key, value);
    }

    return copy;
  }
}

/** A dictionary with data. `decodeStream()` undoes the filters the data went through. */
export class PdfStream {
  private bytes: Uint8Array;

  /** @param data With the filters that the dictionary names, if any */
  constructor(
    readonly dict: PdfDict,
    data: Uint8Array,
  ) {
    this.bytes = data;
  }

  /** The data as it is in the file: with its filters, without encryption. Do not change it. */
  get data(): Uint8Array {
    return this.bytes;
  }

  /**
   * Replace the data.
   *
   * @param filter The filter the new data went through. None if left out: it is
   * compressed when the document is saved
   */
  setData(data: Uint8Array, filter?: string): void {
    this.bytes = data;
    this.dict.set("Filter", filter === undefined ? undefined : PdfName.of(filter));
    this.dict.delete("DecodeParms");
  }
}

export const toDict = (value: PdfValue | undefined): PdfDict | undefined => {
  const target = deref(value);

  return target instanceof PdfDict ? target : target instanceof PdfStream ? target.dict : undefined;
};

export const toNumbers = (value: PdfValue | undefined): number[] | undefined => {
  const target = deref(value);

  if (!Array.isArray(target)) {
    return undefined;
  }

  const numbers = target.map(deref);

  return numbers.every(item => typeof item === "number") ? numbers : undefined;
};

export const isName = (value: PdfValue | undefined, text: string): boolean => {
  const target = deref(value);

  return target instanceof PdfName && target.text === text;
};
