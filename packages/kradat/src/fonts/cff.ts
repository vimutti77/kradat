/**
 * Fonts in the Compact Font Format: the outlines of many OpenType fonts, and of Type 1 fonts
 * in PDF files (Adobe Technical Note 5176).
 */

import { Binary, u32 } from "./binary";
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
export interface CffOutlines {
  readonly name: string;
  readonly top: CffDict;
  readonly groups: readonly GlyphGroup[];
  /** The number of the group a glyph belongs to. */
  groupOf(glyph: number): number;
  /** The outline of a glyph, without calls of subroutines. */
  outline(glyph: number): FlatCharstring;
}

export class CffFont implements FontFile, CffOutlines {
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
  private lazyGroups?: Uint16Array;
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

    this.lazyGroups ??= readSelect(this.file, this.offset(DictOp.FontSelect), this.glyphCount);

    return Math.min(this.lazyGroups[glyph], this.groups.length - 1);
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

/** The group of each glyph */
export function readSelect(file: Binary, at: number, glyphCount: number): Uint16Array {
  const groups = new Uint16Array(glyphCount);
  const format = file.u8(at);

  if (format !== 3 && format !== 4) {
    groups.set(file.part(at + 1, glyphCount).bytes);

    return groups;
  }

  // Format 4 is the same with larger numbers. Only CFF2 has it
  const [glyphSize, groupSize] = format === 3 ? [2, 1] : [4, 2];
  const ranges = Math.min(file.uint(at + 1, glyphSize), file.length);

  for (let i = 0; i < ranges; i++) {
    const range = at + 1 + glyphSize + i * (glyphSize + groupSize);

    groups.fill(
      file.uint(range + glyphSize, groupSize),
      file.uint(range, glyphSize),
      file.uint(range + glyphSize + groupSize, glyphSize),
    );
  }

  return groups;
}

/** @param countSize How many bytes the number of items has */
export function readIndex(
  file: Binary,
  at: number,
  countSize = 2,
): { items: Uint8Array[]; end: number } {
  const count = at ? file.uint(at, countSize) : 0;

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
 * @param weightsOf How much each change counts that a part of the variations has. Only for CFF2
 */
export function readDict(
  bytes: Uint8Array = new Uint8Array(0),
  weightsOf?: (index: number) => readonly number[],
): CffDict {
  const file = new Binary(bytes);
  const dict: CffDict = new Map();
  let values: number[] = [];
  let weights = weightsOf?.(0) ?? [];
  let isVaried = false;
  let start = 0;
  let at = 0;

  while (at < bytes.length) {
    const byte = bytes[at++];

    if (weightsOf && byte === DictOp.Blend) {
      blend(values, weights);
      isVaried = true;
    } else if (byte <= 21 || (weightsOf && byte <= DictOp.VariationStore)) {
      const op = byte === 12 ? 0x0c00 + file.u8(at++) : byte;

      dict.set(op, {
        values,
        raw: isVaried ? writeEntry(op, values) : bytes.subarray(start, at),
      });

      if (weightsOf && op === DictOp.VariationIndex) {
        weights = weightsOf(values[0] ?? 0);
      }

      values = [];
      isVaried = false;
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

/**
 * Add the changes to numbers of CFF2. The stack has the numbers, the changes of each of them, and how
 * many numbers there are.
 */
export function blend(stack: number[], weights: readonly number[]): void {
  const count = stack.pop() ?? 0;
  const start = stack.length - count * (weights.length + 1);

  if (start < 0 || count < 0) {
    // The font is damaged
    return;
  }

  for (let i = 0; i < count; i++) {
    for (const [change, weight] of weights.entries()) {
      stack[start + i] += stack[start + count + i * weights.length + change] * weight;
    }
  }

  stack.length = start + count;
}

/** Entries where each number is the step from the one before: distances that hints keep */
const STEPS = new Set([6, 7, 8, 9, 0x0c0c, 0x0c0d]);
/** Entries that are not in the units of the font: BlueScale and ExpansionFactor */
const FACTORS = new Set([0x0c09, 0x0c12]);

/** Write an entry of a dictionary. Distances get whole numbers. */
export function writeEntry(op: number, values: readonly number[]): Uint8Array {
  let at = 0;
  const numbers = values.flatMap(value => {
    if (FACTORS.has(op)) {
      return writeReal(value);
    }

    const before = STEPS.has(op) ? at : 0;

    at = before + value;

    return [29, ...u32(Math.round(at) - Math.round(before))];
  });

  return Uint8Array.from([...numbers, ...(op >= 0x0c00 ? [12, op & 0xff] : [op])]);
}

function writeReal(value: number): number[] {
  const digits = Array.from(value.toFixed(6), char => "0123456789.   -".indexOf(char));

  digits.push(15, 15);

  return [
    30,
    ...Array.from({ length: digits.length >> 1 }, (_, i) => digits[i * 2] * 16 + digits[i * 2 + 1]),
  ];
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
