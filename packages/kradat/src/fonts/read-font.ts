/**
 * The fonts that a PDF file has, for reading the text they show (ISO 32000-1, 9.5 to 9.10).
 */

import { decodeStream } from "../syntax/filters";
import { deref, type PdfDict, type PdfStream, type PdfValue, toDict } from "../syntax/values";
import { CffFont } from "./cff";
import { predefinedCMap, textsOfCollection } from "./cjk";
import type { CMap } from "./cmap";
import { type Encoding, namedEncoding, readEncoding } from "./encodings";
import type { FontFile } from "./font-file";
import { textOfName } from "./glyph-names";
import { textOfIbmName } from "./ibm-names";
import type { FileMetrics } from "./metrics";
import { textsOfNumbers } from "./numbered-names";
import { readCMap } from "./read-cmap";
import { isSfnt } from "./sfnt";
import { type StandardFont, standardFont, standardFontName } from "./standard-14";
import { textsOfSystemFont } from "./system-fonts";
import { textOfTexName } from "./tex-names";
import { TrueTypeFont } from "./truetype";
import { Type1Font } from "./type1";

/** A glyph that a string shows. */
export interface ShownGlyph {
  code: number;
  /** How many bytes the code has */
  size: number;
  /** How far it moves the text on, in thousandths of the font size. Down for vertical text. */
  advance: number;
  /** The text it stands for: "" if there is no glyph, undefined if the file does not tell. */
  text: string | undefined;
  /** Vertical text: where the glyph has its middle and its top, from its left end on the baseline */
  origin?: [x: number, y: number];
}

/** A font of a PDF file. */
export interface PdfFont {
  readonly dict: PdfDict;
  /** The name of the font, without the letters that tell subsets apart */
  readonly name: string;
  readonly vertical: boolean;
  readonly metrics: FileMetrics;
  /** How large the font really is at a size of 1. Fonts that the file draws can have any size */
  readonly scale: number;
  /** The font file, if it is in the PDF and can be read */
  readonly file: FontFile | undefined;
  /** The glyphs a string shows */
  glyphs(bytes: Uint8Array): ShownGlyph[];
  /** Whether there is something to see for a code. Many files have only a part of a font */
  shows(code: number, size: number): boolean;
  /** Whether the font file has a glyph for a code, also an empty one. That for all others (`.notdef`) is none */
  hasGlyph(code: number, size: number): boolean;
  /** How far the font file moves the text on for a code, which should be the same as `advance` */
  widthInFile(code: number): number | undefined;
  /** Whether the text of a code is known without the font file, where not every program looks */
  tellsText(code: number, size: number): boolean;
}

export function readFont(dict: PdfDict): PdfFont {
  return dict.name("Subtype") === "Type0" ? new CompositeFont(dict) : new SimpleFont(dict);
}

const cleanName = (name: string | undefined): string => (name ?? "").replace(/^[A-Z]{6}\+/, "");

/** Bits of `/Flags` (9.8.2) */
const FIXED_PITCH = 1;
const SYMBOLIC = 4;

function readMetrics(descriptor: PdfDict | undefined, fallback: FileMetrics): FileMetrics {
  if (!descriptor) {
    return fallback;
  }

  // Many files have a 0 where they do not know the value, or the descent without its sign
  const value = (key: string, other: number) => descriptor.number(key) || other;
  const box = descriptor.numbers("FontBBox");
  const bbox: FileMetrics["bbox"] =
    box?.length === 4 && box.some(Boolean) ? [box[0], box[1], box[2], box[3]] : fallback.bbox;
  const ascent = value("Ascent", fallback.ascent);
  const descent = -Math.abs(value("Descent", fallback.descent));

  return {
    ascent,
    descent,
    // From one line to the next (Table 122). Many programs write less than the letters need, which cannot be that
    lineGap: Math.max(0, value("Leading", 0) - ascent + descent),
    capHeight: value("CapHeight", fallback.capHeight),
    xHeight: value("XHeight", fallback.xHeight),
    bbox,
    italicAngle: value("ItalicAngle", 0),
    stemV: value("StemV", fallback.stemV),
    fixedPitch: ((descriptor.number("Flags") ?? 0) & FIXED_PITCH) !== 0,
  };
}

