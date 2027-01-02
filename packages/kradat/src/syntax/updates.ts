/**
 * Finds out if the updates behind a file have only one meaning (ISO 32000-1, 7.5.6).
 *
 * Damaged files are normal, and each program has its own way to read them. Some believe the tables, some search the file
 * for objects, and some do both. So somebody can write an update that shows one thing in one program, and another thing
 * in the next one. Reading is lenient, but behind a signature, nobody may be able to do that.
 */

import { ascii, find, findLast } from "./bytes";
import { CHAR_CLASS, isDigit, REGULAR, SPACE } from "./chars";
import { decodeStream } from "./filters";
import { headerStart, isAfterEnd, isAtEnd, PackedReader, readHeader, readObject } from "./objects";
import { type MakeRef, Reader } from "./reader";
import type { ObjectStore, SourceFile } from "./store";
import { isName, PdfStream, type PdfValue, toDict } from "./values";
import { readSection, readSections, readXref, type Section, type XrefEntry } from "./xref";

const OBJ = ascii("obj");
const TRAILER = ascii("trailer");
const START_XREF = ascii("startxref");

const UNKNOWN_GENERATION = 65535;

type Entries = Map<number, XrefEntry>;

/** An object in the updates */
interface Place {
  num: number;
  gen: number;
  start: number;
  /** Behind the word `obj` */
  valueStart: number;
  /** Where the value ends, or the data of a stream */
  end: number;
}

/**
 * Check what was written behind a file. Gives undefined if programs can find different objects in it. Otherwise, it gives
 * where the objects are that a later update removed again: programs that search the file still find them.
 *
 * @param before The file without the updates
 * @param after The same file with them
 */
export function readUpdates(before: ObjectStore, after: ObjectStore): Entries | undefined {
  const [old, file] = [before.source, after.source];

  if (!old || !file || old.prefix.length !== file.prefix.length) {
    return undefined;
  }

  const updates = new Updates(before, old, after, file);

  return updates.areClear() ? updates.removed : undefined;
}

class Updates {
  /** What programs find that search the file, but not those that believe the tables */
  readonly removed: Entries = new Map();

  private readonly bytes: Uint8Array;
  /** Where the updates begin */
  private readonly from: number;
  /** The tables and streams with entries in the updates */
  private readonly sections: readonly Section[];
  /** The entries as they are in the file. In those of the documents, Kradat corrects wrong ones */
  private readonly entries: Entries;
  private readonly oldEntries: Entries;
  /** Where the tables say that an object starts */
  private readonly places = new Map<number, Place>();
  /** The numbers in each object stream, for each time that it was written */
  private readonly packed = new Map<number, number[][]>();
  /** The last object with each number, for programs that search the file */
  private readonly last: Entries = new Map();
  /** The generations that references in the updates name, by number */
  private readonly generations = new Map<number, Set<number>>();

  constructor(
    private readonly before: ObjectStore,
    private readonly old: SourceFile,
    private readonly after: ObjectStore,
    private readonly file: SourceFile,
  ) {
    this.bytes = file.bytes;
    this.from = old.bytes.length;
    this.entries = readXref(file.bytes, after.ref)?.entries ?? new Map();
    this.oldEntries = readXref(old.bytes, before.ref)?.entries ?? new Map();
    this.sections = (readSections(file.bytes, this.ref) ?? [])
      .flatMap(section => [section, ...(section.hybrid ? [section.hybrid] : [])])
      .filter(section => section.start >= this.from);
  }

  areClear(): boolean {
    return (
      this.sections.length > 0 &&
      this.isEndClear() &&
      this.sections.every(section => this.isSectionClear(section)) &&
      this.areObjectsClear() &&
      this.arePackedObjectsClear() &&
      this.areLastObjectsUsed() &&
      this.areReferencesClear() &&
      !this.hasHiddenObjects() &&
      !this.hasHiddenTrailers()
    );
  }

  private readonly ref: MakeRef = (num, gen) => {
    this.generations.set(num, (this.generations.get(num) ?? new Set()).add(gen));

    return this.after.ref(num);
  };

  /** Some programs look for the last `%%EOF` first, and others for the last `startxref`. */
  private isEndClear(): boolean {
    const { bytes } = this;
    const reader = new Reader(bytes, findLast(bytes, START_XREF) + START_XREF.length);

    reader.pos = behindSpace(bytes, reader.pos);
    reader.integer();
    reader.pos = behindSpace(bytes, reader.pos);

    return reader.take("%%EOF") && behindSpace(bytes, reader.pos) === bytes.length;
  }

  private isSectionClear(section: Section): boolean {
    const { entries, trailer, hybrid } = section;
    const isHybrid = this.sections.some(other => other.hybrid === section);
    // Programs that do not know such streams see that these were removed
    const isAnyRemoved = [...(hybrid?.entries.keys() ?? [])].some(
      num => entries.get(num)?.type === "free" && isUsed(this.oldEntries.get(num)),
    );

    return (
      !section.isUnclear &&
      !isAnyRemoved &&
      (isHybrid || this.isRoot(trailer.ref("Root")?.num)) &&
      [...entries].every(([num, entry]) => this.isEntryClear(num, entry)) &&
      (!section.isStream || this.addSection(section))
    );
  }

