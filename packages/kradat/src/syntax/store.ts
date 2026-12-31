/** The objects of a document: read from a file when needed, changed, and added. */

import { ascii, find, sameBytes } from "./bytes";
import { PdfError } from "./errors";
import { decodeStream } from "./filters";
import { type FileObject, ObjectReader, PackedReader, readObject } from "./objects";
import { Reader } from "./reader";
import { findObjects, type FoundObjects } from "./recover";
import { Security } from "./security";
import {
  deref,
  isName,
  type PdfArray,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
  type RefTarget,
} from "./values";
import { readXref, type XrefEntry } from "./xref";

/** The file that the objects come from. */
export interface SourceFile {
  /** From `%PDF-` on: positions in the file count from there */
  bytes: Uint8Array;
  /** What comes before it. Not part of the document, but signatures cover it */
  prefix: Uint8Array;
  entries: Map<number, XrefEntry>;
  /** The newest trailer */
  trailer: PdfDict;
  /** Where the newest cross-reference section is, or undefined if none was usable */
  xrefStart?: number;
  xrefIsStream: boolean;
}

/** What a document has of the trailer of its file */
const IN_TRAILER = ["Root", "Info", "ID"];

/** Values nested deeper than this contain themselves */
const MAX_DEPTH = 1000;

/**
 * What is needed to read another object, such as the length of a stream, is a number, and needs little itself. With more
 * than these, the file has a stream for the length of a stream, and so on: that is no length, whatever is in it
 */
const MAX_NEEDED = 10;

interface OpenOptions {
  password?: string;
}

/** All objects of a document, by their numbers */
export class ObjectStore implements RefTarget {
  /**
   * The entries `Root`, `Info` and `ID` of the trailer. Kradat creates the other entries when it
   * writes the file
   */
  readonly trailer = new PdfDict();
  /** @internal */
  source?: SourceFile;
  /** @internal */
  security?: Security;

  /** Objects that were read, changed or added. A removed one is null */
  private readonly loaded = new Map<number, PdfValue>();
  private readonly refs = new Map<number, PdfRef>();
  private readonly refOfValue = new WeakMap<object, PdfRef>();
  private readonly loading = new Set<number>();
  /** Object streams that are unpacked, by number */
  private readonly packed = new Map<number, PackedReader>();
  private nextNum = 1;
  /** Numbers that did not come from the file */
  private readonly added = new Set<number>();
  /** References in the file to numbers from here on lead nowhere */
  private fileSize = Infinity;
  /** All objects in the file, looked for when a position is wrong */
  private found?: FoundObjects;
  /** While Kradat looks for them */
  private search?: { isFirst: boolean; isEnough: boolean };
  /** Reads those of the file that is the source now */
  private objects?: ObjectReader;

  /** @internal */
  static create(): ObjectStore {
    return new ObjectStore();
  }

  /** @internal Open a file. Throws `invalid-file` or `password` if that is not possible. */
  static open(file: Uint8Array, { password }: OpenOptions = {}): ObjectStore {
    const store = new ObjectStore();
    const header = Math.max(0, find(file, ascii("%PDF-"), 0, 1024 + 5));

    // Positions should count from the header, but in some files they count from the start
    for (const start of new Set([header, 0])) {
      if (store.openWithXref(file, start, password)) {
        return store;
      }
    }

    store.openWithoutXref(file, header, password);

    return store;
  }

  /** @internal A file as it is, for whoever wants to compare it with what the document is now. */
  static ofSource(source: SourceFile, security: Security | undefined): ObjectStore {
    const store = new ObjectStore();
    // References lead to the objects of the store that they come from
    const adopted = (value: PdfValue): PdfValue =>
      value instanceof PdfRef
        ? store.ref(value.num)
        : Array.isArray(value)
          ? value.map(adopted)
          : value instanceof PdfDict
            ? new PdfDict(
                Object.fromEntries(value.entries().map(([key, item]) => [key, adopted(item)])),
              )
            : value;
    const trailer = new PdfDict();

    for (const [key, value] of source.trailer.entries()) {
      trailer.set(key, adopted(value));
    }

    store.security = security;
    store.rebase({ ...source, trailer });

    for (const key of IN_TRAILER) {
      store.trailer.set(key, trailer.raw(key));
    }

    return store;
  }

