/** Finds the objects of a file by its cross-reference tables (ISO 32000-1, 7.5.4 to 7.5.8). */

import { ascii, findLast } from "./bytes";
import { isDigit } from "./chars";
import { decodeStream } from "./filters";
import { readObject } from "./objects";
import { type MakeRef, Reader } from "./reader";
import { isName, PdfDict, PdfStream } from "./values";

/** Where an object is. */
export type XrefEntry =
  | { type: "free" }
  /** At this position in the file. The search for objects knows where it ends at the latest, see `ObjectReader` */
  | { type: "plain"; pos: number; gen: number; limit?: number }
  /** In the object stream with this number */
  | { type: "packed"; stream: number; index: number };

export interface Xref {
  entries: Map<number, XrefEntry>;
  /** The newest trailer */
  trailer: PdfDict;
  /** The position that the next incremental update has to link to */
  start: number;
  /** Whether the newest section is a stream. An update should be of the same kind */
  isStream: boolean;
}

/** Numbers above this are damage: no reader supports them (Annex C.2, with room to spare) */
export const MAX_OBJECT_NUMBER = 1 << 24;

export interface Section {
  /** Where it is */
  start: number;
  entries: Map<number, XrefEntry>;
  trailer: PdfDict;
  /** Where the word `trailer` is. Streams have none */
  trailerStart?: number;
  isStream: boolean;
  /**
   * Files for old and new readers have the objects that only new ones can read in a stream. The table calls them
   * free (7.5.8.4)
   */
  hybrid?: Section;
  /** Whether something in it is wrong, so that other programs can read other entries */
  isUnclear: boolean;
}

/** Find all objects. Gives undefined if a section is damaged. */
export function readXref(bytes: Uint8Array, ref: MakeRef): Xref | undefined {
  const [newest, ...older] = readSections(bytes, ref) ?? [];

  if (!newest) {
    return undefined;
  }

  const { entries, trailer, start, isStream } = newest;

  addHybrid(newest);

  for (const section of older) {
    addHybrid(section);

    for (const [num, entry] of section.entries) {
      if (!entries.has(num)) {
        entries.set(num, entry);
      }
    }
  }

  return { entries, trailer, start, isStream };
}

function addHybrid({ entries, hybrid }: Section): void {
  for (const [num, entry] of hybrid?.entries ?? []) {
    if ((entries.get(num)?.type ?? "free") === "free") {
      entries.set(num, entry);
    }
  }
}

/** Read all sections, the newest one first. Gives undefined if one is damaged. */
export function readSections(bytes: Uint8Array, ref: MakeRef): Section[] | undefined {
  const start = findStart(bytes);

  if (start === undefined) {
    return undefined;
  }

  const sections: Section[] = [];
  const seen = new Set<number>();

  for (let pos: number | undefined = start; pos !== undefined && !seen.has(pos);) {
    seen.add(pos);

    const section = readSection(bytes, pos, ref);

    if (!section) {
      return undefined;
    }

    const hybridPos: number | undefined = section.isStream
      ? undefined
      : section.trailer.number("XRefStm");

    if (hybridPos !== undefined) {
      section.hybrid = readSection(bytes, hybridPos, ref);
      section.isUnclear ||= !section.hybrid;
    }

    sections.push(section);

    // Some writers put 0 for "none"
    pos = section.trailer.number("Prev") || undefined;
  }

  return sections;
}

/** The number behind the last `startxref`. */
function findStart(bytes: Uint8Array): number | undefined {
  const keyword = findLast(bytes, ascii("startxref"));

  if (keyword < 0) {
    return undefined;
  }

  const reader = new Reader(bytes, keyword + 9);

  reader.skipSpace();

  return reader.integer();
}

/** Read the table or the stream with entries at this position. */
export function readSection(bytes: Uint8Array, pos: number, ref: MakeRef): Section | undefined {
  const reader = new Reader(bytes, pos, { ref });

  reader.skipSpace();

  const { pos: start } = reader;

  if (reader.take("xref")) {
    return readTable(reader, start);
  }

  const object = isDigit(bytes[start]) ? readObject(bytes, start, ref) : undefined;

  return object?.value instanceof PdfStream && isName(object.value.dict.raw("Type"), "XRef")
    ? readStream(object.value, start, object.isUnclear)
    : undefined;
}

