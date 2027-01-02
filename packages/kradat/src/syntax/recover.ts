/** Finds the objects of a file without its cross-reference tables, by looking at all of it. */

import { ascii, find } from "./bytes";
import {
  type FileObject,
  headerStart,
  isAtEnd,
  nextHeader,
  readHeader,
  readObject,
} from "./objects";
import { Reader } from "./reader";
import { isName, PdfDict, type PdfRef, PdfStream, toDict } from "./values";
import { MAX_OBJECT_NUMBER } from "./xref";

export interface FoundObject {
  type: "plain";
  pos: number;
  gen: number;
  /** Where it ends at the latest, see `InnerReader` */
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

/**
 * Reads objects that start inside of another one, because something in that has no end.
 *
 * They end where the next object starts. Otherwise, each text without an end would go on to the end of the file, and
 * somebody can put thousands of them into a small file to keep others busy. But a text can say "12 0 obj" as well. So an object that is cut off
 * there goes on up to the next one behind an `endobj`, if it has its own end before that, or if another object follows it
 * at once. No part of the file is read twice for this.
 */
class InnerReader {
  /** Up to where this was tried */
  private tried = 0;
  /** Where the next object behind an `endobj` starts */
  private next = 0;

  constructor(
    private readonly bytes: Uint8Array,
    private readonly ref: (num: number) => PdfRef,
  ) {}

  /**
   * @param start Where the object starts
   * @param from Where its value starts
   */
  read(start: number, from: number): { object?: FileObject; limit: number } {
    const { bytes, ref } = this;
    const limit = nextHeader(bytes, from);
    const object = readObject(bytes, start, ref, limit);

    if (!object || object.isWhole || start < this.tried) {
      return { object, limit };
    }

    if (this.next < from) {
      this.next = nextHeader(bytes, from, true);
    }

    const { next } = this;
    const longer = next > limit ? readObject(bytes, start, ref, next) : undefined;

    if (!longer) {
      return { object, limit };
    }

    const { value, end, isWhole } = longer;

    this.tried = end;

    return isWhole && (value instanceof PdfStream || this.isEnd(end))
      ? { object: longer, limit: next }
      : { object, limit };
  }

  private isEnd(pos: number): boolean {
    const reader = new Reader(this.bytes, pos);

    // Some files have no `endobj` at all
    return (
      isAtEnd(reader) ||
      readHeader(this.bytes, reader.pos) !== undefined ||
      reader.take("xref") ||
      reader.take("trailer")
    );
  }
}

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
  const inner = new InnerReader(bytes, ref);

  const addTrailers = (from: number, to: number): void => {
    for (let at = find(bytes, TRAILER, from, to); at >= 0;) {
      const next = find(bytes, TRAILER, at + 1, to);
      const isInside = at < trailerEnd;
      const limit = isInside ? (next >= 0 ? next : to) : bytes.length;
      const reader = new Reader(bytes.subarray(0, limit), at + TRAILER.length, { ref });
      const trailer = toDict(reader.value());

      if (trailer) {
        found.trailers.push(trailer);
      }

      trailerEnd = isInside ? trailerEnd : reader.pos;
      at = next;
    }
  };

  for (let at = find(bytes, OBJ); at >= 0;) {
    const start = headerStart(bytes, at);
    const isInside = start !== undefined && start < objectEnd;
    const { object, limit } =
      start === undefined
        ? {}
        : isInside
          ? inner.read(start, at + OBJ.length)
          : { object: readObject(bytes, start, ref), limit: bytes.length };

    let next = at + OBJ.length;

    if (object && !isInside) {
      objectEnd = object.end;
    }

    if (start !== undefined && object && limit && object.num <= MAX_OBJECT_NUMBER) {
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
          found.trailers.push(value.dict);
        }
      } else if (value instanceof PdfDict && isName(value.raw("Type"), "Catalog")) {
        found.catalogs.push(ref(num));
      }
    }

    at = find(bytes, OBJ, next);
  }

  addTrailers(end, bytes.length);
  // All at once: Node.js moves the whole list for each one that is put in front of it
  found.trailers.reverse();
  found.catalogs.reverse();

  return found;
}