  /** Get the reference to an object. There is only one reference for each number */
  readonly ref = (num: number): PdfRef => {
    let ref = this.refs.get(num);

    if (!ref) {
      ref = PdfRef.to(this, num);
      this.refs.set(num, ref);
    }

    return ref;
  };

  /**
   * A reference as it is in the file. If no object has the number, a new one could get
   * it later, so the reference is to object 0 instead, which never exists.
   */
  private readonly fileRef = (num: number): PdfRef => this.ref(num < this.fileSize ? num : 0);

  /**
   * The object with this number, or null if there is none.
   *
   * @param num The number of the object, as in `12 0 R`
   */
  get(num: number): PdfValue {
    const value = this.loaded.get(num);

    if (value !== undefined) {
      return value;
    }

    // An object that needs itself to be read, such as a stream whose length is inside of it
    if (this.loading.has(num) || this.loading.size > MAX_NEEDED) {
      return null;
    }

    this.loading.add(num);

    try {
      const object = this.read(num);

      this.set(this.ref(num), object);

      return object;
    } finally {
      this.loading.delete(num);
    }
  }

  /** Add an object. Returns its reference. */
  add(value: PdfValue): PdfRef {
    const ref = this.ref(this.nextNum++);

    this.added.add(ref.num);
    this.set(ref, value);

    return ref;
  }

  /**
   * Replace the value of an object.
   *
   * @param ref The reference to the object, from `ref()`, `refOf()` or `add()`
   */
  set(ref: PdfRef, value: PdfValue): void {
    if (ref.document !== this) {
      throw new PdfError("foreign-object", `${ref.toString()} belongs to another document`);
    }

    this.loaded.set(ref.num, value);

    if (isContainer(value)) {
      this.refOfValue.set(value, ref);
    }
  }

  /** @internal Whether an object was added, so that nothing in the file can refer to it. */
  isNew(num: number): boolean {
    return this.added.has(num);
  }

  /**
   * @internal Whether the file has a value, also if it was changed or removed since. What never got a number was read
   * inside of another object, because Kradat gives one to everything that it adds.
   */
  isInFile(value: PdfArray | PdfDict | PdfStream): boolean {
    const ref = this.refOfValue.get(value);

    return (
      this.source !== undefined &&
      (!ref || (this.source.entries.get(ref.num)?.type ?? "free") !== "free")
    );
  }

  /** Remove an object. References to it then lead to null. */
  remove(ref: PdfRef): void {
    this.set(ref, null);
  }

  /** The reference to a value, or undefined if the value is not an object with its own number */
  refOf(value: PdfValue): PdfRef | undefined {
    const ref = isContainer(value) ? this.refOfValue.get(value) : undefined;

    // It can have been replaced since
    return ref && this.loaded.get(ref.num) === value ? ref : undefined;
  }

  /** @internal One more than the highest number in use. */
  get size(): number {
    return this.nextNum;
  }

  /** The numbers of all objects, including unused ones */
  numbers(): number[] {
    const numbers = new Set(this.loaded.keys());

    for (const [num, entry] of this.source?.entries ?? []) {
      if (entry.type !== "free") {
        numbers.add(num);
      }
    }

    return [...numbers].filter(num => this.loaded.get(num) !== null).sort((a, b) => a - b);
  }

  /** @internal The objects that differ from the file, by number. A removed one is null. */
  changes(): Map<number, PdfValue> {
    const changes = new Map<number, PdfValue>();

    this.tidy(this.trailer);

    for (const [num, value] of this.loaded) {
      this.tidy(value);

      // Reading the original again needs no copies, and finds changes at any depth
      if (!sameValue(value, this.read(num))) {
        changes.set(num, value);
      }
    }

    return changes;
  }

