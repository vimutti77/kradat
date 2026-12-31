/** Writes files (ISO 32000-1, 7.5): all objects anew, or an update behind the original. */

import { ascii, ByteBuffer, plainBytes, randomBytes } from "./bytes";
import { PdfError } from "./errors";
import { withoutCrypt } from "./filters";
import type { Security } from "./security";
import { serialize } from "./serialize";
import { type ObjectStore, sameValue, type SourceFile } from "./store";
import {
  deref,
  isName,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
} from "./values";
import type { XrefEntry } from "./xref";
import { deflate } from "./zlib";

export interface WriteOptions {
  /** Such as `1.7`. Raised if something in the file needs a later one */
  version?: string;
  /** Pack objects together, which makes files much smaller. Defaults to true */
  objectStreams?: boolean;
  security?: Security;
}

export interface WrittenFile {
  bytes: Uint8Array<ArrayBuffer>;
  /** For `ObjectStore.rebase()`, to go on from this file */
  source: SourceFile;
}

/** Objects in one object stream. More compress better, but take longer to look one up */
const PACK_SIZE = 200;

/** Compressing less than this is not worth the entry for the filter */
const MIN_COMPRESS_SIZE = 64;

const isIndirectOnly = (value: PdfValue): boolean =>
  value instanceof PdfStream ||
  // Checking a signature needs its bytes in the file itself
  (value instanceof PdfDict && value.has("ByteRange"));

/** Write all objects that can be reached from the trailer. */
export function writeFile(store: ObjectStore, options: WriteOptions = {}): WrittenFile {
  const { objectStreams = true, security } = options;

  tidyTrailer(store);

  const objects = collect(store);
  // All others get a new key
  const generations = new Map(
    objects.flatMap(([num, value]) =>
      value instanceof PdfStream && value.lock ? [[num, value.lock.generation]] : [],
    ),
  );
  const writer = new FileWriter(
    new ByteBuffer(1 << 16),
    store,
    security,
    num => generations.get(num) ?? 0,
  );
  const needed = security?.dict.number("R") === 6 ? 2 : objectStreams ? 1.5 : 1;
  const version = Math.max(Number(options.version ?? "1.7"), needed).toFixed(1);

  // The bytes above 127 tell other programs that this is not a text file
  writer.out.text(`%PDF-${version}\n%\xe2\xe3\xcf\xd3\n`);

  const packable: Array<[number, PdfValue]> = [];
  // Numbers for what only the file has, not the document
  let { size } = store;

  for (const [num, value] of objects) {
    if (objectStreams && !isIndirectOnly(value)) {
      packable.push([num, value]);
    } else {
      writer.object(num, value);
    }
  }

  for (let i = 0; i < packable.length; i += PACK_SIZE) {
    writer.pack(size++, packable.slice(i, i + PACK_SIZE));
  }

  const trailer = store.trailer.clone();

  trailer.set("ID", makeId(store, security));

  if (security) {
    writer.object(size, security.dict, false);
    trailer.set("Encrypt", store.ref(size));
    size++;
  }

  return writer.finish(trailer, size, objectStreams);
}

