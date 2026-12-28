/** Reads the numbered objects of a file: `12 0 obj … endobj` (ISO 32000-1, 7.3.10). */

import { ascii, find } from "./bytes";
import { CHAR_CLASS, isDigit, SPACE } from "./chars";
import { Reader } from "./reader";
import { PdfDict, type PdfRef, PdfStream, type PdfValue } from "./values";

const ENDSTREAM = ascii("endstream");
const ENDOBJ = ascii("endobj");

export interface FileObject {
  num: number;
  gen: number;
  value: PdfValue;
  /** Where the object ends in the file. `endobj` can follow */
  end: number;
}

/** Read the object at this position, or give undefined if none starts there. */
export function readObject(
  bytes: Uint8Array,
  pos: number,
  ref: (num: number) => PdfRef,
): FileObject | undefined {
  const reader = new Reader(bytes, pos, { ref });

  if (isDigit(bytes[pos]) && isDigit(bytes[pos - 1])) {
    // Inside of a number
    return undefined;
  }

  reader.skipSpace();

  const num = reader.integer();

  reader.skipSpace();

  const gen = reader.integer();

  reader.skipSpace();

  if (num === undefined || gen === undefined || !reader.take("obj")) {
    return undefined;
  }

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
  const ends = [ENDSTREAM, ENDOBJ]
    .map(keyword => find(bytes, keyword, start))
    .filter(at => at >= 0);

  let end = Math.min(...ends, bytes.length);

  if (ends.length > 0) {
    // The line end in front of the keyword is not part of the data. If the one behind
    // `stream` is only a line feed, a carriage return here is data
    const usesReturns = bytes[start - 1] === 0x0d || bytes[start - 2] === 0x0d;

    end -= end > start && bytes[end - 1] === 0x0a ? 1 : 0;
    end -= end > start && bytes[end - 1] === 0x0d && usesReturns ? 1 : 0;
  }

  return { start, end };
}

/** Read the objects in an object stream (7.5.7): their numbers and where they start. */
export function readPackedIndex(
  data: Uint8Array,
  dict: PdfDict,
): Array<[num: number, pos: number]> {
  const reader = new Reader(data);
  const count = Math.min(dict.number("N") ?? 0, data.length);
  const first = dict.number("First") ?? 0;
  const index: Array<[number, number]> = [];

  for (let i = 0; i < count; i++) {
    const num = reader.next();
    const offset = reader.next();

    if (typeof num !== "number" || typeof offset !== "number") {
      break;
    }

    index.push([num, first + offset]);
  }

  return index;
}