  /**
   * @internal Make references of what is inside of a value but is an object of its own, and
   * objects of streams, which cannot be inside of anything.
   */
  tidy(value: PdfValue, depth = 0): void {
    if (depth > MAX_DEPTH) {
      throw new PdfError("invalid-use", "A dictionary or array contains itself");
    }

    const tidied = (item: PdfValue): PdfValue => {
      const ref = this.refOf(item);

      if (ref || item instanceof PdfStream) {
        return ref ?? this.add(item);
      }

      this.tidy(item, depth + 1);

      return item;
    };

    if (Array.isArray(value)) {
      for (const [i, item] of value.entries()) {
        value[i] = tidied(item);
      }
    } else if (value instanceof PdfDict) {
      for (const [key, item] of value.stored) {
        value.set(key, tidied(item));
      }
    } else if (value instanceof PdfStream) {
      this.tidy(value.dict, depth);
    }
  }

  /** @internal The generation of an object in the file. New objects have 0. */
  generation(num: number): number {
    const entry = this.source?.entries.get(num);

    return entry?.type === "plain" ? entry.gen : 0;
  }

  /**
   * @internal Before the document goes on from a file that was written as a whole: that one has nothing of what is not used
   * anymore. Somebody can still have it, such as a page that was removed, so it is read from the old file. It only
   * comes back into a file if something leads to it again.
   */
  leaveSource({ entries }: SourceFile): void {
    for (const num of this.numbers()) {
      if (!entries.has(num)) {
        this.get(num);
        this.added.add(num);
      }
    }
  }

  /** @internal Go on with another file, which has the same objects. */
  rebase(source: SourceFile): void {
    this.source = { ...source, trailer: copyOf(source.trailer) };
    this.found = undefined;
    this.objects = undefined;
    this.packed.clear();
    this.reserve(source);
    this.useSize(this.nextNum);
  }

  /** @internal Give new objects no numbers that a file has for what is not in the document. */
  reserve({ entries }: SourceFile): void {
    this.nextNum = Math.max(this.nextNum, highestKey(entries) + 1);
  }

  private useSize(size: number): void {
    this.nextNum = size;
    this.fileSize = size;
  }

  private openWithXref(file: Uint8Array, start: number, password?: string): boolean {
    const bytes = file.subarray(start);
    const xref = readXref(bytes, this.fileRef);

    // What the tables themselves needed was not found yet, and must not count as missing
    this.loaded.clear();

    if (!xref) {
      return false;
    }

    this.source = {
      bytes,
      prefix: file.subarray(0, start),
      entries: xref.entries,
      trailer: xref.trailer,
      xrefStart: xref.start,
      xrefIsStream: xref.isStream,
    };
    this.useTrailer(xref.trailer, password);

    if (this.trailer.dict("Root")?.dict("Pages")) {
      this.useSize(highestKey(xref.entries) + 1);

      return true;
    }

    this.reset();

    return false;
  }

  private openWithoutXref(file: Uint8Array, start: number, password?: string): void {
    const bytes = file.subarray(start);
    const found = findObjects(bytes, this.fileRef);
    const entries = new Map<number, XrefEntry>(found.objects);

    this.source = {
      bytes,
      prefix: file.subarray(0, start),
      entries,
      trailer: new PdfDict(),
      xrefIsStream: false,
    };
    this.found = found;

    // The key comes first, because objects in streams can only be found with it
    const encrypted = found.trailers.find(trailer => trailer.dict("Encrypt"));

    if (encrypted) {
      this.useTrailer(encrypted, password);
    }

    this.addPackedEntries(found, entries);
    this.useSize(highestKey(entries) + 1);

    const isCatalog = (value: PdfValue | undefined): boolean => {
      const target = deref(value);

      return target instanceof PdfDict && target.dict("Pages") !== undefined;
    };
    const trailer = found.trailers.find(candidate => isCatalog(candidate.raw("Root")));
    const root =
      trailer?.raw("Root") ?? this.findCatalog(found, isCatalog) ?? this.catalogWithoutPages(found);

    if (!root) {
      throw new PdfError("invalid-file", "This is not a PDF, or it is too damaged to read");
    }

    this.source.trailer = trailer ?? encrypted ?? new PdfDict();
    this.trailer.set("Root", root);

    for (const key of ["Info", "ID"]) {
      this.trailer.set(key, found.trailers.find(candidate => candidate.has(key))?.raw(key));
    }
  }