/** Write what has changed behind the original file. */
export function writeUpdate(store: ObjectStore): WrittenFile {
  const { source, security } = store;

  if (source?.xrefStart === undefined) {
    throw new PdfError(
      "invalid-use",
      source
        ? "The file is damaged, so Kradat cannot add an update to it. Save the whole document instead"
        : "A new document has no file to add an update to",
    );
  }

  const isTrailerSame = IN_TRAILER.every(key =>
    sameValue(source.trailer.raw(key) ?? null, store.trailer.raw(key) ?? null),
  );

  if (!isTrailerSame) {
    tidyTrailer(store);
  }

  const changes = usedChanges(store);

  if (changes.size === 0 && isTrailerSame) {
    return { bytes: joined(source.prefix, source.bytes), source };
  }

  const trailer = store.trailer.clone().set("Encrypt", source.trailer.raw("Encrypt"));

  const out = new ByteBuffer(source.bytes.length + (1 << 14));

  out.append(source.bytes);

  // The original has to stay as it is, also if it does not end with a line end
  if (![0x0a, 0x0d].includes(source.bytes[source.bytes.length - 1])) {
    out.push(0x0a);
  }

  const writer = new FileWriter(out, store, security, num => store.generation(num));

  for (const [num, value] of [...changes].toSorted(([a], [b]) => a - b)) {
    if (value === null) {
      writer.entries.set(num, { type: "free" });
    } else {
      writer.object(num, value);
    }
  }

  trailer.set("ID", makeId(store, security));

  // Readers for tables alone do not know streams, so stay with what the file has
  const written = writer.finish(trailer, store.size, source.xrefIsStream, source.xrefStart);
  const entries = new Map([...source.entries, ...writer.entries]);

  return {
    bytes: joined(source.prefix, written.bytes),
    source: { ...written.source, prefix: source.prefix, entries },
  };
}

const IN_TRAILER = ["Root", "Info"];

/** Make objects of what the trailer has to refer to, but some files have in it (7.5.5). */
function tidyTrailer(store: ObjectStore): void {
  for (const key of IN_TRAILER) {
    const value = store.trailer.raw(key);

    if (value instanceof PdfDict) {
      store.trailer.set(key, store.add(value));
    }
  }
}

/** What has changed, without new objects that nothing leads to, such as an image never drawn. */
export function usedChanges(store: ObjectStore): Map<number, PdfValue> {
  const changes = store.changes();
  const used = new Map<number, PdfValue>();
  const queue: PdfValue[] = [store.trailer];
  const use = (num: number): void => {
    const value = changes.get(num);

    if (value !== undefined && !used.has(num)) {
      used.set(num, value);
      queue.push(value);
    }
  };

  for (const num of changes.keys()) {
    // The file can also refer to objects that it does not have
    if (!store.isNew(num) || (store.source?.entries.get(num)?.type ?? "free") !== "free") {
      use(num);
    }
  }

  for (let value = queue.pop(); value !== undefined; value = queue.pop()) {
    eachReference(value, store, use);
  }

  return used;
}

const joined = (prefix: Uint8Array, bytes: Uint8Array): Uint8Array<ArrayBuffer> => {
  if (prefix.length === 0) {
    return plainBytes(bytes);
  }

  const all = new Uint8Array(prefix.length + bytes.length);

  all.set(prefix);
  all.set(bytes, prefix.length);

  return all;
};

/** The first part names the document and stays, the second one names this version of it. */
function makeId(store: ObjectStore, security: Security | undefined): PdfValue[] {
  const first = deref(store.trailer.array("ID")?.[0]);
  const second = new PdfString(randomBytes(16), true);

  if (first instanceof PdfString) {
    return [first, second];
  }

  // The key was made without an ID, so there still cannot be one
  return [security ? new PdfString(new Uint8Array(0)) : second, second];
}

/** All objects that can be reached from the trailer, by number. */
function collect(store: ObjectStore): Array<[number, PdfValue]> {
  const found = new Map<number, PdfValue>();
  const queue: PdfValue[] = [store.trailer];

  store.tidy(store.trailer);

  for (let value = queue.pop(); value !== undefined; value = queue.pop()) {
    eachReference(value, store, num => {
      if (!found.has(num)) {
        const target = store.get(num);

        store.tidy(target);
        found.set(num, target);
        queue.push(target);
      }
    });
  }

  return [...found].filter(([, value]) => value !== null).toSorted(([a], [b]) => a - b);
}

