/** Reads the numbered objects of a file: `12 0 obj … endobj` (ISO 32000-1, 7.3.10). */

import { ascii, find } from "./bytes";
import { CHAR_CLASS, isDigit, SPACE } from "./chars";
import { Reader } from "./reader";
import { PdfDict, type PdfRef, PdfStream, type PdfValue } from "./values";

const END = ascii("end");
const OBJ = ascii("obj");

export interface FileObject {
  num: number;
  gen: number;
  value: PdfValue;
  /** Where the object ends in the file. `endobj` can follow */
  end: number;
}

/** What is in front of the object at this position, such as `12 0 obj`, and where that ends. */
function readHeader(
  bytes: Uint8Array,
  pos: number,
): { num: number; gen: number; end: number } | undefined {
  const reader = new Reader(bytes, pos);

  if (isDigit(bytes[pos]) && isDigit(bytes[pos - 1])) {
    // Inside of a number
    return undefined;
  }

  reader.skipSpace();

  const num = reader.integer();

  reader.skipSpace();

  const gen = reader.integer();

  reader.skipSpace();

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

/** Where the next object starts, or the end of the file. */
function nextHeader(bytes: Uint8Array, from: number): number {
  for (let at = find(bytes, OBJ, from); at >= 0; at = find(bytes, OBJ, at + 1)) {
    const start = headerStart(bytes, at);

    if (start !== undefined && start >= from) {
      return start;
    }
  }

  return bytes.length;
}

/** How much is read of all objects before they end at the next one, in sizes of the file. Usually, it is one */
const MAX_READ = 20;

/**
 * Reads the objects of a file. A text without an end goes on to the end of the file, and somebody can put thousands of
 * them into a small file to keep others busy. So after a while, each object ends where the next one starts. Before
 * that, it does not: a text can say "1 0 obj".
 */
export class ObjectReader {
  private left: number;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly ref: (num: number) => PdfRef,
  ) {
    this.left = MAX_READ * bytes.length;
  }

  /** Read the object at this position, or give undefined if none starts there. */
  read(pos: number): FileObject | undefined {
    const object = readObject(this.bytes, pos, this.ref, this.left <= 0);

    // The data of a stream is not read here
    if (object && !(object.value instanceof PdfStream)) {
      this.left -= object.end - pos;
    }

    return object;
  }
}

/**
 * Read the object at this position, or give undefined if none starts there.
 *
 * @param isAlone Whether it ends where the next one starts, also inside of a text
 */
export function readObject(
  bytes: Uint8Array,
  pos: number,
  ref: (num: number) => PdfRef,
  isAlone = false,
): FileObject | undefined {
  const header = readHeader(bytes, pos);

  if (!header) {
    return undefined;
  }

  const { num, gen } = header;
  const part = isAlone ? bytes.subarray(0, nextHeader(bytes, header.end)) : bytes;
  const reader = new Reader(part, header.end, { ref });
  const value = reader.value();
  const { pos: end } = reader;

  if (value instanceof PdfDict) {
    reader.skipSpace();

    if (reader.take("stream")) {
      const range = findStreamData(bytes, reader.pos, value);

      // Known from the data, and often an object that nothing else needs
      value.delete("Length");

      return {
        num,
        gen,
        value: new PdfStream(value, bytes.subarray(range.start, range.end)),
        end: range.end,
      };
    }
  }

  return { num, gen, value, end };
}

/** Where the data of a stream is, from the position behind the word `stream`. */
function findStreamData(
  bytes: Uint8Array,
  pos: number,
  dict: PdfDict,
): { start: number; end: number } {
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
    while (CHAR_CLASS[bytes[reader.pos]] === SPACE) {
      reader.pos++;
    }

    if (reader.take("endstream") || reader.take("endobj")) {
      return { start, end: start + length };
    }
  }

  // The length is wrong or missing
  let end = findEnd(bytes, start);

  if (end < bytes.length) {
    // The line end in front of the keyword is not part of the data. If the one behind
    // `stream` is only a line feed, a carriage return here is data
    const usesReturns = bytes[start - 1] === 0x0d || bytes[start - 2] === 0x0d;

    end -= end > start && bytes[end - 1] === 0x0a ? 1 : 0;
    end -= end > start && bytes[end - 1] === 0x0d && usesReturns ? 1 : 0;
  }

  return { start, end };
}

/**
 * Where the next `endstream` or `endobj` is, or the end of the file. Both are looked for at once: in files that have
 * only one of them, each stream took a search for the other one through all the rest of the file.
 */
function findEnd(bytes: Uint8Array, start: number): number {
  for (let at = find(bytes, END, start); at >= 0; at = find(bytes, END, at + 1)) {
    const reader = new Reader(bytes, at);

    if (reader.take("endstream") || reader.take("endobj")) {
      return at;
    }
  }

  return bytes.length;
}

/** Reads the objects in an object stream (7.5.7). */
export class PackedReader {
  /** Their numbers, and where they start */
  readonly index: Array<[num: number, pos: number]> = [];
  /** The place in the index of each number */
  private readonly places = new Map<number, number>();
  private left: number;

  constructor(
    private readonly data: Uint8Array,
    dict: PdfDict,
    private readonly ref: (num: number) => PdfRef,
  ) {
    const reader = new Reader(data);
    const count = Math.min(dict.number("N") ?? 0, data.length);
    const first = dict.number("First") ?? 0;

    this.left = MAX_READ * data.length;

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
    }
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
    // As in a file, see ObjectReader
    const end = this.left > 0 ? data.length : (index[at + 1]?.[1] ?? data.length);

    if (end <= pos) {
      return null;
    }

    const reader = new Reader(data.subarray(0, end), pos, { ref: this.ref });
    const value = reader.value();

    this.left -= reader.pos - pos;

    return value;
  }
}
