/** Finds the objects of a file without its cross-reference tables, by looking at all of it. */

import { ascii, find } from "./bytes";
import { headerStart, nextHeader, readObject } from "./objects";
import { Reader } from "./reader";
import { isName, PdfDict, type PdfRef, PdfStream, toDict } from "./values";
import { MAX_OBJECT_NUMBER } from "./xref";

export interface FoundObject {
  type: "plain";
  pos: number;
  gen: number;
  /** Where it ends at the latest, see `ObjectReader` */
  limit: number;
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
  // What starts before these is inside of another object or trailer, so it ends where the next one starts. Otherwise,
  // each text without an end would be read up to the end of the file
  let objectEnd = 0;
  let trailerEnd = 0;

  const addTrailers = (from: number, to: number): void => {
    for (let at = find(bytes, TRAILER, from, to); at >= 0;) {
      const next = find(bytes, TRAILER, at + 1, to);
      const isInside = at < trailerEnd;
      const limit = isInside ? (next >= 0 ? next : to) : bytes.length;
      const reader = new Reader(bytes.subarray(0, limit), at + TRAILER.length, { ref });
      const trailer = toDict(reader.value());

      if (trailer) {
        found.trailers.unshift(trailer);
      }

      trailerEnd = isInside ? trailerEnd : reader.pos;
      at = next;
    }
  };

  for (let at = find(bytes, OBJ); at >= 0;) {
    const start = headerStart(bytes, at);
    const isInside = start !== undefined && start < objectEnd;
    const limit = isInside ? nextHeader(bytes, at + OBJ.length) : bytes.length;
    const object = start === undefined ? undefined : readObject(bytes, start, ref, limit);

    let next = at + OBJ.length;

    if (object && !isInside) {
      objectEnd = object.end;
    }

    if (start !== undefined && object && object.num <= MAX_OBJECT_NUMBER) {
      const { num, gen, value } = object;

      addTrailers(end, start);
      end = start;

      if (num > 0) {
        found.objects.set(num, { type: "plain", pos: start, gen, limit });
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
