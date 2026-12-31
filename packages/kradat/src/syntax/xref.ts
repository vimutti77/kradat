/** Finds the objects of a file by its cross-reference tables (ISO 32000-1, 7.5.4 to 7.5.8). */

import { ascii, findLast } from "./bytes";
import { isDigit } from "./chars";
import { decodeStream } from "./filters";
import { readObject } from "./objects";
import { Reader } from "./reader";
import { isName, PdfDict, type PdfRef, PdfStream } from "./values";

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

interface Section {
  entries: Map<number, XrefEntry>;
  trailer: PdfDict;
  isStream: boolean;
}

type MakeRef = (num: number) => PdfRef;

/** Read all sections, newest first. Gives undefined if one is damaged. */
export function readXref(bytes: Uint8Array, ref: MakeRef): Xref | undefined {
  const start = findStart(bytes);

  if (start === undefined) {
    return undefined;
  }

  let xref: Xref | undefined;
  const seen = new Set<number>();

  for (let pos: number | undefined = start; pos !== undefined && !seen.has(pos);) {
    seen.add(pos);

    const section = readSection(bytes, pos, ref);

    if (!section) {
      return undefined;
    }

    // Files for old and new readers have the objects that only new ones can read in
    // a stream. The table calls them free (7.5.8.4)
    const hybridPos: number | undefined = section.isStream
      ? undefined
      : section.trailer.number("XRefStm");
    const hybrid = hybridPos === undefined ? undefined : readSection(bytes, hybridPos, ref);

    for (const [num, entry] of hybrid?.entries ?? []) {
      if ((section.entries.get(num)?.type ?? "free") === "free") {
        section.entries.set(num, entry);
      }
    }

    if (xref) {
      for (const [num, entry] of section.entries) {
        if (!xref.entries.has(num)) {
          xref.entries.set(num, entry);
        }
      }
    } else {
      xref = { ...section, start: pos };
    }

    // Some writers put 0 for "none"
    pos = section.trailer.number("Prev") || undefined;
  }

  return xref;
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

function readSection(bytes: Uint8Array, pos: number, ref: MakeRef): Section | undefined {
  const reader = new Reader(bytes, pos, { ref });

  reader.skipSpace();

  if (reader.take("xref")) {
    return readTable(reader);
  }

  const value = isDigit(bytes[reader.pos]) ? readObject(bytes, reader.pos, ref)?.value : undefined;

  return value instanceof PdfStream && isName(value.dict.raw("Type"), "XRef")
    ? readStream(value)
    : undefined;
}

function readTable(reader: Reader): Section | undefined {
  const { bytes } = reader;
  const entries = new Map<number, XrefEntry>();

  for (;;) {
    reader.skipSpace();

    if (reader.take("trailer")) {
      const trailer = reader.value();

      return trailer instanceof PdfDict ? { entries, trailer, isStream: false } : undefined;
    }

    const first = reader.integer();

    reader.skipSpace();

    const count = reader.integer();

    if (first === undefined || count === undefined) {
      return undefined;
    }

    let shift = 0;
    let checked = false;

    for (let i = 0; i < count; i++) {
      reader.skipSpace();

      const entryStart = reader.pos;
      const pos = reader.integer();

      reader.skipSpace();

      const gen = reader.integer();

      reader.skipSpace();

      const kind = bytes[reader.pos];

      // n or f. Anything else means that there are fewer entries than promised
      if (pos === undefined || gen === undefined || (kind !== 0x6e && kind !== 0x66)) {
        reader.pos = entryStart;
        break;
      }

      reader.pos++;

      if (first === 1 && !checked && kind === 0x6e) {
        checked = true;

        // Some writers start to count at 1 when the first entry is that of object 0
        if (new Reader(bytes, pos).integer() === i) {
          entries.delete(1);
          shift = 1;

          for (let num = 1; num < i; num++) {
            entries.set(num, { type: "free" });
          }

          entries.delete(i);
        }
      }

      const num = first + i - shift;

      if (num > 0 && num <= MAX_OBJECT_NUMBER) {
        entries.set(num, kind === 0x6e && pos > 0 ? { type: "plain", pos, gen } : { type: "free" });
      }
    }
  }
}

function readStream(stream: PdfStream): Section | undefined {
  const { dict } = stream;
  const widths = dict.numbers("W");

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

  for (let range = 0; range + 1 < index.length; range += 2) {
    for (let i = 0; i < index[range + 1] && at + rowSize <= data.length; i++) {
      const next = at + rowSize;
      const type = field(widths[0], 1);
      const second = field(widths[1], 0);
      const third = field(widths[2], 0);
      const num = index[range] + i;

      at = next;

      if (num > 0 && num <= MAX_OBJECT_NUMBER) {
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

  return { entries, trailer: dict, isStream: true };
}