function readFile(descriptor: PdfDict | undefined): FontFile | undefined {
  const type1 = descriptor?.stream("FontFile");
  const stream: PdfStream | undefined =
    type1 ?? descriptor?.stream("FontFile2") ?? descriptor?.stream("FontFile3");

  if (!stream) {
    return undefined;
  }

  try {
    const { data } = decodeStream(stream);

    // Files are not always under the key for their format
    if (isSfnt(data)) {
      return TrueTypeFont.read(data);
    }

    return data[0] === 0x25 || data[0] === 0x80 ? new Type1Font(data) : new CffFont(data);
  } catch {
    // The rest of the document still says a lot about the text
    return undefined;
  }
}

/** A text that says nothing. Some programs write it for glyphs that they do not know. */
const isEmptyText = (text: string | undefined): boolean =>
  text === undefined || /^[\0\uFFFD\uFFFF]*$/.test(text);

/** Whether every program finds the text of a code in a CMap. */
const isTold = (cmap: CMap | undefined, code: number, size: number): boolean =>
  cmap !== undefined && !cmap.hasLongRanges && !isEmptyText(cmap.textOf(code, size));

/** Fonts with codes of one byte (9.6) */
class SimpleFont implements PdfFont {
  readonly name: string;
  readonly vertical = false;
  readonly metrics: FileMetrics;
  readonly scale: number;
  readonly file: FontFile | undefined;

  private readonly encoding: Encoding;
  private readonly toUnicode: CMap | undefined;
  private readonly standard: StandardFont | undefined;
  private readonly known: Array<ShownGlyph | undefined> = Array.from({ length: 256 });
  private readonly widthOf: (code: number) => number;
  /** Whether the codes of a TrueType font mean glyphs, and not names of glyphs */
  private readonly symbolic: boolean;
  /** For glyphs that have a number and not a name */
  private readonly textOfNumber: (code: number) => string | undefined;

  constructor(readonly dict: PdfDict) {
    const descriptor = dict.dict("FontDescriptor");
    const flags = descriptor?.number("Flags") ?? 0;
    const baseFont = dict.name("BaseFont") ?? descriptor?.name("FontName") ?? dict.name("Name");

    this.name = cleanName(baseFont);
    this.file = readFile(descriptor);

    const standardName = this.file ? undefined : standardFontName(this.name);

    this.standard = standardName && standardFont(standardName);
    this.metrics = readMetrics(
      descriptor,
      this.file?.metrics ?? (this.standard ?? standardFont("Helvetica")).metrics,
    );
    this.toUnicode = readCMap(dict.get("ToUnicode"));

    const { encoding, named, differences } = readEncoding(dict.raw("Encoding"), this.builtIn());

    this.encoding = encoding;
    this.textOfNumber = textsOfNumbers(encoding, dict.name("Subtype") === "Type3");
    this.symbolic =
      this.file instanceof TrueTypeFont &&
      !this.file.cff &&
      differences.size === 0 &&
      (named === undefined || (flags & SYMBOLIC) !== 0);
    this.widthOf = this.readWidths(descriptor);
    this.scale = this.readScale();
  }

  /** What the codes mean if `/Encoding` does not say it (9.6.6.1) */
  private builtIn(): Encoding {
    // Its glyphs are in the PDF file, by the names that it gives here (9.6.5)
    if (this.dict.name("Subtype") === "Type3") {
      return [];
    }

    const fromFile =
      this.file instanceof TrueTypeFont ? this.file.cff?.encoding : this.file?.encoding;

    if (fromFile) {
      return fromFile;
    }

    if (this.standard) {
      return this.standard.encoding;
    }

    if (this.file instanceof TrueTypeFont && !this.file.cmap.unicode && this.file.cmap.get(1, 0)) {
      return namedEncoding("MacRomanEncoding");
    }

    return namedEncoding(
      this.dict.name("Subtype") === "TrueType" ? "WinAnsiEncoding" : "StandardEncoding",
    );
  }