/** Go through the numbers of the objects that a value refers to. */
function eachReference(value: PdfValue, store: ObjectStore, visit: (num: number) => void): void {
  if (value instanceof PdfRef) {
    if (value.document === store) {
      visit(value.num);
    }
  } else if (Array.isArray(value)) {
    value.forEach(item => eachReference(item, store, visit));
  } else if (value instanceof PdfDict) {
    value.stored.forEach(item => eachReference(item, store, visit));
  } else if (value instanceof PdfStream) {
    eachReference(value.dict, store, visit);
  }
}

class FileWriter {
  readonly entries = new Map<number, XrefEntry>();

  constructor(
    readonly out: ByteBuffer,
    private readonly store: ObjectStore,
    private readonly security: Security | undefined,
    private readonly generation: (num: number) => number,
  ) {}

  object(num: number, object: PdfValue, encrypt = true): void {
    const { out, security, store } = this;
    const isOther = object instanceof PdfStream && security !== store.security;
    const value = isOther ? withoutCrypt(object) : object;
    const gen = this.generation(num);

    this.entries.set(num, { type: "plain", pos: out.length, gen });
    out.text(`${num} ${gen} obj\n`);

    if (value instanceof PdfStream) {
      compress(value);
    }

    const written = security && encrypt ? security.encrypt(value, num, gen) : value;

    if (written instanceof PdfStream) {
      const { rawData } = written;
      const dict = written.dict.clone().set("Length", rawData.length);

      serialize(out, dict, this.refText);
      out.text("\nstream\n");
      out.append(rawData);
      out.text("\nendstream");
    } else {
      serialize(out, written, this.refText);
    }

    out.text("\nendobj\n");
  }

  /** Write several objects in an object stream (7.5.7). */
  pack(num: number, objects: Array<[num: number, value: PdfValue]>): void {
    const body = new ByteBuffer();
    const index: string[] = [];

    for (const [i, [packed, value]] of objects.entries()) {
      if (i > 0) {
        body.push(0x0a);
      }

      index.push(`${packed} ${body.length}`);
      serialize(body, value, this.refText);
      this.entries.set(packed, { type: "packed", stream: num, index: i });
    }

    const header = ascii(`${index.join(" ")}\n`);
    const data = joined(header, body.finish());

    this.object(
      num,
      new PdfStream(
        new PdfDict({ Type: PdfName.of("ObjStm"), N: objects.length, First: header.length }),
        data,
      ),
    );
  }

  finish(trailer: PdfDict, size: number, asStream: boolean, previous?: number): WrittenFile {
    const { out, entries } = this;
    const start = out.length;

    trailer.set("Prev", previous);

    if (asStream) {
      trailer.set("Size", size + 1);
      entries.set(size, { type: "plain", pos: start, gen: 0 });
      this.xrefStream(size, trailer, previous === undefined);
    } else {
      trailer.set("Size", size);
      this.xrefTable(previous === undefined);
      out.text("trailer\n");
      serialize(out, trailer, this.refText);
      out.push(0x0a);
    }

    out.text(`startxref\n${start}\n%%EOF\n`);

    const bytes = out.finish();

    return {
      bytes,
      source: {
        bytes,
        prefix: new Uint8Array(0),
        entries,
        trailer,
        xrefStart: start,
        xrefIsStream: asStream,
      },
    };
  }

  /** Ranges of numbers without a gap. A complete table starts with object 0. */
  private ranges(complete: boolean): Array<[first: number, entries: XrefEntry[]]> {
    const ranges: Array<[number, XrefEntry[]]> = [];

    if (complete) {
      this.entries.set(0, { type: "free" });
    }

    for (const num of [...this.entries.keys()].toSorted((a, b) => a - b)) {
      const entry = this.entries.get(num) ?? { type: "free" };
      const range = ranges.at(-1);
      const gap = range ? num - range[0] - range[1].length : Infinity;

      if (range && (gap === 0 || (complete && gap < 1000))) {
        // Unused numbers are free
        range[1].push(...new Array<XrefEntry>(gap).fill({ type: "free" }), entry);
      } else {
        ranges.push([num, [entry]]);
      }
    }

    return ranges;
  }

