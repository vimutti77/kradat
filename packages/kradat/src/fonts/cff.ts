/**
 * Fonts in the Compact Font Format: the outlines of many OpenType fonts, and of Type 1 fonts
 * in PDF files (Adobe Technical Note 5176).
 */

import { Binary } from "./binary";
import { cffCharset, cffStrings } from "./cff-strings";
import { type FlatCharstring, flattenCharstring } from "./charstring";
import { type Encoding, namedEncoding } from "./encodings";
import type { FontFile } from "./font-file";
import { GlyphIndex } from "./glyph-index";
import type { FontMetrics } from "./metrics";

/** Operators of dictionaries. The ones of two bytes have 0x0c00 added. */
export const DictOp = {
  FontBBox: 5,
  Charset: 15,
  Encoding: 16,
  CharStrings: 17,
  Private: 18,
  Subrs: 19,
  DefaultWidth: 20,
  NominalWidth: 21,
  /** Only in CFF2, as the next two */
  VariationIndex: 22,
  Blend: 23,
  VariationStore: 24,
  IsFixedPitch: 0x0c01,
  ItalicAngle: 0x0c02,
  FontMatrix: 0x0c07,
  StemV: 0x0c0b,
  RegistryOrdering: 0x0c1e,
  CidCount: 0x0c22,
  FontArray: 0x0c24,
  FontSelect: 0x0c25,
  FontName: 0x0c26,
} as const;

export interface DictEntry {
  values: number[];
  /** The bytes of the entry, operator included */
  raw: Uint8Array;
}

export type CffDict = Map<number, DictEntry>;

/** What a group of glyphs shares. Only fonts with many characters have more than one group. */
export interface GlyphGroup {
  /** Empty in fonts with only one group */
  dict: CffDict;
  hints: CffDict;
  subrs: Uint8Array[];
  defaultWidth: number;
  nominalWidth: number;
}

/** What is needed to write some of the glyphs into another font */
export type CffOutlines = Pick<CffFont, "name" | "top" | "groups" | "groupOf" | "outline">;

export class CffFont implements FontFile {
  readonly name: string;
  readonly top: CffDict;
  /** Whether glyphs have numbers (CIDs) instead of names */
  readonly isCid: boolean;
  readonly groups: GlyphGroup[];

  private readonly file: Binary;
  private readonly strings: Uint8Array[];
  private readonly globalSubrs: Uint8Array[];
  private readonly charstrings: Uint8Array[];
  private lazyCharset?: number[];
  private lazyGroups?: Uint8Array;
  private lazyGlyphs?: GlyphIndex;
  private lazyCids?: Map<number, number>;
  private lazyEncoding?: Encoding;

  constructor(bytes: Uint8Array) {
    this.file = new Binary(bytes);

    const names = readIndex(this.file, this.file.u8(2));
    const tops = readIndex(this.file, names.end);
    const strings = readIndex(this.file, tops.end);

    this.name = latin1(names.items[0]);
    this.top = readDict(tops.items[0]);
    this.strings = strings.items;
    this.globalSubrs = readIndex(this.file, strings.end).items;
    this.isCid = this.top.has(DictOp.RegistryOrdering);

    const charstrings = this.offset(DictOp.CharStrings);

    this.charstrings = charstrings ? readIndex(this.file, charstrings).items : [];
    this.groups = this.readGroups();
  }

  get glyphCount(): number {
    return this.charstrings.length;
  }

  /** Thousandths of the font size for a unit of the outlines. */
  private get scale(): number {
    const matrix = this.top.get(DictOp.FontMatrix) ?? this.groups[0]?.dict.get(DictOp.FontMatrix);

    return (matrix?.values[0] || 0.001) * 1000;
  }

  private offset(op: number): number {
    return this.top.get(op)?.values[0] ?? 0;
  }

  private readGroups(): GlyphGroup[] {
    const fonts = this.offset(DictOp.FontArray);

    if (!this.isCid || !fonts) {
      return [{ ...this.readHints(this.top), dict: new Map() }];
    }

    return readIndex(this.file, fonts).items.map(item => {
      const dict = readDict(item);

      return { ...this.readHints(dict), dict };
    });
  }

