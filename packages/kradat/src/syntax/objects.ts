/** Reads the numbered objects of a file: `12 0 obj … endobj` (ISO 32000-1, 7.3.10). */

import { ascii, find } from "./bytes";
import { CHAR_CLASS, isDigit, REGULAR, SPACE } from "./chars";
import { type MakeRef, Reader } from "./reader";
import { PdfDict, type PdfRef, PdfStream, type PdfValue } from "./values";
import type { XrefEntry } from "./xref";

const END = ascii("end");
const OBJ = ascii("obj");
const END_OBJECT = ascii("endobj");

export interface FileObject {
  num: number;
  gen: number;
  value: PdfValue;
  /** Where the object ends in the file. `endobj` can follow */
  end: number;
  /** Whether it was read up to its own end, and not only up to the limit */
  isWhole: boolean;
  /** Whether something in it is wrong, so that other programs can read another value than this one */
  isUnclear: boolean;
}

/** More white space than any program writes in one place. Damaged files can lead there thousands of times */
const MAX_SPACE = 1000;

type Header = Pick<FileObject, "num" | "gen" | "end">;

/** What is in front of the object at this position, such as `12 0 obj`, and where that ends. */
export function readHeader(bytes: Uint8Array, pos: number): Header | undefined {
  if (isDigit(bytes[pos]) && isDigit(bytes[pos - 1])) {
    // Inside of a number
    return undefined;
  }

  const reader = new Reader(bytes, pos);
  const limit = pos + MAX_SPACE;

  reader.skipSpace(limit);

  const num = reader.integer(limit);

  reader.skipSpace(limit);

  const gen = reader.integer(limit);

  reader.skipSpace(limit);

  return num === undefined || gen === undefined || !reader.take("obj")
    ? undefined
    : { num, gen, end: reader.pos };
}

/** Where the number in front of `0 obj` starts, or undefined if there is none. */
export function headerStart(bytes: Uint8Array, obj: number): number | undefined {
  let at = obj;

  const skipBack = (test: (byte: number) => boolean): boolean => {
    const from = at;

    while (at > 0 && test(bytes[at - 1])) {
      at--;
    }

    return at < from;
  };

  const isSpace = (byte: number): boolean => CHAR_CLASS[byte] === SPACE;

  skipBack(isSpace);

  return skipBack(isDigit) && skipBack(isSpace) && skipBack(isDigit) ? at : undefined;
}

/**
 * Where the next object starts, or the end of the file.
 *
 * @param isBehindEnd Whether only those count that stand behind the end of another object. A text can say "12 0 obj" too
 */
export function nextHeader(bytes: Uint8Array, from: number, isBehindEnd = false): number {
  for (let at = find(bytes, OBJ, from); at >= 0; at = find(bytes, OBJ, at + 1)) {
    const start = headerStart(bytes, at);

    if (start !== undefined && start >= from && (!isBehindEnd || isAfterEnd(bytes, start))) {
      return start;
    }
  }

  return bytes.length;
}

/** Whether `endobj` is in front of this position. */
export function isAfterEnd(bytes: Uint8Array, pos: number): boolean {
  while (pos > 0 && CHAR_CLASS[bytes[pos - 1]] === SPACE) {
    pos--;
  }

  return new Reader(bytes, Math.max(0, pos - END_OBJECT.length)).take("endobj");
}

/**
 * Read the object at this position, or give undefined if none starts there.
 *
 * @param limit Where it ends at the latest, also inside of a text
 */
export function readObject(
  bytes: Uint8Array,
  pos: number,
  ref: MakeRef,
  limit = bytes.length,
): FileObject | undefined {
  const header = readHeader(bytes, pos);

  if (!header) {
    return undefined;
  }

  const reader = new Reader(bytes.subarray(0, limit), header.end, { ref });

  return finish(reader, header, reader.value(), bytes, () => limit);
}

/** Read the data behind the dictionary of a stream, and give the whole object. */
function finish(
  reader: Reader,
  { num, gen }: Header,
  value: PdfValue,
  bytes: Uint8Array,
  limit: (from: number) => number,
): FileObject {
  const { pos: end } = reader;

  if (value instanceof PdfDict) {
    reader.skipSpace();

    if (reader.take("stream")) {
      const range = findStreamData(bytes, reader.pos, value, limit);

      // Known from the data, and often an object that nothing else needs
      value.delete("Length");

      return {
        num,
        gen,
        value: new PdfStream(value, bytes.subarray(range.start, range.end)),
        end: range.end,
        isWhole: range.isWhole,
        isUnclear: reader.isUnclear || !range.isLengthRight,
      };
    }
  }

  return { num, gen, value, end, isWhole: !reader.isCut, isUnclear: reader.isUnclear };
}