  private readWidths(descriptor: PdfDict | undefined): (code: number) => number {
    const { dict, file, standard } = this;
    const widths = dict.array("Widths");
    const first = dict.number("FirstChar") ?? 0;
    const missing = descriptor?.number("MissingWidth");
    // The glyphs of Type 3 fonts are drawn by the file itself, in units of its own (9.6.5)
    const scale =
      dict.name("Subtype") === "Type3" ? (dict.numbers("FontMatrix")?.[0] ?? 0.001) * 1000 : 1;

    return code => {
      const width = deref(widths?.[code - first]);

      if (typeof width === "number") {
        return width * scale;
      }

      if (missing !== undefined) {
        return missing;
      }

      const name = this.encoding[code];

      if (standard) {
        return standard.width(name === undefined ? 0 : standard.glyphNamed(name));
      }

      // Files with widths leave out those of the glyphs they do not use
      if (widths) {
        return 0;
      }

      if (file) {
        return file.width(this.glyphOf(code));
      }

      const other = standardFont("Helvetica");

      return descriptor?.number("AvgWidth") || other.width(other.glyphNamed(name ?? ""));
    };
  }

  private readScale(): number {
    const { dict } = this;
    const widths = dict.numbers("Widths")?.filter(width => width > 0) ?? [];

    if (dict.name("Subtype") !== "Type3" || widths.length === 0) {
      return 1;
    }

    const usual = 0.55;
    const [unit = 0.001] = dict.numbers("FontMatrix") ?? [];
    const width = Math.abs(unit) * (widths.reduce((sum, value) => sum + value, 0) / widths.length);

    // The box around the glyphs would tell more, but it is often wrong
    return width > 2 ? width / usual : 1;
  }

  /** The glyph in the font file, or 0. */
  private glyphOf(code: number): number {
    const { file } = this;
    const name = this.encoding[code];

    if (file instanceof TrueTypeFont && !file.cff) {
      return this.symbolic ? symbolGlyph(file, code) : namedGlyph(file, name, code);
    }

    return file && name !== undefined ? file.glyphNamed(name) : 0;
  }

  private textOf(code: number): string | undefined {
    const direct = this.toUnicode?.textOf(code, 1);

    if (!isEmptyText(direct)) {
      return direct;
    }

    const { file } = this;

    if (this.symbolic && file) {
      const text = file.textOf(this.glyphOf(code));

      if (!isEmptyText(text)) {
        return text;
      }
    }

    const name = this.encoding[code];

    if (name === undefined || name === ".notdef") {
      return this.symbolic && this.glyphOf(code) !== 0 ? undefined : "";
    }

    return (
      textOfName(name, /Dingbats/i.test(this.name)) ??
      textOfTexName(name) ??
      textOfIbmName(name) ??
      this.textOfNumber(code) ??
      file?.textOf(this.glyphOf(code))
    );
  }

  hasGlyph(code: number): boolean {
    return !this.file || isInFile(this.file, this.glyphOf(code));
  }

  shows(code: number): boolean {
    const { file, dict } = this;

    if (dict.name("Subtype") === "Type3") {
      return dict.dict("CharProcs")?.has(this.encoding[code] ?? "") ?? false;
    }

    return !file || isShown(file, this.glyphOf(code), this.textOf(code));
  }

  widthInFile(code: number): number | undefined {
    return this.file?.width(this.glyphOf(code));
  }

  tellsText(code: number): boolean {
    const name = this.symbolic ? undefined : this.encoding[code];

    return (
      isTold(this.toUnicode, code, 1) ||
      (name !== undefined && textOfName(name, /Dingbats/i.test(this.name)) !== undefined)
    );
  }

  glyphs(bytes: Uint8Array): ShownGlyph[] {
    return Array.from(
      bytes,
      code =>
        (this.known[code] ??= {
          code,
          size: 1,
          advance: this.widthOf(code),
          text: this.textOf(code),
        }),
    );
  }
}

const isInFile = (file: FontFile, glyph: number): boolean => glyph !== 0 && glyph < file.glyphCount;