  private findCatalog(
    found: FoundObjects,
    isCatalog: (value: PdfValue) => boolean,
  ): PdfRef | undefined {
    const plain = found.catalogs.find(isCatalog);

    if (plain) {
      return plain;
    }

    for (const [num, entry] of this.source?.entries ?? []) {
      const ref = this.ref(num);

      if (entry.type === "packed" && isCatalog(ref)) {
        const { value } = ref;

        if (value instanceof PdfDict && isName(value.raw("Type"), "Catalog")) {
          return ref;
        }
      }
    }

    return undefined;
  }

  /** A catalog that does not lead to the pages, or a new one, if the file has any pages. */
  private catalogWithoutPages({ catalogs }: FoundObjects): PdfRef | undefined {
    const hasPages = this.numbers().some(num => {
      const value = this.get(num);

      return value instanceof PdfDict && isName(value.raw("Type"), "Page");
    });

    return hasPages
      ? (catalogs[0] ?? this.add(new PdfDict({ Type: PdfName.of("Catalog") })))
      : undefined;
  }

  /** Objects in object streams, unless there is a newer one with the number. */
  private addPackedEntries(found: FoundObjects, entries: Map<number, XrefEntry>): void {
    for (const stream of found.objectStreams) {
      const streamPos = found.objects.get(stream)?.pos ?? 0;

      for (const [index, [num]] of this.unpack(stream).index.entries()) {
        const existing = entries.get(num);

        if (existing?.type !== "plain" || existing.pos < streamPos) {
          entries.set(num, { type: "packed", stream, index });
        }
      }
    }

    // Read before all entries were known
    this.loaded.clear();
  }

  private useTrailer(trailer: PdfDict, password?: string): void {
    const encrypt = trailer.dict("Encrypt");

    if (encrypt) {
      const id = deref(trailer.array("ID")?.[0]);

      this.security = Security.open(
        encrypt,
        id instanceof PdfString ? id.bytes : new Uint8Array(0),
        password,
      );
      // Read without the key
      this.loaded.clear();
    }

    for (const key of IN_TRAILER) {
      this.trailer.set(key, copyOf(trailer.raw(key) ?? null));
    }
  }

  private reset(): void {
    this.source = undefined;
    this.objects = undefined;
    this.security = undefined;
    this.loaded.clear();
    this.packed.clear();

    for (const key of this.trailer.keys()) {
      this.trailer.delete(key);
    }
  }

  /** @internal Read an object from the file, as it was before any change. */
  read(num: number): PdfValue {
    const entry = this.source?.entries.get(num);

    if (!entry || entry.type === "free") {
      return null;
    }

    if (entry.type === "packed") {
      return this.readPacked(num, entry);
    }

    const object = this.readPlain(num, entry);

    if (!object) {
      return null;
    }

    // The encryption dictionary itself is not encrypted
    return this.security && object.value !== null && !this.isEncryptDict(num)
      ? this.security.decrypt(object.value, num, object.gen)
      : object.value;
  }

  private isEncryptDict(num: number): boolean {
    return this.source?.trailer.ref("Encrypt")?.num === num;
  }

  private readPlain(
    num: number,
    { pos, limit }: XrefEntry & { type: "plain" },
  ): FileObject | undefined {
    if (!this.source) {
      return undefined;
    }

    const { bytes, entries } = this.source;

    if (limit !== undefined) {
      return readObject(bytes, pos, this.fileRef, limit);
    }

    this.objects ??= new ObjectReader(
      bytes,
      Array.from(entries.values()).flatMap(entry => (entry.type === "plain" ? entry.pos : [])),
      this.fileRef,
    );

    const object = this.objects.read(num, pos);

    if (object) {
      return object;
    }

    // The position is wrong. Look where the object really is
    if (this.search?.isFirst) {
      this.search.isEnough = false;

      return undefined;
    }

    this.found ??= this.findAll(bytes);

    const actual = this.found.objects.get(num);

    if (!actual || actual.pos === pos) {
      return undefined;
    }

    if (!this.search) {
      entries.set(num, actual);
    }

    return readObject(bytes, actual.pos, this.fileRef, actual.limit);
  }