  private xrefTable(complete: boolean): void {
    const { out } = this;

    out.text("xref\n");

    for (const [first, entries] of this.ranges(complete)) {
      out.text(`${first} ${entries.length}\n`);

      for (const [i, entry] of entries.entries()) {
        const [pos, gen, kind] =
          entry.type === "plain"
            ? [entry.pos, entry.gen, "n"]
            : [0, first + i === 0 ? 65535 : 1, "f"];

        out.text(`${String(pos).padStart(10, "0")} ${String(gen).padStart(5, "0")} ${kind} \n`);
      }
    }
  }

  private xrefStream(num: number, trailer: PdfDict, complete: boolean): void {
    const ranges = this.ranges(complete);
    const positionBytes = Math.max(2, Math.ceil(Math.log2(Math.max(this.out.length, num) + 1) / 8));
    const rowBytes = 1 + positionBytes + 2;
    const rows = ranges.flatMap(([first, entries]) =>
      entries.map((entry, i): [number, number, number] =>
        entry.type === "plain"
          ? [1, entry.pos, entry.gen]
          : entry.type === "packed"
            ? [2, entry.stream, entry.index]
            : [0, 0, first + i === 0 ? 65535 : 1],
      ),
    );
    const data = new Uint8Array(rows.length * rowBytes);

    for (const [i, [type, second, third]] of rows.entries()) {
      const row = data.subarray(i * rowBytes, (i + 1) * rowBytes);

      row[0] = type;

      for (let byte = 0, rest = second; byte < positionBytes; byte++) {
        row[positionBytes - byte] = rest % 256;
        rest = Math.floor(rest / 256);
      }

      row[rowBytes - 2] = third >> 8;
      row[rowBytes - 1] = third;
    }

    const dict = trailer
      .clone()
      .set("Type", PdfName.of("XRef"))
      .set("W", [1, positionBytes, 2])
      .set(
        "Index",
        ranges.flatMap(([first, entries]) => [first, entries.length]),
      )
      .set("Filter", PdfName.of("FlateDecode"))
      .set("DecodeParms", new PdfDict({ Predictor: 12, Columns: rowBytes }));

    this.object(num, new PdfStream(dict, deflate(predictUp(data, rowBytes))), false);
  }

  private readonly refText = (ref: PdfRef): string => {
    if (ref.document !== this.store) {
      throw new PdfError(
        "foreign-object",
        `${ref.toString()} belongs to another document. Copy it to this document first`,
      );
    }

    // Without the original file behind it, nothing can say what the number means
    return ref.num < this.store.size && this.store.get(ref.num) === null
      ? "null"
      : `${ref.num} ${this.generation(ref.num)} R`;
  };
}

/** Each row as the difference to the one above, which compresses tables very well (7.4.4.4). */
function predictUp(data: Uint8Array, rowBytes: number): Uint8Array {
  const rows = data.length / rowBytes;
  const out = new Uint8Array(rows * (rowBytes + 1));

  for (let row = 0; row < rows; row++) {
    const to = row * (rowBytes + 1);
    const from = row * rowBytes;

    out[to] = 2;

    for (let i = 0; i < rowBytes; i++) {
      out[to + 1 + i] = data[from + i] - (row > 0 ? data[from + i - rowBytes] : 0);
    }
  }

  return out;
}

/** Compress a stream that has no filter yet. It stays so, to equal what is in the file. */
function compress(stream: PdfStream): void {
  const { dict, rawData: data } = stream;

  if (
    stream.lock ||
    dict.has("Filter") ||
    data.length < MIN_COMPRESS_SIZE ||
    // Programs that know nothing about PDF search files for these
    isName(dict.raw("Type"), "Metadata")
  ) {
    return;
  }

  const compressed = deflate(data);

  if (compressed.length < data.length) {
    stream.setData(compressed, "FlateDecode");
  }
}