function readTable(reader: Reader, start: number): Section | undefined {
  const { bytes } = reader;
  const entries = new Map<number, XrefEntry>();
  let isUnclear = false;
  let rows = 0;

  for (;;) {
    reader.skipSpace();

    const { pos: trailerStart } = reader;

    if (reader.take("trailer")) {
      const trailer = reader.value();

      isUnclear ||= reader.isUnclear || rows > entries.size;

      return trailer instanceof PdfDict
        ? { start, entries, trailer, trailerStart, isStream: false, isUnclear }
        : undefined;
    }

    const first = reader.integer();

    reader.skipSpace();

    const count = reader.integer();

    if (first === undefined || count === undefined) {
      return undefined;
    }

    let shift = 0;
    let checked = false;
    let rowEnd = Infinity;

    for (let i = 0; i < count; i++) {
      reader.skipSpace();

      const entryStart = reader.pos;
      const pos = reader.integer();
      const posEnd = reader.pos;

      reader.skipSpace();

      const gen = reader.integer();
      const genEnd = reader.pos;

      reader.skipSpace();

      const kind = bytes[reader.pos];

      // n or f. Anything else means that there are fewer entries than promised
      if (pos === undefined || gen === undefined || (kind !== 0x6e && kind !== 0x66)) {
        reader.pos = entryStart;
        isUnclear = true;
        break;
      }

      // Some programs count on 20 bytes for each entry, and others only on the words (7.5.4)
      isUnclear ||=
        entryStart > rowEnd ||
        posEnd !== entryStart + 10 ||
        genEnd !== entryStart + 16 ||
        reader.pos !== entryStart + 17 ||
        (kind === 0x6e && pos === 0);
      rowEnd = entryStart + 20;
      reader.pos++;

      if (first === 1 && !checked && kind === 0x6e) {
        checked = true;

        // Some writers start to count at 1 when the first entry is that of object 0
        if (new Reader(bytes, pos).integer() === i) {
          entries.delete(1);
          shift = 1;
          isUnclear = true;

          for (let num = 1; num < i; num++) {
            entries.set(num, { type: "free" });
          }

          entries.delete(i);
        }
      }

      const num = first + i - shift;

      if (num > 0 && num <= MAX_OBJECT_NUMBER) {
        rows++;
        entries.set(num, kind === 0x6e && pos > 0 ? { type: "plain", pos, gen } : { type: "free" });
      }
    }
  }
}

function readStream(
  stream: PdfStream,
  start: number,
  isObjectUnclear: boolean,
): Section | undefined {
  const { dict } = stream;
  const widths = dict.numbers("W");
  let isUnclear = isObjectUnclear;
  let rows = 0;

  if (!widths || widths.length < 3 || widths.some(width => width < 0 || width > 8)) {
    return undefined;
  }

  const { data } = decodeStream(stream);
  const entries = new Map<number, XrefEntry>();
  const index = dict.numbers("Index") ?? [0, dict.number("Size") ?? 0];
  let at = 0;

  const field = (width: number, fallback: number): number => {
    let value = 0;

    for (let i = 0; i < width; i++) {
      value = value * 256 + data[at++];
    }

    return width > 0 ? value : fallback;
  };

  const rowSize = widths.reduce((sum, width) => sum + width, 0);

  if (rowSize === 0) {
    return undefined;
  }

  isUnclear ||= index.length % 2 > 0;

  for (let range = 0; range + 1 < index.length; range += 2) {
    isUnclear ||= at + index[range + 1] * rowSize > data.length;

    for (let i = 0; i < index[range + 1] && at + rowSize <= data.length; i++) {
      const next = at + rowSize;
      const type = field(widths[0], 1);
      const second = field(widths[1], 0);
      const third = field(widths[2], 0);
      const num = index[range] + i;

      at = next;
      isUnclear ||= type > 2 || (type === 1 && second === 0);

      if (num > 0 && num <= MAX_OBJECT_NUMBER) {
        rows++;
        entries.set(
          num,
          type === 1 && second > 0
            ? { type: "plain", pos: second, gen: third }
            : type === 2
              ? { type: "packed", stream: second, index: third }
              : { type: "free" },
        );
      }
    }
  }

  isUnclear ||= rows > entries.size;

  return { start, entries, trailer: dict, isStream: true, isUnclear };
}
