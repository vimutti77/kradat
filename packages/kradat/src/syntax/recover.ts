/** Finds the objects of a file without its cross-reference tables, by looking at all of it. */

import { ascii, find } from "./bytes";
import { headerStart, ObjectReader } from "./objects";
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

/** How much is read of all trailers, in sizes of the file. Like objects, they can have texts without an end */
const MAX_READ = 20;

export function findObjects(bytes: Uint8Array, ref: (num: number) => PdfRef): FoundObjects {
  const found: FoundObjects = {
    objects: new Map(),
    objectStreams: [],
    trailers: [],
    catalogs: [],
  };

  // The end of the last object, behind which a trailer can be
  let end = 0;
  let left = MAX_READ * bytes.length;
  const objects = new ObjectReader(bytes, ref);

  const addTrailers = (from: number, to: number): void => {
    for (let at = find(bytes, TRAILER, from, to); at >= 0 && left > 0;) {
      const reader = new Reader(bytes, at + TRAILER.length, { ref });
      const trailer = toDict(reader.value());

      left -= reader.pos - at;

      if (trailer) {
        found.trailers.unshift(trailer);
      }

      at = find(bytes, TRAILER, at + 1, to);
    }
  };

  for (let at = find(bytes, OBJ); at >= 0;) {
    const start = headerStart(bytes, at);
    const object = start === undefined ? undefined : objects.read(start);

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