/** Where an object ends that has all of its parts. Many files have no `endobj` */
export const isAtEnd = (reader: Reader): boolean => {
  reader.skipSpace();

  const { pos } = reader;
  const isEnd = reader.take("endobj") || reader.take("stream");

  reader.pos = pos;

  return isEnd;
};

/**
 * Reads the objects that a table leads to.
 *
 * A text without an end goes on to the end of the file, and somebody can put thousands of them into a small file to
 * keep others busy. So an object that starts inside of another one ends where the next one starts. All others do not,
 * because a text can say "12 0 obj". This does not depend on what was read before: documents read their objects again
 * to find out what has changed.
 */
export class ObjectReader {
  /** Where the table says that an object starts, in the order of the file */
  private readonly starts: Float64Array;
  /** Those of them where one does, and where the ones inside of another one end at the latest */
  private places: { starts: Float64Array; limits: Map<number, number> } | undefined;

  constructor(
    private readonly bytes: Uint8Array,
    entries: Iterable<XrefEntry>,
    private readonly ref: (num: number) => PdfRef,
  ) {
    const starts: number[] = [];

    for (const entry of entries) {
      if (entry.type === "plain") {
        starts.push(entry.pos);
      }
    }

    this.starts = new Float64Array(starts).sort();
  }

  /** Read the object with this number at this position, or give undefined if it does not start there. */
  read(num: number, pos: number): FileObject | undefined {
    const { bytes, ref } = this;
    const near = bytes.subarray(0, nextAfter(this.starts, pos) ?? bytes.length);
    const header = readHeader(bytes, pos);

    if (header?.num !== num) {
      return undefined;
    }

    const limit = (from: number) => nextAfter(this.findPlaces().starts, from) ?? bytes.length;
    const reader = new Reader(near, header.end, { ref });
    const value = reader.value();

    if (isAtEnd(reader)) {
      return finish(reader, header, value, bytes, limit);
    }

    // It is damaged, or the table is: then this is not the start of another object
    const end = this.findPlaces().limits.get(pos) ?? bytes.length;
    const again = new Reader(bytes.subarray(0, end), header.end, { ref });

    return finish(again, header, again.value(), bytes, limit);
  }

  private findPlaces(): { starts: Float64Array; limits: Map<number, number> } {
    if (this.places) {
      return this.places;
    }

    const { bytes } = this;
    const headers = Array.from(this.starts, pos => readHeader(bytes, pos));
    const isStart = headers.map(header => header !== undefined);
    const starts = this.starts.filter((_, i) => isStart[i]);
    const ends = headers.flatMap(header => header?.end ?? []);

    return (this.places = { starts, limits: limitsOf(bytes, starts, ends) });
  }
}

/**
 * Where the values end at the latest that start inside of another one: where the next one starts.
 *
 * @param starts In order
 * @param values Where the value of each starts
 */
function limitsOf(
  bytes: Uint8Array,
  starts: Float64Array,
  values: ArrayLike<number>,
): Map<number, number> {
  const limits = new Map<number, number>();
  let end = 0;

  for (const [i, pos] of starts.entries()) {
    if (pos < end) {
      limits.set(pos, starts[i + 1] ?? bytes.length);
    } else {
      const reader = new Reader(bytes, values[i]);

      reader.value();
      end = reader.pos;
    }
  }

  return limits;
}

const isInWord = (bytes: Uint8Array, pos: number): boolean =>
  pos < bytes.length &&
  CHAR_CLASS[bytes[pos - 1]] === REGULAR &&
  CHAR_CLASS[bytes[pos]] === REGULAR;

/** The first one of these numbers that is larger. They are in order. */
function nextAfter(numbers: Float64Array, number: number): number | undefined {
  let [from, to] = [0, numbers.length];

  while (from < to) {
    const middle = (from + to) >> 1;

    if (numbers[middle] > number) {
      to = middle;
    } else {
      from = middle + 1;
    }
  }

  return numbers[from];
}

/**
 * Where the data of a stream is, from the position behind the word `stream`.
 *
 * @param limit Where it ends at the latest, if its length is wrong
 */
