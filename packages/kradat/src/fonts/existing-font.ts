import type { PdfRef } from "../syntax/values";
import type { FontFile } from "./font-file";
import type { FontMetrics } from "./metrics";
import type { PdfFont } from "./read-font";
import { needsPlugin } from "./shaping";

/**
 * A font that a document has already, to write with it. The numbers of its glyphs are the codes
 * that show them and 1 more, because 0 stands for a glyph that is missing.
 */
export class ExistingFont implements FontFile {
  readonly name: string;
  readonly metrics: FontMetrics;
  readonly glyphCount: number;
  /** How many bytes the codes have */
  readonly codeSize: 1 | 2;
  /** Whether it can lack letters because the document did not need them */
  readonly isSubset: boolean;

  private readonly glyphs = new Map<number, number>();
  private readonly texts = new Map<number, string>();
  private readonly widths = new Map<number, number>();

  constructor(
    readonly ref: PdfRef,
    font: PdfFont,
  ) {
    this.name = font.name;
    this.metrics = font.metrics;
    this.isSubset = /^[A-Z]{6}\+/.test(font.dict.name("BaseFont") ?? "");
    this.codeSize = font.dict.name("Subtype") === "Type0" ? 2 : 1;
    this.glyphCount = this.codeSize === 1 ? 257 : 0x10001;

    for (let glyph = 1; glyph < this.glyphCount; glyph++) {
      // Codes for control characters come last. They are never the best ones for a letter
      const code = this.codeSize === 1 ? (glyph + 31) % 256 : glyph - 1;
      const bytes = this.codeSize === 1 ? [code] : [code >> 8, code & 0xff];
      const shown = font.glyphs(Uint8Array.from(bytes));
      const [{ size, text = "", advance }] = shown.length === 1 ? shown : [{ size: 0, advance: 0 }];
      const char = text.codePointAt(0);

      if (
        size === this.codeSize &&
        char !== undefined &&
        text.length === String.fromCodePoint(char).length &&
        !this.glyphs.has(char) &&
        // It has the letters, but not the rules for how they go together
        !needsPlugin(text) &&
        // The font does not know the width of others, and they would be on top of each other
        (advance > 0 || /^\p{M}/u.test(text)) &&
        font.shows(code, size)
      ) {
        this.glyphs.set(char, code + 1);
        this.texts.set(code + 1, text);
        this.widths.set(code + 1, advance);
      }
    }
  }

  glyphOf(codePoint: number): number {
    return this.glyphs.get(codePoint) ?? 0;
  }

  glyphNamed(): number {
    return 0;
  }

  width(glyph: number): number {
    return this.widths.get(glyph) ?? 0;
  }

  textOf(glyph: number): string | undefined {
    return this.texts.get(glyph);
  }
}
