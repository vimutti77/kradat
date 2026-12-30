/**
 * Letters that cannot be written as they should be. If that is no reason to stop, there is a box for
 * each letter that no font has. Letters whose writing system needs a plugin stand next to each
 * other, without its rules.
 */

import type { Font } from "../fonts/font";
import { needsPlugin, type ShapedGlyph } from "../fonts/shaping";
import { PdfError } from "../syntax/errors";

/** Letters with their numbers. Many of them have no look of their own */
const listOf = (chars: Iterable<string>): string =>
  Array.from(
    chars,
    char => `${char} (U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")})`,
  ).join(", ");

/** Collects the letters of a text that are not as they should be. */
export class MissingLetters {
  private readonly withoutGlyph = new Set<string>();
  private readonly withoutRules = new Set<string>();
  /** Fonts that no plugin can use */
  private readonly withoutFile = new Set<string>();

  addWithoutGlyph(char: string): void {
    this.withoutGlyph.add(char);
  }

  /** Remember those of the glyphs that needed a plugin, and were made without one. */
  addWithoutRules(glyphs: readonly ShapedGlyph[], font: Font): void {
    for (const { glyph, text } of glyphs) {
      if (glyph !== 0 && needsPlugin(text)) {
        this.withoutRules.add(text);

        if (!font.bytes) {
          this.withoutFile.add(font.name);
        }
      }
    }
  }

  /**
   * An error for each kind.
   *
   * @param namesOf Gives the names of the fonts that were tried
   */
  list(namesOf: () => Iterable<string>): PdfError[] {
    const { withoutGlyph, withoutRules, withoutFile } = this;
    const found: PdfError[] = [];

    if (withoutRules.size > 0) {
      found.push(
        new PdfError(
          "unsupported",
          `The writing system of ${listOf(withoutRules)} needs a plugin that shapes text: ` +
            "@kradat/plugin-harfbuzz" +
            (withoutFile.size > 0
              ? `. The plugin cannot use ${[...withoutFile].join(", ")}, so add a font from a file as well`
              : ""),
          { text: [...withoutRules].join("") },
        ),
      );
    }

    if (withoutGlyph.size > 0) {
      const fontNames = new Set(namesOf());

      found.push(
        new PdfError(
          "missing-glyph",
          `${[...fontNames].join(", ")} ${fontNames.size > 1 ? "have" : "has"} no glyph for ` +
            `${listOf(withoutGlyph)}. Add a font that has them, as in font: [first, second]`,
          { text: [...withoutGlyph].join("") },
        ),
      );
    }

    return found;
  }
}