  /**
   * Find out where the objects really are. The streams on the way need their lengths, which are objects at wrong places as
   * well. Each of them began a search of its own, inside of the others. So the first search does without these
   * lengths, and the second one knows where they are.
   */
  private findAll(bytes: Uint8Array): FoundObjects {
    const read = [this.loaded, this.packed];
    const before = read.map(objects => new Set(objects.keys()));
    const find = (isFirst: boolean): FoundObjects => {
      this.search = { isFirst, isEnough: true };

      const found = findObjects(bytes, this.fileRef);

      // What was read meanwhile can be missing, or be from a wrong place
      for (const [i, objects] of read.entries()) {
        for (const num of [...objects.keys()]) {
          if (!before[i].has(num)) {
            objects.delete(num);
          }
        }
      }

      return found;
    };

    this.found = find(true);

    const found = this.search?.isEnough ? this.found : find(false);

    this.search = undefined;

    return found;
  }

  private readPacked(num: number, entry: XrefEntry & { type: "packed" }): PdfValue {
    return this.unpack(entry.stream).read(num, entry.index);
  }

  private unpack(num: number): PackedReader {
    let objects = this.packed.get(num);

    if (!objects) {
      const stream = this.source?.entries.get(num)?.type === "plain" ? this.read(num) : null;

      objects =
        stream instanceof PdfStream
          ? new PackedReader(decodeStream(stream).data, stream.dict, this.fileRef)
          : new PackedReader(new Uint8Array(0), new PdfDict(), this.fileRef);
      this.packed.set(num, objects);
    }

    return objects;
  }
}

/** Whether two places can share the value. A name is the same everywhere, but means nothing. */
const isContainer = (value: PdfValue): value is PdfArray | PdfDict | PdfStream =>
  Array.isArray(value) || value instanceof PdfDict || value instanceof PdfStream;

/** Not Math.max(), which cannot take thousands of arguments. */
function highestKey(entries: Map<number, unknown>): number {
  let highest = 0;

  for (const num of entries.keys()) {
    highest = Math.max(highest, num);
  }

  return highest;
}

/** Whether two values would be written the same way. */
export function sameValue(a: PdfValue, b: PdfValue): boolean {
  if (a === b) {
    return true;
  }

  if (a instanceof PdfRef || b instanceof PdfRef) {
    // A reference that leads nowhere means null, and can have been written as that
    return isMissing(a) && isMissing(b);
  }

  if (a instanceof PdfString) {
    return b instanceof PdfString && sameBytes(a.bytes, b.bytes);
  }

  if (a instanceof PdfDict) {
    return b instanceof PdfDict && sameDict(a, b);
  }

  if (a instanceof PdfStream) {
    return (
      b instanceof PdfStream &&
      sameDict(a.dict, b.dict) &&
      !a.lock === !b.lock &&
      sameBytes(a.rawData, b.rawData)
    );
  }

  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((item, i) => sameValue(item, b[i]))
  );
}

/**
 * A copy of a value, but not of the objects that it refers to. Some files have the information in
 * the trailer itself. If that were the same as in the source, nobody would see what has changed.
 */
function copyOf<T extends PdfValue>(value: T): T;
function copyOf(value: PdfValue): PdfValue {
  if (Array.isArray(value)) {
    return value.map(item => copyOf(item));
  }

  return value instanceof PdfDict
    ? new PdfDict(Object.fromEntries(value.entries().map(([key, item]) => [key, copyOf(item)])))
    : value;
}

const isMissing = (value: PdfValue): boolean =>
  value === null || (value instanceof PdfRef && value.value === null);

const sameDict = (a: PdfDict, b: PdfDict): boolean =>
  a.entries().every(([key, value]) => sameValue(value, b.raw(key) ?? null)) &&
  b.entries().every(([key, value]) => a.has(key) || isMissing(value));