/** Whether a font file has the glyph, and not only an empty one, as files with a part of a font have for the others. */
function isShown(file: FontFile, glyph: number, text: string | undefined): boolean {
  return (
    isInFile(file, glyph) &&
    (!(file instanceof TrueTypeFont) ||
      file.cff !== undefined ||
      text === undefined ||
      text.trim() === "" ||
      file.glyphData(glyph).length > 0)
  );
}

/** 9.6.6.4, for fonts whose codes are not characters */
function symbolGlyph(file: TrueTypeFont, code: number): number {
  const symbols = file.cmap.get(3, 0);

  return (
    symbols?.get(0xf000 + code) ??
    symbols?.get(code) ??
    symbols?.get(0xf100 + code) ??
    symbols?.get(0xf200 + code) ??
    file.cmap.get(1, 0)?.get(code) ??
    file.cmap.unicode?.get(code) ??
    0
  );
}

/** 9.6.6.4, for fonts whose codes are characters */
function namedGlyph(file: TrueTypeFont, name: string | undefined, code: number): number {
  if (name === undefined) {
    return 0;
  }

  const char = textOfName(name)?.codePointAt(0);
  const glyph = char === undefined ? undefined : file.cmap.unicode?.get(char);

  if (glyph) {
    return glyph;
  }

  const mac = file.cmap.get(1, 0);
  const macCode = mac ? namedEncoding("MacRomanEncoding").indexOf(name) : -1;

  return mac?.get(macCode) || file.glyphNamed(name) || symbolGlyph(file, code);
}

/** Widths or places by CID, as `/W` and `/W2` list them (9.7.4.3) */
function readCidList(
  list: readonly PdfValue[] | undefined,
  size: number,
): (cid: number) => number[] | undefined {
  const single = new Map<number, number[]>();
  const ranges: Array<{ first: number; last: number; values: number[] }> = [];
  const items = (list ?? []).map(deref);

  for (let i = 0; i < items.length;) {
    const first = items[i];
    const second = items[i + 1];

    if (typeof first !== "number") {
      i++;
    } else if (Array.isArray(second)) {
      const values = second.map(item => Number(deref(item)) || 0);

      for (let at = 0; at + size <= values.length; at += size) {
        single.set(first + at / size, values.slice(at, at + size));
      }

      i += 2;
    } else {
      const values = items.slice(i + 2, i + 2 + size);

      if (
        typeof second === "number" &&
        values.length === size &&
        values.every(item => typeof item === "number")
      ) {
        ranges.push({ first, last: second, values });
      }

      i += 2 + size;
    }
  }

  return cid =>
    single.get(cid) ?? ranges.find(({ first, last }) => cid >= first && cid <= last)?.values;
}

/** Stands for glyphs whose number is not known, so that they get the default width */
const UNKNOWN = -1;

/** Fonts with codes of more than one byte (9.7) */
class CompositeFont implements PdfFont {
  readonly name: string;
  readonly vertical: boolean;
  readonly metrics: FileMetrics;
  readonly scale = 1;
  readonly file: FontFile | undefined;

  private readonly encoding: CMap;
  private readonly toUnicode: CMap | undefined;
  private readonly widthOf: (cid: number) => number;
  private readonly placeOf: (
    cid: number,
    width: number,
  ) => { advance: number; origin: [number, number] };
  private readonly glyphNumbers: Uint8Array | undefined;
  private readonly collection: ((cid: number) => string | undefined) | undefined;
  /** The texts of the glyphs in a font that the file only names */
  private readonly system: ReadonlyMap<number, string> | undefined;
  private readonly known = new Map<number, ShownGlyph>();

