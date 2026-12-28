/** What happens to letters that cannot be written as they should be. */

import type { Font } from "../fonts/font";
import { needsPlugin, type ShapedGlyph } from "../fonts/shaping";

/**
 * What to do with letters that cannot be written as they should be:
 *
 * - `box` goes on, and tells about it. There is a box for each letter that no font has. Letters
 *   whose writing system needs a plugin stand next to each other, without its rules.
 * - `throw` stops with an error.
 */
export type MissingChoice = "box" | "throw";

/** Letters that were not written as they should be. */
export interface MissingText {
  /**
   * `missing-glyph` if no font has the letters, so that there are boxes. `unsupported` if they
   * are there, but without the rules of their writing system
   */
  readonly reason: "missing-glyph" | "unsupported";
  /** The letters, each of them once */
  readonly text: string;
  /** What is wrong, and what to do about it */
  readonly message: string;
}

/**
 * Mistakes are to be found during development, and must not stop what people use. Many servers do
 * not say what they are, so only those count as development that say so.
 */
export function usualChoice(): MissingChoice {
  try {
    // Bundlers for browsers look for exactly this, and put the value there
    return ["development", "test"].includes(process.env.NODE_ENV ?? "") ? "throw" : "box";
  } catch {
    // Browsers have no `process`
    return "box";
  }
}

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

  list(fontNames: ReadonlySet<string>): MissingText[] {
    const { withoutGlyph, withoutRules, withoutFile } = this;
    const found: MissingText[] = [];

    if (withoutRules.size > 0) {
      found.push({
        reason: "unsupported",
        text: [...withoutRules].join(""),
        message:
          `The writing system of ${listOf(withoutRules)} needs a plugin that shapes text: ` +
          "@kradat/plugin-harfbuzz" +
          (withoutFile.size > 0
            ? `. It cannot use ${[...withoutFile].join(", ")}, so add a font from a file as well`
            : ""),
      });
    }

    if (withoutGlyph.size > 0) {
      found.push({
        reason: "missing-glyph",
        text: [...withoutGlyph].join(""),
        message:
          `${[...fontNames].join(", ")} ${fontNames.size > 1 ? "have" : "has"} no glyph for ` +
          `${listOf(withoutGlyph)}. Add a font with them, as in font: [first, second]`,
      });
    }

    return found;
  }
}
