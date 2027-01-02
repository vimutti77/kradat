/**
 * The values a PDF file is made of (ISO 32000-1, 7.3).
 *
 * Null, booleans, numbers and arrays are plain JavaScript values. The other kinds
 * are the classes below.
 */

import { formatDate, parseDate } from "./date";
import { PdfError } from "./errors";
import { reporterOf, textFrom } from "./options";
import { decodeText, encodeText } from "./text-string";

/**
 * A value in a PDF file (ISO 32000-1, 7.3). For null, booleans, numbers and arrays, Kradat uses the
 * values of JavaScript. All others are classes.
 */
export type PdfValue =
  null | boolean | number | PdfName | PdfString | PdfDict | PdfStream | PdfRef | PdfArray;

/** The items can be references. Their `value` is the object. */
export type PdfArray = PdfValue[];

/**
 * A name such as `/Type`. The same text always returns the same object, so you can compare names
 * with `===`.
 */
export class PdfName {
  private static readonly cache = new Map<string, WeakRef<PdfName>>();
  private static readonly registry = new FinalizationRegistry<string>(text => {
    if (!PdfName.cache.get(text)?.deref()) {
      PdfName.cache.delete(text);
    }
  });

  /** Only for TypeScript, which takes classes with the same members for the same */
  declare private readonly kind: "name";

  private constructor(
    /** The text of the name, without the slash */
    readonly text: string,
  ) {}

  /**
   * Get the name with this text.
   *
   * @param text The text without the slash, such as `Type`
   */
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

const ESCAPE = "\u001b";
/** Escape characters, alone or around the code of a language (7.9.2.2) */
const ESCAPES = new RegExp(`(${ESCAPE}[a-z]{2}(?:[a-z]{2})?${ESCAPE})|${ESCAPE}`, "gi");

/** A string of bytes: text, or binary data such as a signature. */
export class PdfString {
  declare private readonly kind: "string";

  constructor(
    /** The bytes as they are in the file, without encryption */
    readonly bytes: Uint8Array,
    /** Whether to write the string as `<48656C6C6F>` instead of `(Hello)` */
    readonly hex = false,
  ) {}

  /**
   * Create a string from a text in any language.
   *
   * @param text The text of the string
   */
  static ofText(text: string): PdfString {
    const given =
      typeof text === "string" ? text : textFrom(text, "text of a string", reporterOf());

    // Between two of them, viewers hide the text, such as in lines that somebody copied from a terminal
    return new PdfString(encodeText(given.replace(ESCAPES, "$1")));
  }

  /**
   * Create a string from a date.
   *
   * @param date The date and the time
   */
  static ofDate(date: Date): PdfString {
    return PdfString.ofText(formatDate(date));
  }

  /** The bytes as text, decoded from UTF-16, UTF-8 or PDFDocEncoding */
  get text(): string {
    return decodeText(this.bytes);
  }

  /** The bytes as a date, such as `D:20261231235959Z`, or undefined if they are not a date */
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
 * A document has only one reference for each object, so you can compare references with `===`.
 */
export class PdfRef {
  private constructor(
    /** @internal */
    readonly document: RefTarget,
    /** The number of the object */
    readonly num: number,
  ) {}

  /** @internal Callers get theirs from `pdf.objects.ref()`, which has only one for each object. */
  static to(document: RefTarget, num: number): PdfRef {
    return new PdfRef(document, num);
  }

  /** The object, or null if there is none */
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
 * The functions that read an entry follow references. They return `undefined` if the entry is
 * missing, is null, or has another type. `raw()` returns the reference itself.
 */
export class PdfDict {
  private readonly map = new Map<string, PdfValue>();

  constructor(entries: DictEntries = {}) {
    for (const key in entries) {
      this.set(key, entries[key]);
    }
  }

  /** The number of entries */
  get size(): number {
    return this.map.size;
  }

  /**
   * Whether the dictionary has an entry with this name.
   *
   * @param key The name of the entry, without the slash, such as `Type`
   */
  has(key: string): boolean {
    return this.map.has(key);
  }

  /** The names of all entries, without the slash */
  keys(): string[] {
    return [...this.map.keys()];
  }

  /**
   * @internal The same as `entries()` without a list of them, which takes long for all dictionaries of
   * a file. Whoever goes through it can set entries that are there, but not add any.
   */
  get stored(): ReadonlyMap<string, PdfValue> {
    return this.map;
  }