  constructor(readonly dict: PdfDict) {
    const descendant = toDict(dict.array("DescendantFonts")?.[0] ?? dict.raw("DescendantFonts"));
    const descriptor = descendant?.dict("FontDescriptor");

    this.name = cleanName(descendant?.name("BaseFont") ?? dict.name("BaseFont"));
    this.file = readFile(descriptor);
    this.metrics = readMetrics(descriptor, this.file?.metrics ?? standardFont("Helvetica").metrics);
    this.encoding = readCMap(dict.get("Encoding")) ?? predefinedCMap("Identity-H")!;
    this.toUnicode = readCMap(dict.get("ToUnicode"));
    this.vertical = this.encoding.vertical;

    this.collection = textsOfCollection(descendant?.dict("CIDSystemInfo")?.text("Ordering") ?? "");

    this.system =
      !this.file && descendant?.name("Subtype") === "CIDFontType2"
        ? textsOfSystemFont(this.name)
        : undefined;

    const numbers = descendant?.stream("CIDToGIDMap");

    this.glyphNumbers = numbers && decodeStream(numbers).data;

    const defaultWidth = descendant?.number("DW") ?? 1000;
    const widths = readCidList(descendant?.array("W"), 1);
    // The list is an object of its own that got lost
    const isLost = descendant?.has("W") && descendant.get("W") === undefined;

    this.widthOf = cid =>
      isLost && this.file ? this.file.width(this.glyphOf(cid)) : (widths(cid)?.[0] ?? defaultWidth);

    const [defaultY = 880, defaultAdvance = -1000] = descendant?.numbers("DW2") ?? [];
    const places = readCidList(descendant?.array("W2"), 3);

    this.placeOf = (cid, width) => {
      const [advance, x, y] = places(cid) ?? [defaultAdvance, width / 2, defaultY];

      return { advance, origin: [x, y] };
    };
  }

  /** The glyph in the font file, or 0 (9.7.4.2). */
  private glyphOf(cid: number): number {
    const { file, glyphNumbers } = this;

    if (glyphNumbers) {
      return ((glyphNumbers[cid * 2] ?? 0) << 8) | (glyphNumbers[cid * 2 + 1] ?? 0);
    }

    const cff = file instanceof TrueTypeFont ? file.cff : file;

    return cff instanceof CffFont ? cff.glyphOfCid(cid) : cid;
  }

  private textOf(code: number, size: number, cid: number): string | undefined {
    for (const cmap of [this.toUnicode, this.encoding]) {
      const text = cmap?.textOf(code, size);

      if (!isEmptyText(text)) {
        return text;
      }
    }

    const text =
      this.collection?.(cid) ??
      this.file?.textOf(this.glyphOf(cid)) ??
      this.system?.get(this.glyphOf(cid));

    if (!isEmptyText(text)) {
      return text;
    }

    if (cid <= 0) {
      return "";
    }

    // Says that the codes are characters. Last, because it is often not true
    return this.dict.name("ToUnicode")?.startsWith("Identity") && code >= 32
      ? String.fromCharCode(code)
      : undefined;
  }

  hasGlyph(code: number): boolean {
    const cid = this.encoding.cidOf(code);

    return cid !== undefined && (!this.file || isInFile(this.file, this.glyphOf(cid)));
  }

  shows(code: number, size: number): boolean {
    const cid = this.encoding.cidOf(code);

    return (
      cid !== undefined &&
      (!this.file || isShown(this.file, this.glyphOf(cid), this.textOf(code, size, cid)))
    );
  }

  widthInFile(code: number): number | undefined {
    return this.file?.width(this.glyphOf(this.encoding.cidOf(code) ?? 0));
  }

  tellsText(code: number, size: number): boolean {
    return (
      isTold(this.toUnicode, code, size) ||
      isTold(this.encoding, code, size) ||
      !isEmptyText(this.collection?.(this.encoding.cidOf(code) ?? 0))
    );
  }

  glyphs(bytes: Uint8Array): ShownGlyph[] {
    return this.encoding.codesOf(bytes).map(({ value, size }) => {
      const key = value * 8 + size;
      let glyph = this.known.get(key);

      if (!glyph) {
        const cid = this.encoding.cidOf(value) ?? UNKNOWN;
        const width = this.widthOf(cid);

        glyph = {
          code: value,
          size,
          text: this.textOf(value, size, cid),
          ...(this.vertical ? this.placeOf(cid, width) : { advance: width }),
        };
        this.known.set(key, glyph);
      }

      return glyph;
    });
  }
}