  private isRoot(num: number | undefined): boolean {
    return (
      num !== undefined &&
      [this.file, this.old].some(({ trailer }) => trailer.ref("Root")?.num === num)
    );
  }

  private isEntryClear(num: number, entry: XrefEntry): boolean {
    const old = this.oldEntries.get(num);

    // What was wrong before was signed like that
    if (entry.type === "free" || isSameEntry(entry, old)) {
      return true;
    }

    // With another generation, it is not the object that older references name
    if (isUsed(old) && genOf(old) !== genOf(entry)) {
      return false;
    }

    // The others are for `arePackedObjectsClear()`
    return entry.type === "packed" || this.isObjectAt(num, entry);
  }

  private isObjectAt(num: number, { pos, gen }: XrefEntry & { type: "plain" }): boolean {
    const place = this.placeAt(pos);

    if (place?.num !== num || place.gen !== gen) {
      return false;
    }

    if (place.start >= this.from) {
      this.places.set(place.start, place);
    }

    return true;
  }

  private placeAt(pos: number): Place | undefined {
    const start = behindSpace(this.bytes, pos);
    const header = isDigit(this.bytes[start]) ? readHeader(this.bytes, start) : undefined;

    return (
      header && {
        num: header.num,
        gen: header.gen,
        start,
        valueStart: header.end,
        end: header.end,
      }
    );
  }

  /** Streams with entries are objects themselves, but many programs do not list them. */
  private addSection({ start }: Section): boolean {
    const place = this.placeAt(start);
    const isNew = [this.entries, this.oldEntries].every(
      entries => !isUsed(entries.get(place?.num ?? 0)),
    );

    if (place && isNew) {
      this.places.set(start, place);
    }

    return this.places.has(start);
  }

  private areObjectsClear(): boolean {
    let end = this.from;

    return this.sortedPlaces().every(place => {
      const { num, gen, start } = place;
      const object = readObject(this.bytes, start, this.ref);

      if (!object || object.isUnclear || start < end) {
        return false;
      }

      const { value } = object;

      end = object.end;
      place.end = end;
      this.last.set(num, { type: "plain", pos: start, gen });

      if (!this.isKindClear(num, value, start)) {
        return false;
      }

      return value instanceof PdfStream
        ? !isName(value.dict.raw("Type"), "ObjStm") || this.unpack(value, place)
        : isAtEnd(new Reader(this.bytes, end));
    });
  }

  private sortedPlaces(): Place[] {
    return [...this.places.values()].sort((a, b) => a.start - b.start);
  }

  /** Programs that search the file also believe other trailers and catalogs. */
  private isKindClear(num: number, value: PdfValue, start?: number): boolean {
    const type = toDict(value)?.raw("Type");

    return isName(type, "XRef")
      ? start !== undefined && this.isUsedSection(start)
      : !isName(type, "Catalog") || this.isRoot(num);
  }

  /** Some programs write a stream and a table for the same entries, and only the table is used. */
  private isUsedSection(start: number): boolean {
    if (this.sections.some(section => section.start === start)) {
      return true;
    }

    const section = readSection(this.bytes, start, this.ref);

    return (
      section?.isUnclear === false &&
      this.isRoot(section.trailer.ref("Root")?.num) &&
      [...section.entries].every(
        ([num, entry]) =>
          [this.entries, this.oldEntries].some(entries => isSameEntry(entry, entries.get(num))) ||
          (entry.type === "plain" && this.places.get(entry.pos)?.num === num),
      )
    );
  }

  private unpack(value: PdfStream, { num: stream, gen }: Place): boolean {
    const { security } = this.after;
    const decrypted = security?.decrypt(value, stream, gen) ?? value;
    const objects =
      decrypted instanceof PdfStream
        ? new PackedReader(decodeStream(decrypted).data, decrypted.dict, this.ref).readClearly()
        : undefined;

    for (const [index, [num]] of objects?.entries() ?? []) {
      this.last.set(num, { type: "packed", stream, index });
    }

    this.packed.set(stream, [
      ...(this.packed.get(stream) ?? []),
      (objects ?? []).map(([num]) => num),
    ]);

    return objects?.every(object => this.isKindClear(...object)) === true;
  }

  /** The entries of what is in object streams have to be right, and there may be nothing without an entry. */
  private arePackedObjectsClear(): boolean {
    const listed = new Set<string>();
    const oldPacks = new Map<number, number[]>();
    const oldPack = (stream: number): number[] => {
      const value = isUsed(this.oldEntries.get(stream)) ? this.before.read(stream) : null;
      const numbers =
        oldPacks.get(stream) ??
        (value instanceof PdfStream
          ? new PackedReader(decodeStream(value).data, value.dict, this.before.ref).index
          : []
        ).map(([num]) => num);

      oldPacks.set(stream, numbers);

      return numbers;
    };

    for (const entries of [this.entries, ...this.sections.map(section => section.entries)]) {
      for (const [num, entry] of entries) {
        if (entry.type === "packed" && !isSameEntry(entry, this.oldEntries.get(num))) {
          const packs = this.packed.get(entry.stream) ?? [oldPack(entry.stream)];

          if (!packs.some(numbers => numbers[entry.index] === num)) {
            return false;
          }
        }

        if (entry.type === "packed" && this.packed.has(entry.stream)) {
          listed.add(`${num} ${entry.stream} ${entry.index}`);
        }
      }
    }

    return [...this.packed].every(([stream, packs]) =>
      packs
        .flatMap(numbers => [...numbers.entries()])
        .every(([i, num]) => listed.has(`${num} ${stream} ${i}`)),
    );
  }

