/**
 * The fonts that are written into a document. They collect the glyphs that are used, and the
 * document gets them when it is saved.
 */

import { ascii } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import {
  type PdfArray,
  PdfDict,
  PdfName,
  type PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import { subsetCff } from "./cff-subset";
import { namedEncoding } from "./encodings";
import { ExistingFont } from "./existing-font";
import type { Font } from "./font";
import { nameOfChar } from "./glyph-names";
import type { FileMetrics } from "./metrics";
import { widthWithoutGlyph } from "./shaping";
import { StandardFont } from "./standard-14";
import { writeToUnicode } from "./to-unicode";
import { TrueTypeFont } from "./truetype";
import { subsetTrueType } from "./truetype-subset";

/** A code in the content of a page, and the font that it is for */
export interface GlyphCode {
  ref: PdfRef;
  code: number;
  /** How far the text goes on after it, if that is not the width of the glyph in the font */
  width?: number;
}

export interface DocumentFont {
  /** The font. If one is not enough for all glyphs, the first of several */
  readonly ref: PdfRef;
  /** How many bytes the codes have */
  readonly codeSize: 1 | 2;
  /** Whether text is drawn with it, but the file does not have its glyphs */
  readonly isMissing: boolean;
  /** The code that shows a glyph and stands for a text. */
  encode(glyph: number, text: string): GlyphCode;
  /** Bring the objects of the document up to date. */
  write(): void;
  /** Leave the objects as they are from now on. Glyphs that come later get others. */
  seal(): void;
}

/** The fonts of a document that kradat writes. */
export class DocumentFonts {
  private readonly fonts = new Map<Font, DocumentFont>();

  constructor(private readonly objects: ObjectStore) {}

  get(font: Font): DocumentFont {
    let entry = this.fonts.get(font);

    if (!entry) {
      entry =
        font.file instanceof ExistingFont
          ? new OldFont(this.objects, font.file)
          : font.file instanceof StandardFont
            ? new StandardDocumentFont(this.objects, font.file)
            : new EmbeddedFont(this.objects, font);
      this.fonts.set(font, entry);
    }

    return entry;
  }

  /** The names of those that text is drawn with, although they are not in the file */
  get missing(): string[] {
    return [...this.fonts].flatMap(([{ name }, { isMissing }]) => (isMissing ? name : []));
  }

  /** Bring the objects of all fonts up to date. */
  write(): void {
    for (const font of this.fonts.values()) {
      font.write();
    }
  }

  /**
   * Leave the fonts as they are now, because a signature is for them. A font with more glyphs would be a change of everything
   * that is drawn with it.
   */
  seal(): void {
    for (const font of this.fonts.values()) {
      font.seal();
    }
  }
}

const name = (text: string): PdfName => PdfName.of(text);

/** Whether viewers have the glyphs, and do not have to take another font (9.9) */
function isInFile(font: PdfValue): boolean {
  const dict = toDict(font);
  const type = dict?.name("Subtype");
  const owner = type === "Type0" ? toDict(dict?.array("DescendantFonts")?.[0]) : dict;
  const descriptor = owner?.dict("FontDescriptor");

  return (
    type === "Type3" || ["FontFile", "FontFile2", "FontFile3"].some(key => descriptor?.has(key))
  );
}

/** What a font looks like, for viewers that have to show another one (9.8) */
function describe(fontName: string, metrics: FileMetrics, flags: number): PdfDict {
  const round = (value: number) => Math.round(value);
  const [ascent, descent, lineGap] = [metrics.ascent, metrics.descent, metrics.lineGap].map(round);

  return new PdfDict({
    Type: name("FontDescriptor"),
    FontName: name(fontName),
    Flags: flags | (metrics.fixedPitch ? 1 : 0) | (metrics.italicAngle ? 64 : 0),
    FontBBox: metrics.bbox.map(round),
    ItalicAngle: metrics.italicAngle,
    Ascent: ascent,
    Descent: descent,
    // From one line to the next. Without it, a form field would have other lines after somebody opens the file again
    Leading: lineGap > 0 ? ascent - descent + lineGap : undefined,
    CapHeight: round(metrics.capHeight),
    XHeight: round(metrics.xHeight),
    StemV: metrics.stemV,
  });
}

/** A font that the document had before. Nothing about it changes */
class OldFont implements DocumentFont {
  readonly ref: PdfRef;
  readonly codeSize: 1 | 2;
  isMissing = false;

  constructor(objects: ObjectStore, { ref, codeSize }: ExistingFont) {
    if (ref.document !== objects) {
      throw new PdfError("foreign-object", "The font belongs to another document");
    }

    this.ref = ref;
    this.codeSize = codeSize;
  }

  encode(glyph: number): GlyphCode {
    this.isMissing ||= !isInFile(this.ref.value);

    return { ref: this.ref, code: Math.max(0, glyph - 1) };
  }

  write(): void {
    // It is complete
  }

  seal(): void {
    // Nothing changes it
  }
}

/** A standard font: one byte for each glyph, and no font file (9.6.2.2) */
class StandardDocumentFont implements DocumentFont {
  readonly codeSize = 1;

  /** By the number of the glyph, or by its text if the font does not have it */
  private readonly codes = new Map<number | string, GlyphCode>();
  /** With more glyphs than there are codes, it is in the document several times */
  private readonly parts: StandardFontPart[] = [];

  constructor(
    private readonly objects: ObjectStore,
    private readonly font: StandardFont,
  ) {}

  get ref(): PdfRef {
    return this.part(0).ref;
  }

  get isMissing(): boolean {
    return this.codes.size > 0;
  }

  encode(glyph: number, text: string): GlyphCode {
    const isSoftHyphen = text === "\u00ad";
    // Each letter that is missing has a name of its own. With one for all, viewers that know the
    // first one would show it for all others too
    const key = isSoftHyphen || glyph === 0 ? text : glyph;
    let found = this.codes.get(key);

    if (!found) {
      found = isSoftHyphen
        ? // This code looks like a hyphen too, and tells that the word goes on
          { ref: this.part(0).ref, code: 0xad }
        : this.findCode(glyph, text);
      this.codes.set(key, found);
    }

    return found;
  }

  write(): void {
    for (const part of this.parts) {
      part.write();
    }
  }

  seal(): void {
    for (const part of this.parts) {
      part.seal();
    }
  }

  private findCode(glyph: number, text: string): GlyphCode {
    const known = this.font.glyphs.names[glyph];
    const glyphName = known ?? nameOfChar(text.codePointAt(0) ?? 0x20);
    const width = known === undefined ? widthWithoutGlyph(text) : undefined;

    for (let i = 0; ; i++) {
      const part = this.part(i);
      const code = part.codeOf(glyphName, width);

      if (code !== undefined) {
        return { ref: part.ref, code, width };
      }
    }
  }

  private part(index: number): StandardFontPart {
    return (this.parts[index] ??= new StandardFontPart(this.objects, this.font));
  }
}

/** A standard font with an encoding of its own. */
class StandardFontPart {
  readonly ref: PdfRef;

  private readonly dict: PdfDict;
  /** Codes by glyph name */
  private readonly codes = new Map<string, number>();
  /** Codes without a use of their own, for glyphs that the encoding does not have */
  private readonly spare: number[] = [];
  private readonly differences = new Map<number, string>();
  /** The widths of letters that the font does not have, by their codes */
  private readonly foreign = new Map<number, number>();

  constructor(
    private readonly objects: ObjectStore,
    private readonly font: StandardFont,
  ) {
    const isPicture = font.name === "Symbol" || font.name === "ZapfDingbats";
    const encoding = isPicture ? font.encoding : namedEncoding("WinAnsiEncoding");

    this.dict = new PdfDict({
      Type: name("Font"),
      Subtype: name("Type1"),
      BaseFont: name(font.name),
      Encoding: isPicture ? undefined : name("WinAnsiEncoding"),
    });
    this.ref = objects.add(this.dict);

    // From the end, so that a code that is in use is not taken for its second meaning
    for (let code = 255; code > 0; code--) {
      const glyph = encoding[code];

      if (glyph === undefined || (glyph === "bullet" && code !== 0x95)) {
        this.spare.push(code);
      } else {
        this.codes.set(glyph, code);
      }
    }
  }

  /**
   * The code for a glyph. It gets one if there is one left.
   *
   * @param width For a letter that the font does not have
   */
  codeOf(glyphName: string, width?: number): number | undefined {
    let code = this.codes.get(glyphName);

    if (code === undefined) {
      code = this.spare.shift();

      if (code !== undefined) {
        this.codes.set(glyphName, code);
        this.differences.set(code, glyphName);

        if (width !== undefined) {
          this.foreign.set(code, width);
        }
      }
    }

    return code;
  }

  seal(): void {
    this.spare.length = 0;
  }

  write(): void {
    if (this.differences.size === 0) {
      return;
    }

    const list: PdfArray = [];
    let next = -1;

    for (const [code, glyphName] of [...this.differences].sort(([a], [b]) => a - b)) {
      if (code !== next) {
        list.push(code);
      }

      list.push(name(glyphName));
      next = code + 1;
    }

    if (this.foreign.size > 0) {
      this.writeWidths();
    }

    const base = this.dict.name("Encoding");

    this.dict.set(
      "Encoding",
      (
        this.dict.dict("Encoding") ??
        new PdfDict({ Type: name("Encoding"), BaseEncoding: base ? name(base) : undefined })
      ).set("Differences", list),
    );
  }

  /** Viewers know the widths of the font, but not of other letters, which would cover each other. */
  private writeWidths(): void {
    const { dict, font, foreign } = this;
    const widths = Array.from({ length: 256 }, (_, code) => foreign.get(code) ?? 0);

    for (const [glyphName, code] of this.codes) {
      widths[code] ||= font.width(font.glyphNamed(glyphName));
    }

    dict.set("FirstChar", 0).set("LastChar", 255).set("Widths", widths);

    // A standard font has either both or none of them (9.6.2.1)
    if (!dict.has("FontDescriptor")) {
      const flags = font.name.startsWith("Times") ? 0x22 : 0x20;

      dict.set("FontDescriptor", this.objects.add(describe(font.name, font.metrics, flags)));
    }
  }
}

/** A font with its file: two bytes for each glyph (9.7) */
class EmbeddedFont implements DocumentFont {
  readonly codeSize = 2;
  readonly isMissing = false;

  /** After a signature, it is in the document once more, for the text that comes then */
  private readonly parts: EmbeddedFontPart[];

  constructor(
    private readonly objects: ObjectStore,
    private readonly font: Font,
  ) {
    this.parts = [new EmbeddedFontPart(objects, font, font.subset)];
  }

  get ref(): PdfRef {
    return this.usual.ref;
  }

  encode(glyph: number, text: string): GlyphCode {
    const { usual } = this;
    const known = usual.codeOf(glyph, text);
    const part = known === undefined ? this.open : usual;

    return { ref: part.ref, code: known ?? part.codeOf(glyph, text) ?? 0 };
  }

  /** The one for whole texts, because forms and text boxes only name a single font. */
  private get usual(): EmbeddedFontPart {
    return this.font.subset ? this.open : this.parts[0];
  }

  /** The one that can get glyphs */
  private get open(): EmbeddedFontPart {
    const last = this.parts[this.parts.length - 1];

    if (last.canGrow) {
      return last;
    }

    const next = new EmbeddedFontPart(this.objects, this.font, true);

    this.parts.push(next);

    return next;
  }

  write(): void {
    for (const part of this.parts) {
      part.write();
    }
  }

  seal(): void {
    for (const part of this.parts) {
      part.isSealed = true;
    }
  }
}

class EmbeddedFontPart {
  readonly ref: PdfRef;
  /** Whether it stays as it is, and has no codes for other glyphs */
  isSealed = false;

  private readonly file: TrueTypeFont;
  private readonly dict: PdfDict;
  private readonly descendant: PdfDict;
  private readonly descriptor: PdfDict;
  private readonly fontFile: PdfStream;
  private readonly toUnicode: PdfStream;

  /** The glyph of each code */
  private readonly glyphs: number[] = [0];
  private readonly texts = new Map<number, string>();
  /** The codes of each glyph, by its text */
  private readonly codes = new Map<number, Map<string, number>>();
  private isWritten = false;

  constructor(
    objects: ObjectStore,
    private readonly font: Font,
    /** Whether it only has the glyphs that are used */
    private readonly isSubset: boolean,
  ) {
    const { file } = font;

    if (!(file instanceof TrueTypeFont)) {
      throw new TypeError("Only TrueType and OpenType fonts can be embedded");
    }

    this.file = file;
    this.fontFile = new PdfStream(new PdfDict(), new Uint8Array(0));
    this.toUnicode = new PdfStream(new PdfDict(), new Uint8Array(0));
    // "Symbolic" is right for every font without an encoding for Latin
    this.descriptor = describe(font.name, file.metrics, 4).set(
      file.cff ? "FontFile3" : "FontFile2",
      objects.add(this.fontFile),
    );
    this.descendant = new PdfDict({
      Type: name("Font"),
      Subtype: name(file.cff ? "CIDFontType0" : "CIDFontType2"),
      CIDSystemInfo: new PdfDict({
        Registry: PdfString.ofText("Adobe"),
        Ordering: PdfString.ofText("Identity"),
        Supplement: 0,
      }),
      FontDescriptor: objects.add(this.descriptor),
      CIDToGIDMap: file.cff ? undefined : name("Identity"),
    });
    this.dict = new PdfDict({
      Type: name("Font"),
      Subtype: name("Type0"),
      Encoding: name("Identity-H"),
      DescendantFonts: [objects.add(this.descendant)],
      ToUnicode: objects.add(this.toUnicode),
    });
    this.ref = objects.add(this.dict);

    if (!isSubset) {
      this.useAllGlyphs();
    }
  }

  /** The codes are the numbers of the glyphs in the font file. */
  private useAllGlyphs(): void {
    for (let glyph = 0; glyph < this.file.glyphCount; glyph++) {
      const text = this.file.textOf(glyph);

      this.glyphs[glyph] = glyph;

      if (text !== undefined) {
        this.texts.set(glyph, text);
      }
    }
  }

  /** Whether other glyphs can get a code. There are two bytes for one, and font files count their glyphs with two */
  get canGrow(): boolean {
    return !this.isSealed && this.glyphs.length < 0xffff;
  }

  /** The code for a glyph. Undefined if it has none, and cannot get one anymore. */
  codeOf(glyph: number, text: string): number | undefined {
    if (!this.isSubset && glyph !== 0) {
      if (!this.texts.has(glyph) && !this.isSealed) {
        this.texts.set(glyph, text);
        this.isWritten = false;
      }

      if (this.texts.get(glyph) === text) {
        return glyph;
      }
    }

    // A glyph that stands for two texts gets two codes, so that copied text is right. In Arabic fonts, letters that look
    // the same at the start of a word share one, such as "ي" and "ی"
    const codes = this.codes.get(glyph) ?? new Map<string, number>();
    let code = codes.get(text);

    if (code === undefined) {
      if (!this.canGrow) {
        return undefined;
      }

      this.codes.set(glyph, codes);
      code = glyph === 0 ? 0 : this.glyphs.push(glyph) - 1;
      codes.set(text, code);
      this.isWritten = false;

      if (glyph !== 0) {
        this.texts.set(code, text);
      }
    }

    return code;
  }

  write(): void {
    if (this.isWritten) {
      return;
    }

    const { file, glyphs, font } = this;
    const tag = this.isSubset ? `${subsetTag(glyphs)}+` : "";
    const baseFont = name(tag + font.name);
    const data = file.cff ? subsetCff(file.cff, glyphs) : subsetTrueType(file, glyphs);

    this.fontFile.setData(data);
    this.fontFile.dict.set(
      ...((file.cff ? ["Subtype", name("CIDFontType0C")] : ["Length1", data.length]) as [
        string,
        PdfValue,
      ]),
    );
    this.toUnicode.setData(
      ascii(writeToUnicode([...this.texts].map(([code, text]) => [code, text || NO_TEXT]))),
    );
    this.descriptor.set("FontName", baseFont);
    this.descendant.set("BaseFont", baseFont);
    this.descendant.set("W", [0, glyphs.map(glyph => file.width(glyph))]);
    this.dict.set("BaseFont", baseFont);
    this.isWritten = true;
  }
}

/**
 * Stands for the text of glyphs that only add to another one. Viewers show the code of a glyph
 * without any text as if it were a character
 */
const NO_TEXT = "\u200b";

/** Six letters that tell different subsets of a font apart (9.6.4) */
function subsetTag(glyphs: readonly number[]): string {
  let hash = glyphs.length;

  for (const glyph of glyphs) {
    hash = (Math.imul(hash, 31) + glyph) >>> 0;
  }

  return Array.from({ length: 6 }, () => {
    const letter = String.fromCharCode(65 + (hash % 26));

    hash = Math.floor(hash / 26);

    return letter;
  }).join("");
}
