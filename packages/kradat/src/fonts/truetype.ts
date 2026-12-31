/**
 * TrueType and OpenType fonts.
 * https://learn.microsoft.com/typography/opentype/spec/
 */

import { PdfError } from "../syntax/errors";
import { Binary } from "./binary";
import { CffFont } from "./cff";
import { CmapTable } from "./cmap-table";
import { coloredGlyphs, colorTables } from "./color-glyphs";
import { macGlyphOrder } from "./encodings";
import type { FontFile } from "./font-file";
import { GlyphIndex } from "./glyph-index";
import type { FileMetrics } from "./metrics";
import { readTables, type Tables } from "./sfnt";

const EMPTY = new Binary(new Uint8Array(0));
/** How long tables are at least whose numbers change in a font with fewer glyphs */
const MIN_SIZES: Record<string, number | undefined> = { head: 54, hhea: 36, maxp: 6 };

export class TrueTypeFont implements FontFile {
  readonly glyphCount: number;
  readonly unitsPerEm: number;
  readonly cmap: CmapTable;
  /** The outlines, if they are not in the TrueType format */
  readonly cff?: CffFont;

  private readonly wideMetrics: number;
  private readonly longOffsets: boolean;
  private lazyMetrics?: FileMetrics;
  private lazyGlyphs?: GlyphIndex;
  private lazyTexts?: Map<number, string>;
  private lazyColors?: { has: ((glyph: number) => boolean) | undefined };

  constructor(readonly tables: Tables) {
    const head = this.table("head");
    const cff = tables.get("CFF ");

    this.cff = cff && new CffFont(cff.bytes);
    this.longOffsets = head.i16(50) !== 0;
    this.unitsPerEm = head.u16(18) || 1000;
    this.cmap = new CmapTable(tables.get("cmap"));

    const loca = Math.max(this.table("loca").length / (this.longOffsets ? 4 : 2) - 1, 0);

    this.glyphCount = this.cff?.glyphCount ?? (this.table("maxp").u16(4) || Math.floor(loca));
    this.wideMetrics = this.table("hhea").u16(34);
  }

  /** @param face Which font of a collection (.ttc) to read */
  static read(bytes: Uint8Array, face?: number): TrueTypeFont {
    return new TrueTypeFont(readTables(bytes, face));
  }

  /** The table, or an empty one. */
  table(tag: string): Binary {
    return this.tables.get(tag) ?? EMPTY;
  }

  /** Throw if something is missing that drawing with the font needs. */
  check(): void {
    const needed = ["head", "hhea", "hmtx", "maxp", "cmap", ...(this.cff ? [] : ["glyf", "loca"])];
    const missing = needed.filter(
      tag => (this.tables.get(tag)?.length ?? -1) < (MIN_SIZES[tag] ?? 0),
    );

    if (this.tables.has("CFF2")) {
      throw new PdfError(
        "unsupported",
        "This is a variable font in the format CFF2. Choose one of its styles first, " +
          "as in loadFont(extractStaticFont(file, { wght: 700 }))",
      );
    }

    if (missing.includes("glyf") && colorTables(this.tables).length > 0) {
      throw new PdfError(
        "unsupported",
        "This font only has colored pictures for its letters, and no outlines. Kradat cannot draw it. " +
          "Use a font for emoji in one color instead, such as Noto Emoji",
      );
    }

    if (missing.length) {
      throw new PdfError(
        "invalid-file",
        `The font file is damaged or incomplete. These tables are missing or too short: ${missing.join(", ")}`,
      );
    }
  }

  get name(): string {
    return (
      this.nameEntry(6)?.replace(/[^\x21-\x7e]|[()<>[\]{}/%]/g, "") || this.cff?.name || "Font"
    );
  }

  /**
   * An entry of the "name" table: 1 and 2 are the family and the style, 16 and 17 the same
   * for families of more than four fonts, 6 is the PostScript name.
   */
  nameEntry(id: number): string | undefined {
    const table = this.table("name");
    const count = table.u16(2);
    const strings = table.u16(4);
    let best: string | undefined;
    let bestRank = 0;

    for (let i = 0; i < count; i++) {
      const at = 6 + i * 12;

      if (table.u16(at + 6) !== id) {
        continue;
      }

      const platform = table.u16(at);
      const language = table.u16(at + 4);
      const data = table.part(strings + table.u16(at + 10), table.u16(at + 8));
      const rank = platform === 1 ? 1 : platform === 3 && language === 0x409 ? 3 : 2;

      if (rank > bestRank) {
        best = platform === 1 ? data.text(0, data.length) : utf16(data);
        bestRank = rank;
      }
    }

    return best;
  }

  get metrics(): FileMetrics {
    return (this.lazyMetrics ??= this.readMetrics());
  }