  private areLastObjectsUsed(): boolean {
    const size = this.file.trailer.number("Size") ?? 0;

    for (const [num, entry] of this.last) {
      const used = this.entries.get(num);
      const isSection =
        entry.type === "plain" && this.sections.some(({ start }) => start === entry.pos);

      if (!isUsed(used)) {
        this.removed.set(num, entry);
      } else if (!isSameEntry(this.withoutSpace(used), entry)) {
        return false;
      }

      // Some programs leave out all objects from there on
      if (num >= size && !isSection) {
        return false;
      }
    }

    return size >= (this.old.trailer.number("Size") ?? 0);
  }

  private withoutSpace(entry: XrefEntry): XrefEntry {
    return entry.type === "plain" ? { ...entry, pos: behindSpace(this.bytes, entry.pos) } : entry;
  }

  /** To some programs, `12 1 R` is not `12 0 obj`, and to others it is. */
  private areReferencesClear(): boolean {
    return [...this.generations].every(([num, generations]) => {
      const entry = this.entries.get(num);

      return (
        !isUsed(entry) ||
        [...generations].every(
          gen =>
            gen === genOf(entry) ||
            // Word writes this for objects in object streams, so all programs know it
            (gen === UNKNOWN_GENERATION && entry.type === "packed"),
        )
      );
    });
  }

  /** Whether there are objects without an entry, also in the data of streams and in texts. */
  private hasHiddenObjects(): boolean {
    const { bytes, from } = this;
    const places = this.sortedPlaces();
    let next = 0;

    for (let at = find(bytes, OBJ, from); at >= 0; at = find(bytes, OBJ, at + OBJ.length)) {
      while (next < places.length && places[next].end <= at) {
        next++;
      }

      const place = places.at(next);
      const start = headerStart(bytes, at);

      if (place && place.valueStart === at + OBJ.length) {
        if (start !== place.start) {
          return true;
        }
      } else if (place && place.start < at ? this.isFound(start) : isWord(bytes, at)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Whether programs that search the file find an object inside of another one. Most of them look at the start of each
   * line. A text such as "See 12 0 obj" is fine.
   */
  private isFound(start: number | undefined): boolean {
    return (
      start !== undefined &&
      // Then positions can count from two places, and lead to the middle of a text
      (this.file.prefix.length > 0 ||
        startsLine(this.bytes, start) ||
        isAfterEnd(this.bytes, start))
    );
  }

  private hasHiddenTrailers(): boolean {
    const { bytes, from } = this;

    for (let at = find(bytes, TRAILER, from); at >= 0; at = find(bytes, TRAILER, at + 1)) {
      const reader = new Reader(bytes, at + TRAILER.length);

      reader.skipSpace();

      if (reader.take("<<") && !this.sections.some(section => section.trailerStart === at)) {
        return true;
      }
    }

    return false;
  }
}

const isUsed = (entry: XrefEntry | undefined): entry is Exclude<XrefEntry, { type: "free" }> =>
  entry !== undefined && entry.type !== "free";

/** Objects in object streams have 0 (7.5.7). */
const genOf = (entry: XrefEntry): number => (entry.type === "plain" ? entry.gen : 0);

function isSameEntry(a: XrefEntry, b: XrefEntry | undefined): boolean {
  switch (a.type) {
    case "plain":
      return b?.type === "plain" && a.pos === b.pos && a.gen === b.gen;
    case "packed":
      return b?.type === "packed" && a.stream === b.stream && a.index === b.index;
    default:
      return !isUsed(b);
  }
}

/** Not with a reader, which would skip comments as well. */
function behindSpace(bytes: Uint8Array, pos: number): number {
  while (CHAR_CLASS[bytes[pos]] === SPACE) {
    pos++;
  }

  return pos;
}

function startsLine(bytes: Uint8Array, pos: number): boolean {
  while (CHAR_CLASS[bytes[pos - 1]] === SPACE) {
    pos--;

    if (bytes[pos] === 0x0a || bytes[pos] === 0x0d) {
      return true;
    }
  }

  return false;
}

/** Whether this is the word `obj`, and not a part of `endobj` or `object`. */
const isWord = (bytes: Uint8Array, at: number): boolean =>
  (CHAR_CLASS[bytes[at - 1]] !== REGULAR || isDigit(bytes[at - 1])) &&
  !/^[a-z]$/i.test(String.fromCharCode(bytes[at + OBJ.length] ?? 0));