  /** The entries as they are stored, including references */
  entries(): Array<[string, PdfValue]> {
    return [...this.map];
  }

  /** The value as it is stored, which can be a reference */
  raw(key: string): PdfValue | undefined {
    return this.map.get(key);
  }

  /** The reference of an entry, if it has one */
  ref(key: string): PdfRef | undefined {
    const value = this.map.get(key);

    return value instanceof PdfRef ? value : undefined;
  }

  /** The value. If the entry is a reference, this is its object. */
  get(key: string): Exclude<PdfValue, PdfRef | null> | undefined {
    return deref(this.map.get(key)) ?? undefined;
  }

  /** The value, if it is true or false */
  bool(key: string): boolean | undefined {
    const value = this.get(key);

    return typeof value === "boolean" ? value : undefined;
  }

  /** The value, if it is a number */
  number(key: string): number | undefined {
    const value = this.get(key);

    return typeof value === "number" ? value : undefined;
  }

  /** The text of a name, without the slash */
  name(key: string): string | undefined {
    const value = this.get(key);

    return value instanceof PdfName ? value.text : undefined;
  }

  /** The value, if it is a string. To get its text, use `text()`. */
  string(key: string): PdfString | undefined {
    const value = this.get(key);

    return value instanceof PdfString ? value : undefined;
  }

  /** The text of a string */
  text(key: string): string | undefined {
    return this.string(key)?.text;
  }

  /** The array itself. Its items can be references. */
  array(key: string): PdfArray | undefined {
    const value = this.get(key);

    return Array.isArray(value) ? value : undefined;
  }

  /** An array of numbers, or undefined if it contains anything else */
  numbers(key: string): number[] | undefined {
    return toNumbers(this.get(key));
  }

  /** The dictionary, or the dictionary of a stream */
  dict(key: string): PdfDict | undefined {
    return toDict(this.get(key));
  }

  /** The value, if it is a stream */
  stream(key: string): PdfStream | undefined {
    const value = this.get(key);

    return value instanceof PdfStream ? value : undefined;
  }

  /**
   * Set an entry. `undefined` and `null` remove it, because they mean the same in a PDF file.
   *
   * @param value The new value, which can be a reference
   */
  set(key: string, value: PdfValue | undefined): this {
    if (value === undefined || value === null) {
      this.map.delete(key);
    } else {
      this.map.set(key, value);
    }

    return this;
  }

  /** Remove an entry. Returns whether it existed. */
  delete(key: string): boolean {
    return this.map.delete(key);
  }

  /** A copy of the dictionary, with the same values */
  clone(): PdfDict {
    const copy = new PdfDict();

    for (const [key, value] of this.map) {
      copy.map.set(key, value);
    }

    return copy;
  }
}

/** A dictionary with data. `decodeStream()` decodes the data. */
export class PdfStream {
  /**
   * @internal Only there while the data is still encrypted, because the file could be opened without the password that
   * it needs. The key also depends on the generation of the object (7.6.2)
   */
  lock: { generation: number } | undefined;
  private bytes: Uint8Array;

  /** @param data The data, encoded with the filters that the dictionary names, if any */
  constructor(
    /** The dictionary, which describes the data and its filters */
    readonly dict: PdfDict,
    data: Uint8Array,
  ) {
    this.bytes = data;
  }

  /**
   * The data as it is in the file: with its filters, but without encryption. Do not change it. If only the attachments
   * of a file are encrypted, and it was opened without the password, reading their data is an error with the code
   * `password`
   */
  get data(): Uint8Array {
    if (this.lock) {
      throw passwordNeeded();
    }

    return this.bytes;
  }

  /** @internal The data for whoever compares or writes it. It can still be encrypted */
  get rawData(): Uint8Array {
    return this.bytes;
  }

  /**
   * Replace the data.
   *
   * @param filter The filter that the new data is encoded with. Without it, Kradat compresses the
   * data when you save the document
   */
  setData(data: Uint8Array, filter?: string): void {
    this.bytes = data;
    this.lock = undefined;
    this.dict.set("Filter", filter === undefined ? undefined : PdfName.of(filter));
    this.dict.delete("DecodeParms");
  }
}

/** Files can have everything but their attachments open for everybody (ISO 32000-1, 7.6.5) */
export const passwordNeeded = (): PdfError =>
  new PdfError(
    "password",
    "The attachments of the document are encrypted. Open the document with its password: loadPdf(file, { password })",
  );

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