function findStreamData(
  bytes: Uint8Array,
  pos: number,
  dict: PdfDict,
  limit: (from: number) => number,
): { start: number; end: number; isWhole: boolean; isLengthRight: boolean } {
  let start = pos;

  while (bytes[start] === 0x20 || bytes[start] === 0x09) {
    start++;
  }

  if (bytes[start] === 0x0d) {
    start += bytes[start + 1] === 0x0a ? 2 : 1;
  } else if (bytes[start] === 0x0a) {
    start++;
  } else {
    // No line end at all: the spaces belong to the data
    start = pos;
  }

  const length = dict.number("Length");

  if (length !== undefined && length >= 0 && start + length <= bytes.length) {
    const reader = new Reader(bytes, start + length);

    // Not skipSpace(), which would skip comments as well
    while (reader.pos < start + length + MAX_SPACE && CHAR_CLASS[bytes[reader.pos]] === SPACE) {
      reader.pos++;
    }

    if (reader.take("endstream") || reader.take("endobj")) {
      return { start, end: start + length, isWhole: true, isLengthRight: true };
    }
  }

  // The length is wrong or missing
  const last = Math.max(start, limit(start));
  let end = findEnd(bytes, start, last);
  const isWhole = end < last;

  if (isWhole) {
    // The line end in front of the keyword is not part of the data. If the one behind
    // `stream` is only a line feed, a carriage return here is data
    const usesReturns = bytes[start - 1] === 0x0d || bytes[start - 2] === 0x0d;

    end -= end > start && bytes[end - 1] === 0x0a ? 1 : 0;
    end -= end > start && bytes[end - 1] === 0x0d && usesReturns ? 1 : 0;
  }

  return { start, end, isWhole, isLengthRight: false };
}

/**
 * Where the next `endstream` or `endobj` is, or the last place where one can be. Both are looked for at once: in files that have
 * only one of them, each stream took a search for the other one through all the rest of the file.
 */
function findEnd(bytes: Uint8Array, start: number, last: number): number {
  for (let at = find(bytes, END, start, last); at >= 0; at = find(bytes, END, at + 1, last)) {
    const reader = new Reader(bytes, at);

    if (reader.take("endstream") || reader.take("endobj")) {
      return at;
    }
  }

  return last;
}

/**
 * Reads the objects in an object stream (7.5.7). They end as those of `ObjectReader`. If several start at the same place,
 * the last one has the value, and the others have none, as in PDF.js.
 */
export class PackedReader {
  /** Their numbers, and where they start */
  readonly index: Array<[num: number, pos: number]> = [];
  /** The place in the index of each number */
  private readonly places = new Map<number, number>();
  private readonly starts: Float64Array;
  /** The number of the last object at each place */
  private readonly owners = new Map<number, number>();
  private limits: Map<number, number> | undefined;
  private readonly isIndexUnclear: boolean;

  constructor(
    private readonly data: Uint8Array,
    dict: PdfDict,
    private readonly ref: MakeRef,
  ) {
    const reader = new Reader(data);
    const count = Math.min(dict.number("N") ?? 0, data.length);
    const first = dict.number("First") ?? 0;

    for (let i = 0; i < count; i++) {
      const num = reader.next();
      const offset = reader.next();

      if (typeof num !== "number" || typeof offset !== "number") {
        break;
      }

      if (!this.places.has(num)) {
        this.places.set(num, i);
      }

      this.index.push([num, first + offset]);
      this.owners.set(first + offset, num);
    }

    this.starts = Float64Array.from(this.owners.keys()).sort();
    this.isIndexUnclear = reader.isUnclear || this.places.size < count;
  }

  /** All objects in the order of the index, or undefined if other programs can read other ones. */
  readClearly(): Array<[num: number, value: PdfValue]> | undefined {
    const { index, data } = this;
    const objects: Array<[number, PdfValue]> = [];

    for (const [i, [num, pos]] of index.entries()) {
      const next = index[i + 1]?.[1] ?? data.length;
      const reader = new Reader(data.subarray(0, next), pos, { ref: this.ref });

      objects.push([num, reader.value()]);

      if (pos >= next || reader.isUnclear || (reader.pos === next && isInWord(data, next))) {
        return undefined;
      }
    }

    return this.isIndexUnclear ? undefined : objects;
  }

  /**
   * Read the object with this number, or give null if there is none.
   *
   * @param place Where it should be in the index
   */
  read(num: number, place: number): PdfValue {
    const { index, data } = this;
    const at = index[place]?.[0] === num ? place : this.places.get(num);

    if (at === undefined) {
      return null;
    }

    const [, pos] = index[at];

    if (this.owners.get(pos) !== num) {
      return null;
    }

    const next = nextAfter(this.starts, pos) ?? data.length;
    const reader = new Reader(data.subarray(0, next), pos, { ref: this.ref });
    const value = reader.value();
    // Nothing else can end between two letters or digits
    const isWhole = !reader.isCut && !(reader.pos === next && isInWord(data, next));

    if (isWhole) {
      return value;
    }

    this.limits ??= limitsOf(data, this.starts, this.starts);

    const end = this.limits.get(pos) ?? data.length;

    return new Reader(data.subarray(0, end), pos, { ref: this.ref }).value();
  }
}
