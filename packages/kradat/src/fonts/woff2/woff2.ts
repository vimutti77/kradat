/** Reads WOFF2 (https://www.w3.org/TR/WOFF2/), and writes the font that is in it as TTF, OTF or TTC. */

import { plainBytes } from "../../syntax/bytes";
import { PdfError } from "../../syntax/errors";
import { unpackBrotli } from "./brotli";
import { ByteReader, ByteWriter } from "./bytes";
import { damaged } from "./errors";
import {
  COLLECTION,
  type FontTable,
  type FontTables,
  writeCollection,
  writeFont,
} from "./font-file";
import { readOutlines } from "./outlines";

/** "wOF2" */
const SIGNATURE = 0x774f4632;

const HEADER_SIZE = 48;

/** Larger than any font. It stops files that are made to fill the memory */
const MAX_SIZE = 256 * 1024 * 1024;

/** The names of tables that are stored as a number (4.1) */
const KNOWN_TAGS = /* @__PURE__ */ (() =>
  (
    "cmap head hhea hmtx maxp name OS/2 post cvt_ fpgm glyf loca prep CFF_ VORG EBDT EBLC gasp hdmx kern LTSH PCLT " +
    "VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL SVG_ sbix acnt avar bdat bloc bsln cvar " +
    "fdsc feat fmtx fvar gvar hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill"
  )
    .split(" ")
    .map(tag => tag.replace("_", " ")))();

/** Not imported, because browsers do not have it */
const zlib = /* @__PURE__ */ (() => globalThis.process?.getBuiltinModule?.("node:zlib"))();

/** Several fonts of a collection can have the same one */
interface Table extends FontTable {
  size: number;
  /** Whether it was changed so that it can be packed better */
  isChanged: boolean;
}

interface PackedFont extends FontTables {
  tables: readonly Table[];
}

/**
 * Turn a font in the format WOFF2 into one that `loadFont()` reads: TTF or OTF, or TTC if there
 * are several fonts in it.
 *
 * @param file The bytes of the file
 *
 * @example
 * const font = k.loadFont(k.decompressWoff2(woff2File));
 */