  private readMetrics(): FileMetrics {
    const head = this.table("head");
    const hhea = this.table("hhea");
    const os2 = this.table("OS/2");
    const post = this.table("post");
    const scale = 1000 / this.unitsPerEm;
    const typographic = [os2.i16(68), os2.i16(70), os2.i16(72)];
    const horizontal = [hhea.i16(4), hhea.i16(6), hhea.i16(8)];
    // Bit 7 asks for the typographic values. Windows, macOS and browsers follow it
    let [ascent, descent, lineGap] = os2.u16(62) & 0x80 ? typographic : horizontal;

    if (ascent === 0 && descent === 0) {
      [ascent, descent, lineGap] = typographic.some(Boolean)
        ? typographic
        : [os2.u16(74) || head.i16(42), -os2.u16(76) || head.i16(38), 0];
    }

    const hasHeights = os2.u16(0) >= 2;
    const weight = os2.u16(4) || 400;

    return {
      ascent: ascent * scale,
      descent: descent * scale,
      lineGap: lineGap * scale,
      capHeight: ((hasHeights && os2.i16(88)) || this.heightOf("H") || ascent * 0.7) * scale,
      xHeight: ((hasHeights && os2.i16(86)) || this.heightOf("x") || ascent * 0.5) * scale,
      bbox: [
        head.i16(36) * scale,
        head.i16(38) * scale,
        head.i16(40) * scale,
        head.i16(42) * scale,
      ],
      italicAngle: post.fixed(4),
      // Fonts do not have it. This is the usual guess
      stemV: Math.round(50 + (weight / 65) ** 2),
      fixedPitch: post.u32(12) !== 0,
    };
  }

  private heightOf(char: string): number {
    return new Binary(this.glyphData(this.glyphOf(char.codePointAt(0)!))).i16(8);
  }

  /** Whether the font has several colors for the glyph, as for emoji. */
  isColored(glyph: number): boolean {
    this.lazyColors ??= { has: coloredGlyphs(this.tables) };

    return this.lazyColors.has?.(glyph) ?? false;
  }

  /** Many fonts for emoji only have the colored picture. Nobody would see such a glyph */
  glyphOf(codePoint: number): number {
    const glyph = this.mappedGlyph(codePoint);

    return this.isColored(glyph) && !this.hasOutline(glyph) ? 0 : glyph;
  }

  private hasOutline(glyph: number): boolean {
    return this.cff
      ? // A width of 5 bytes and the end are no outline yet
        this.cff.outline(glyph).data.length > 6
      : new Binary(this.glyphData(glyph)).i16(0) !== 0;
  }

  private mappedGlyph(codePoint: number): number {
    const map = this.cmap.unicode;

    if (map) {
      return map.get(codePoint) ?? 0;
    }

    // Symbol fonts have their characters from U+F000 on
    const symbols = this.cmap.get(3, 0);

    return symbols?.get(codePoint) ?? symbols?.get(0xf000 + codePoint) ?? 0;
  }

  glyphNamed(name: string): number {
    return this.glyphs.named(name);
  }

  /** The names of the glyphs: they are optional */
  private get glyphs(): GlyphIndex {
    return (this.lazyGlyphs ??=
      this.cff?.glyphs ?? new GlyphIndex(readGlyphNames(this.table("post"))));
  }

  width(glyph: number): number {
    return (this.advance(glyph) * 1000) / this.unitsPerEm;
  }

  /** The width in the units of the font. */
  advance(glyph: number): number {
    // Fonts of fixed pitch have the width only once: the last one is for all that follow
    return this.table("hmtx").u16(Math.min(glyph, this.wideMetrics - 1) * 4);
  }

  /** Space between the origin and the left edge of the glyph, in the units of the font. */
  leftBearing(glyph: number): number {
    const hmtx = this.table("hmtx");

    return glyph < this.wideMetrics
      ? hmtx.i16(glyph * 4 + 2)
      : hmtx.i16(this.wideMetrics * 4 + (glyph - this.wideMetrics) * 2);
  }

  /** The TrueType outline. Empty for glyphs without one, such as the space. */
  glyphData(glyph: number): Uint8Array {
    const loca = this.table("loca");
    const offset = (index: number) =>
      this.longOffsets ? loca.u32(index * 4) : loca.u16(index * 2) * 2;

    return glyph < this.glyphCount
      ? this.table("glyf").bytes.subarray(offset(glyph), offset(glyph + 1))
      : EMPTY.bytes;
  }

  textOf(glyph: number): string | undefined {
    if (!this.lazyTexts) {
      this.lazyTexts = new Map();

      for (const [code, glyph] of this.cmap.unicode ?? []) {
        // Characters for private use say nothing
        if (!this.lazyTexts.has(glyph) && !(code >= 0xe000 && code <= 0xf8ff)) {
          this.lazyTexts.set(glyph, String.fromCodePoint(code));
        }
      }
    }

    return this.lazyTexts.get(glyph) ?? this.glyphs.textOf(glyph);
  }
}

const utf16 = (data: Binary): string => {
  let text = "";

  for (let i = 0; i + 1 < data.length; i += 2) {
    text += String.fromCharCode(data.u16(i));
  }

  return text;
};

function readGlyphNames(post: Binary): Array<string | undefined> {
  const version = post.u32(0);

  if (version !== 0x00010000 && version !== 0x00020000) {
    return [];
  }

  const standard = macGlyphOrder();

  if (version === 0x00010000) {
    return standard;
  }

  const count = post.u16(32);
  const own: string[] = [];

  for (let at = 34 + count * 2; at < post.length; at += 1 + post.u8(at)) {
    own.push(post.text(at + 1, post.u8(at)));
  }

  return Array.from({ length: count }, (_, glyph) => {
    const index = post.u16(34 + glyph * 2);

    return index < standard.length ? standard[index] : own[index - standard.length];
  });
}