  private readHints(dict: CffDict): Omit<GlyphGroup, "dict"> {
    const [size = 0, offset = 0] = dict.get(DictOp.Private)?.values ?? [];
    const hints = readDict(this.file.part(offset, size).bytes);
    const subrs = hints.get(DictOp.Subrs)?.values[0];

    return {
      hints,
      subrs: subrs ? readIndex(this.file, offset + subrs).items : [],
      defaultWidth: hints.get(DictOp.DefaultWidth)?.values[0] ?? 0,
      nominalWidth: hints.get(DictOp.NominalWidth)?.values[0] ?? 0,
    };
  }

  /** The number of the group a glyph belongs to. */
  groupOf(glyph: number): number {
    if (this.groups.length < 2) {
      return 0;
    }

    this.lazyGroups ??= this.readSelect(this.offset(DictOp.FontSelect));

    return Math.min(this.lazyGroups[glyph], this.groups.length - 1);
  }

  private readSelect(at: number): Uint8Array {
    const { file, glyphCount } = this;

    if (file.u8(at) !== 3) {
      const groups = new Uint8Array(glyphCount);

      groups.set(file.part(at + 1, glyphCount).bytes);

      return groups;
    }

    const groups = new Uint8Array(glyphCount);
    const ranges = file.u16(at + 1);

    for (let i = 0; i < ranges; i++) {
      const range = at + 3 + i * 3;

      groups.fill(file.u8(range + 2), file.u16(range), file.u16(range + 3));
    }

    return groups;
  }

  /** The string numbers of the glyph names, or the CIDs of the glyphs. */
  private get charset(): number[] {
    return (this.lazyCharset ??= this.readCharset(this.offset(DictOp.Charset)));
  }

  private readCharset(at: number): number[] {
    const { file, glyphCount } = this;

    if (at <= 2) {
      return this.isCid ? Array.from({ length: glyphCount }, (_, i) => i) : cffCharset(at);
    }

    const ids = [0];
    const format = file.u8(at);

    for (let pos = at + 1; ids.length < glyphCount && pos < file.length;) {
      const first = file.u16(pos);
      const more = format === 0 ? 0 : format === 1 ? file.u8(pos + 2) : file.u16(pos + 2);

      pos += 2 + format;

      for (let i = 0; i <= more && ids.length < glyphCount; i++) {
        ids.push(first + i);
      }
    }

    return ids;
  }

  private string(id: number): string | undefined {
    const standard = cffStrings();
    const own = this.strings[id - standard.length];

    return standard[id] ?? (own && latin1(own));
  }

  /** Glyph names. Glyphs that have numbers instead are not in it. */
  get glyphs(): GlyphIndex {
    return (this.lazyGlyphs ??= new GlyphIndex(
      this.isCid ? [] : this.charset.slice(0, this.glyphCount).map(id => this.string(id)),
    ));
  }

  glyphNamed(name: string): number {
    return this.glyphs.named(name);
  }

  glyphOf(codePoint: number): number {
    return this.glyphs.of(codePoint);
  }

  textOf(glyph: number): string | undefined {
    return this.glyphs.textOf(glyph);
  }

  /** The glyph for a CID, or 0. Without CIDs in the font they are the same. */
  glyphOfCid(cid: number): number {
    if (!this.isCid) {
      return cid < this.glyphCount ? cid : 0;
    }

    this.lazyCids ??= new Map(this.charset.map((id, glyph) => [id, glyph]));

    return this.lazyCids.get(cid) ?? 0;
  }

  /** The outline of a glyph, without calls of subroutines. */
  outline(glyph: number): FlatCharstring {
    return flattenCharstring(this.charstrings[glyph], {
      global: this.globalSubrs,
      local: this.groups[this.groupOf(glyph)]?.subrs ?? [],
    });
  }

  width(glyph: number): number {
    const group = this.groups[this.groupOf(glyph)];

    if (!this.charstrings[glyph] || !group) {
      return 0;
    }

    const { width } = this.outline(glyph);

    return (width === undefined ? group.defaultWidth : group.nominalWidth + width) * this.scale;
  }

  get metrics(): FontMetrics {
    const { scale } = this;
    const box = this.top.get(DictOp.FontBBox)?.values ?? [];
    const [left = 0, bottom = 0, right = 0, top = 0] = box.map(value => value * scale);

    return {
      ascent: top,
      descent: bottom,
      lineGap: 0,
      capHeight: top * 0.75,
      xHeight: top * 0.5,
      bbox: [left, bottom, right, top],
      italicAngle: this.top.get(DictOp.ItalicAngle)?.values[0] ?? 0,
      stemV: this.groups[0]?.hints.get(DictOp.StemV)?.values[0] ?? 80,
      fixedPitch: Boolean(this.top.get(DictOp.IsFixedPitch)?.values[0]),
    };
  }