export function decompressWoff2(file: Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> {
  const bytes = plainBytes(file);

  if (bytes.length < HEADER_SIZE || new ByteReader(bytes).u32() !== SIGNATURE) {
    throw new PdfError("invalid-file", "Not a font file in the format WOFF2");
  }

  const reader = new ByteReader(bytes);

  reader.u32();

  const version = reader.u32();

  // The size of the file, which is known
  reader.u32();

  const count = reader.u16();

  // Something reserved, and the size of the font, which can be wrong (3.2)
  reader.bytes(6);

  const packedSize = reader.u32();

  // More about the font, for people and for those who have made it
  reader.bytes(HEADER_SIZE - 24);

  const tables = Array.from({ length: count }, () => readEntry(reader));
  const fonts = version === COLLECTION ? readCollection(reader, tables) : [{ version, tables }];
  const data = new ByteReader(
    unpack(
      reader.bytes(packedSize),
      tables.reduce((sum, { size }) => sum + size, 0),
    ),
  );

  for (const table of tables) {
    table.data = data.bytes(table.size);
  }

  restore(fonts, tables);

  return version === COLLECTION ? writeCollection(fonts) : writeFont(fonts[0]);
}

function readEntry(reader: ByteReader): Table {
  const flags = reader.u8();
  const tag = KNOWN_TAGS[flags & 0x3f] ?? reader.text(4);
  const change = flags >> 6;
  const size = reader.long();
  // For outlines, the number for no change is another one
  const isChanged = tag === "glyf" || tag === "loca" ? change !== 3 : change !== 0;

  if (isChanged && change !== (tag === "hmtx" ? 1 : 0)) {
    throw new PdfError(
      "unsupported",
      "The WOFF2 font has a table that was packed in an unknown way",
    );
  }

  return { tag, isChanged, size: isChanged ? reader.long() : size, data: new Uint8Array(0) };
}

/** Which tables each font of a collection has (4.2) */
function readCollection(reader: ByteReader, tables: readonly Table[]): PackedFont[] {
  reader.u32();

  return Array.from({ length: reader.short() }, () => {
    const count = reader.short();
    const version = reader.u32();

    return {
      version,
      tables: Array.from({ length: count }, () => {
        const table = tables[reader.short()];

        if (!table) {
          throw damaged();
        }

        return table;
      }),
    };
  });
}

function unpack(data: Uint8Array, size: number): Uint8Array {
  checkSize(size);

  if (!zlib) {
    return unpackBrotli(data, size);
  }

  let unpacked: Uint8Array;

  try {
    unpacked = zlib.brotliDecompressSync(data, { maxOutputLength: Math.max(size, 1) });
  } catch (cause) {
    throw damaged(undefined, { cause });
  }

  if (unpacked.length !== size) {
    throw damaged("has less data than it says");
  }

  return unpacked;
}

function checkSize(size: number): void {
  if (size > MAX_SIZE) {
    throw new PdfError("too-large", `The WOFF2 font has more than ${MAX_SIZE / 1024 ** 2} MB`);
  }
}

/** Undo what was done to outlines and widths, in all fonts. */
function restore(fonts: readonly PackedFont[], tables: readonly Table[]): void {
  /** The outlines of each table that is done, and the table with the places that goes with it */
  const done = new Map<Table, Table>();
  let total = tables.reduce((sum, { size }) => sum + size, 0);
  const replace = (table: Table, data: Uint8Array): void => {
    total += data.length - table.data.length;
    checkSize(total);
    table.data = data;
    table.isChanged = false;
  };

  for (const { tables: own } of fonts) {
    const [glyf, loca, hmtx] = ["glyf", "loca", "hmtx"].map(name =>
      own.find(({ tag }) => tag === name),
    );

    if (glyf && loca && glyf.isChanged && loca.isChanged) {
      const { glyphs, places } = readOutlines(glyf.data);

      replace(glyf, glyphs);
      replace(loca, places);
      done.set(glyf, loca);
    } else if (
      glyf?.isChanged ||
      loca?.isChanged ||
      (glyf && done.has(glyf) && done.get(glyf) !== loca)
    ) {
      throw damaged();
    }

    if (hmtx?.isChanged) {
      replace(hmtx, readWidths(hmtx.data, own));
    }
  }
}

/** Put the table with the widths together. What is missing is the left end of the outlines (5.4) */
function readWidths(data: Uint8Array, tables: readonly Table[]): Uint8Array {
  const [head, hhea, maxp, glyf, loca] = ["head", "hhea", "maxp", "glyf", "loca"].map(
    name => tables.find(({ tag }) => tag === name)?.data ?? new Uint8Array(0),
  );
  const isLong = numberAt(head, 50) !== 0;
  const widthCount = numberAt(hhea, 34);
  const count = numberAt(maxp, 4);
  const reader = new ByteReader(data);
  const flags = reader.u8();
  const widths = Array.from({ length: widthCount }, () => reader.u16());
  const placeOf = (glyph: number): number =>
    isLong
      ? numberAt(loca, glyph * 4) * 0x10000 + numberAt(loca, glyph * 4 + 2)
      : numberAt(loca, glyph * 2) * 2;
  const leftOf = (glyph: number): number => {
    const place = placeOf(glyph);

    return placeOf(glyph + 1) > place ? numberAt(glyf, place + 2) : 0;
  };

  if (widthCount > count) {
    throw damaged();
  }

  const writer = new ByteWriter(new ArrayBuffer(widthCount * 4 + (count - widthCount) * 2));

  for (let glyph = 0; glyph < count; glyph++) {
    const hasWidth = glyph < widthCount;

    if (hasWidth) {
      writer.u16(widths[glyph]);
    }

    writer.u16((flags & (hasWidth ? 1 : 2)) === 0 ? reader.i16() : leftOf(glyph));
  }

  return writer.data;
}

/** Read 16 bits of a table. */
function numberAt(data: Uint8Array, at: number): number {
  if (at + 2 > data.length) {
    throw damaged("ends too early");
  }

  return (data[at] << 8) | data[at + 1];
}
