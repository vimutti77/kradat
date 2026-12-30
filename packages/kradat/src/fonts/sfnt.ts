/**
 * The container of TrueType and OpenType fonts: tables with names of four letters.
 * https://learn.microsoft.com/typography/opentype/spec/otff
 */

import { ByteBuffer } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { inflate } from "../syntax/zlib";
import { Binary, u16, u32 } from "./binary";

export type Tables = Map<string, Binary>;

/** No font has a table this large. It stops compressed tables made to fill the memory. */
const MAX_TABLE = 256 * 1024 * 1024;

/** "OTTO", for fonts with outlines like those of PostScript */
const OPEN_TYPE = 0x4f54544f;
const VERSIONS = new Set([0x00010000, OPEN_TYPE, 0x74727565 /* true */]);

/** Whether the bytes start like a font that `readTables()` can read */
export function isSfnt(bytes: Uint8Array): boolean {
  // A font, a collection, WOFF or WOFF2
  return isPlainSfnt(bytes) || /^(?:ttcf|wOFF|wOF2)$/.test(new Binary(bytes).text(0, 4));
}

/** Whether these are the bytes of a single font that is not compressed */
export const isPlainSfnt = (bytes: Uint8Array): boolean => VERSIONS.has(new Binary(bytes).u32(0));

/**
 * @param face Which font of a collection (.ttc) to read
 */
export function readTables(bytes: Uint8Array, face = 0): Tables {
  const file = new Binary(bytes);
  const kind = file.text(0, 4);

  if (!Number.isInteger(face)) {
    throw new PdfError(
      "invalid-use",
      `The face of a font collection has to be a whole number, such as 0 or 1, and cannot be ${face}`,
    );
  }

  if (kind === "wOF2") {
    throw new PdfError(
      "unsupported",
      "WOFF2 fonts have to be decompressed first, as in loadFont(decompressWoff2(file)). " +
        "TTF, OTF and WOFF files do not need this",
    );
  }

  if (kind === "wOFF") {
    return readWoff(file);
  }

  if (kind === "ttcf") {
    const count = file.u32(8);

    if (face < 0 || face >= count) {
      throw new PdfError(
        "invalid-use",
        `The font collection has ${count} fonts, so there is no face ${face}. The first one is 0`,
      );
    }

    return readDirectory(file, file.u32(12 + face * 4));
  }

  return readDirectory(file, 0);
}

function readDirectory(file: Binary, start: number): Tables {
  const tables: Tables = new Map();
  const count = file.u16(start + 4);

  for (let i = 0; i < count; i++) {
    const entry = start + 12 + i * 16;
    const offset = file.u32(entry + 8);

    if (entry + 16 <= file.length && offset < file.length) {
      tables.set(file.text(entry, 4), file.part(offset, file.u32(entry + 12)));
    }
  }

  return tables;
}

/** https://www.w3.org/TR/WOFF/ */
function readWoff(file: Binary): Tables {
  const tables: Tables = new Map();
  const count = file.u16(12);

  for (let i = 0; i < count; i++) {
    const entry = 44 + i * 20;
    const size = file.u32(entry + 8);
    const fullSize = file.u32(entry + 12);
    const data = file.part(file.u32(entry + 4), size);

    tables.set(
      file.text(entry, 4),
      size < fullSize ? new Binary(inflate(data.bytes, Math.min(fullSize, MAX_TABLE))) : data,
    );
  }

  return tables;
}

/** Write a TrueType or OpenType font with these tables. */
export function writeTables(
  tables: Iterable<[tag: string, data: Uint8Array]>,
): Uint8Array<ArrayBuffer> {
  const sorted = [...tables]
    .map(([tag, data]): [string, Uint8Array] => [tag, tag === "head" ? data.slice() : data])
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const count = sorted.length;
  const power = 2 ** Math.floor(Math.log2(count));
  const out = new ByteBuffer();
  let offset = 12 + count * 16;
  let sum = 0;
  let headAt = 0;

  out.append(
    Uint8Array.of(
      ...u32(sorted.some(([tag]) => tag === "CFF ") ? OPEN_TYPE : 0x00010000),
      ...u16(count),
      ...u16(power * 16),
      ...u16(Math.log2(power)),
      ...u16((count - power) * 16),
    ),
  );

  for (const [tag, data] of sorted) {
    if (tag === "head") {
      headAt = offset;
      // The checksum of the whole file goes here, and counts as 0 until then
      data.set([0, 0, 0, 0], 8);
    }

    const check = checksum(data);

    out.text(tag);
    out.append(Uint8Array.of(...u32(check), ...u32(offset), ...u32(data.length)));
    offset += (data.length + 3) & ~3;
    sum = (sum + check) >>> 0;
  }

  sum = (sum + checksum(out.finish())) >>> 0;

  for (const [, data] of sorted) {
    out.append(data);
    out.append(new Uint8Array(-data.length & 3));
  }

  const file = out.finish();

  if (headAt) {
    file.set(u32(0xb1b0afba - sum), headAt + 8);
  }

  return file;
}

function checksum(data: Uint8Array): number {
  let sum = 0;

  for (let i = 0; i < data.length; i += 4) {
    // Bytes behind the end are undefined, which counts as 0 here
    sum = (sum + ((data[i] << 24) | (data[i + 1] << 16) | (data[i + 2] << 8) | data[i + 3])) >>> 0;
  }

  return sum;
}
