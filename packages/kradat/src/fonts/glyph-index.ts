import { textOfName } from "./glyph-names";

/** Finds the glyphs of a font by their names, or by the characters the names stand for. */
export class GlyphIndex {
  private byName?: Map<string, number>;
  private byText?: Map<string, number>;

  constructor(
    readonly names: ReadonlyArray<string | undefined>,
    /** Whether they are names of the font ZapfDingbats */
    private readonly dingbats = false,
  ) {}

  /** The first glyph with a name, or 0. */
  named(name: string): number {
    if (!this.byName) {
      this.byName = new Map();

      for (const [glyph, name] of this.names.entries()) {
        if (name !== undefined && !this.byName.has(name)) {
          this.byName.set(name, glyph);
        }
      }
    }

    return this.byName.get(name) ?? 0;
  }

  /** The glyph for a character, or 0. */
  of(codePoint: number): number {
    if (!this.byText) {
      this.byText = new Map();

      for (const [glyph, name] of this.names.entries()) {
        const text = this.textOf(glyph);

        // "a.alt" stands for the same character as "a", which can come later
        if (text !== undefined && (!this.byText.has(text) || !name?.includes("."))) {
          this.byText.set(text, glyph);
        }
      }
    }

    return this.byText.get(String.fromCodePoint(codePoint)) ?? 0;
  }

  textOf(glyph: number): string | undefined {
    const name = this.names[glyph];

    return name === undefined ? undefined : textOfName(name, this.dingbats);
  }
}
