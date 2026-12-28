/** Finds the objects of a file without its cross-reference tables, by looking at all of it. */

import { ascii, find } from "./bytes";
import { CHAR_CLASS, isDigit, SPACE } from "./chars";
import { readObject } from "./objects";
import { Reader } from "./reader";
import { isName, PdfDict, type PdfRef, PdfStream, toDict } from "./values";
import { MAX_OBJECT_NUMBER } from "./xref";

export interface FoundObject {
  type: "plain";
  pos: number;
  gen: number;
}

export interface FoundObjects {
  /** Where each object starts. If there are several with a number, the last one counts */
  objects: Map<number, FoundObject>;
  /** Numbers of the object streams, in the order of the file */
  objectStreams: number[];
  /** What the trailers say, the last ones first */
  trailers: PdfDict[];
  /** Catalogs, for files without any trailer. The last one first */
  catalogs: PdfRef[];
}

const OBJ = ascii("obj");
const TRAILER = ascii("trailer");

export function findObjects(bytes: Uint8Array, ref: (num: number) => PdfRef): FoundObjects {
  const found: FoundObjects = {
    objects: new Map(),
    objectStreams: [],
    trailers: [],
    catalogs: [],
  };

  // The end of the last object, behind which a trailer can be
  let end = 0;

  const addTrailers = (from: number, to: number): void => {
    for (let at = find(bytes, TRAILER, from, to); at >= 0;) {
      const trailer = toDict(new Reader(bytes, at + TRAILER.length, { ref }).value());

      if (trailer) {
        found.trailers.unshift(trailer);
      }

      at = find(bytes, TRAILER, at + 1, to);
    }
  };

  for (let at = find(bytes, OBJ); at >= 0;) {
    const start = headerStart(bytes, at);
    const object = start === undefined ? undefined : readObject(bytes, start, ref);

    let next = at + OBJ.length;

    if (start !== undefined && object && object.num <= MAX_OBJECT_NUMBER) {
      const { num, gen, value } = object;

      addTrailers(end, start);
      end = start;

      if (num > 0) {
        found.objects.set(num, { type: "plain", pos: start, gen });
      }

      if (value instanceof PdfStream) {
        // Do not look into the data, which can be a whole PDF file
        next = object.end;
        end = next;

        if (isName(value.dict.raw("Type"), "ObjStm")) {
          found.objectStreams.push(num);
        } else if (isName(value.dict.raw("Type"), "XRef")) {
          found.trailers.unshift(value.dict);
        }
      } else if (value instanceof PdfDict && isName(value.raw("Type"), "Catalog")) {
        found.catalogs.unshift(ref(num));
      }
    }

    at = find(bytes, OBJ, next);
  }

  addTrailers(end, bytes.length);

  return found;
}

/** Where the number in front of `0 obj` starts, or undefined if there is none. */
function headerStart(bytes: Uint8Array, obj: number): number | undefined {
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