  /** What the 256 codes mean. Fonts with CIDs have no such encoding. */
  get encoding(): Encoding | undefined {
    if (this.isCid) {
      return undefined;
    }

    return (this.lazyEncoding ??= this.readEncoding(this.offset(DictOp.Encoding)));
  }

  private readEncoding(at: number): Encoding {
    // 1 is the encoding of expert fonts, with old style figures. PDF files say what they use of it
    if (at <= 1) {
      return namedEncoding("StandardEncoding");
    }

    const { file } = this;
    const { names } = this.glyphs;
    const encoding: Array<string | undefined> = Array.from({ length: 256 });
    const format = file.u8(at) & 0x7f;
    const count = file.u8(at + 1);
    let pos = at + 2;
    let glyph = 1;

    for (let i = 0; i < count; i++) {
      const first = file.u8(pos);
      const more = format === 0 ? 0 : file.u8(pos + 1);

      pos += format === 0 ? 1 : 2;

      for (let code = first; code <= first + more; code++) {
        encoding[code & 0xff] = names[glyph++];
      }
    }

    if (file.u8(at) & 0x80) {
      const extra = file.u8(pos);

      for (let i = 0; i < extra; i++) {
        encoding[file.u8(pos + 1 + i * 3)] = this.string(file.u16(pos + 2 + i * 3));
      }
    }

    return encoding;
  }
}

const latin1 = (bytes: Uint8Array | undefined): string => String.fromCharCode(...(bytes ?? []));

/** @param countSize How many bytes the number of items has. CFF2 has 4 */
export function readIndex(
  file: Binary,
  at: number,
  countSize = 2,
): { items: Uint8Array[]; end: number } {
  const count = file.uint(at, countSize);

  // A damaged font can say that there are billions
  if (count === 0 || count > file.length) {
    return { items: [], end: at + countSize };
  }

  const size = file.u8(at + countSize);
  // Offsets count from 1
  const data = at + countSize + (count + 1) * size;
  const offset = (i: number) => data + file.uint(at + countSize + 1 + i * size, size);
  const items: Uint8Array[] = [];

  for (let i = 0; i < count; i++) {
    items.push(file.bytes.subarray(offset(i), offset(i + 1)));
  }

  return { items, end: offset(count) };
}

/**
 * @param vary Gets the operators and the numbers before them, for the dictionaries of CFF2. It can
 * change the numbers
 */
export function readDict(
  bytes: Uint8Array = new Uint8Array(0),
  vary?: (op: number, values: number[]) => void,
): CffDict {
  const file = new Binary(bytes);
  const dict: CffDict = new Map();
  let values: number[] = [];
  let start = 0;
  let at = 0;

  while (at < bytes.length) {
    const byte = bytes[at++];

    if (byte <= (vary ? DictOp.VariationStore : DictOp.NominalWidth)) {
      const op = byte === 12 ? 0x0c00 + file.u8(at++) : byte;

      vary?.(op, values);

      if (op === DictOp.Blend) {
        // The numbers are for the operator after it
        continue;
      }

      dict.set(op, { values, raw: bytes.subarray(start, at) });
      values = [];
      start = at;
    } else if (byte === 28) {
      values.push(file.i16(at));
      at += 2;
    } else if (byte === 29) {
      values.push(file.i32(at));
      at += 4;
    } else if (byte === 30) {
      const real = readReal(bytes, at);

      values.push(real.value);
      at = real.end;
    } else if (byte >= 32 && byte <= 246) {
      values.push(byte - 139);
    } else if (byte >= 247 && byte <= 250) {
      values.push((byte - 247) * 256 + file.u8(at++) + 108);
    } else if (byte >= 251 && byte <= 254) {
      values.push(-(byte - 251) * 256 - file.u8(at++) - 108);
    }
  }

  return dict;
}

/** Decimal numbers have a digit or a sign in every four bits */
function readReal(bytes: Uint8Array, start: number): { value: number; end: number } {
  const digits = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "E", "E-", "", "-"];
  let text = "";
  let at = start;

  while (at < bytes.length) {
    const byte = bytes[at++];
    const [high, low] = [byte >> 4, byte & 15];

    if (high === 15) {
      break;
    }

    text += digits[high];

    if (low === 15) {
      break;
    }

    text += digits[low];
  }

  return { value: Number.parseFloat(text) || 0, end: at };
}
