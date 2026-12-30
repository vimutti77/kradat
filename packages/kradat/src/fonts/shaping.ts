/** Turns text into the glyphs of a font. */

import { mirrorOf, type TextDirection } from "./bidi";
import type { FontFile } from "./font-file";

/** A glyph with its position. All measures are in thousandths of the font size. */
export interface ShapedGlyph {
  /** The number of the glyph in the font file */
  glyph: number;
  /**
   * The part of the text that the glyph stands for. The texts of all glyphs together are the text
   * that was shaped. For right-to-left text, they run from the last glyph to the first. Empty for a
   * glyph that only adds to another one
   */
  text: string;
  /** The advance width: how far the next glyph is from this one */
  advance: number;
  /** How far the glyph moves to the right from its usual position. Defaults to 0 */
  x?: number;
  /** How far the glyph moves up from its usual position. Defaults to 0 */
  y?: number;
}

/**
 * The OpenType features of a font to turn on or off, by their four letters, such as `{ tnum: true
 * }` for digits of the same width. https://learn.microsoft.com/typography/opentype/spec/featurelist
 */
export type FontFeatures = Readonly<Record<string, boolean | undefined>>;

/** The letters that are next to a text, and joined to it. Empty if there are none */
export interface TextAround {
  /** The letters before the text */
  before: string;
  /** The letters after the text */
  after: string;
}

/** Turns text into glyphs, by the rules of a writing system */
export interface TextShaper {
  /**
   * Shape text that runs in one direction. Return the glyphs in the order that they are drawn,
   * which is always from left to right. If the text is `rtl`, use the mirrored glyphs for brackets.
   *
   * @param around Letters of the same word that have another look, or are on another line. They
   * change the look of the letters that are joined to them, but get no glyphs here
   */
  shape(
    text: string,
    features: FontFeatures,
    direction: TextDirection,
    around: TextAround,
  ): ShapedGlyph[];
}

/** Characters that look the same as another one, which more fonts have */
const SAME_LOOK: ReadonlyArray<readonly [codePoints: number[], others: number[]]> = [
  // Spaces of all kinds
  [
    [
      ...[0x00a0, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009],
      ...[0x200a, 0x202f, 0x205f, 0x3000],
    ],
    [0x20],
  ],
  // Hyphens
  [[0x00ad, 0x2010, 0x2011], [0x2d]],
  [[0x2212], [0x2013, 0x2d]],
  // Greek letters and the signs that are made of them
  [[0x2126], [0x03a9]],
  [[0x03a9], [0x2126]],
  [[0x2206], [0x0394]],
  [[0x0394], [0x2206]],
  [[0x00b5], [0x03bc]],
  [[0x03bc], [0x00b5]],
  [[0x2219, 0x22c5], [0x00b7]],
  [[0x2215], [0x2044, 0x2f]],
  // With a comma below, for Romanian. Older fonts call it a cedilla
  [[0x0218], [0x015e]],
  [[0x0219], [0x015f]],
  [[0x021a], [0x0162]],
  [[0x021b], [0x0163]],
];

const others = new Map(
  SAME_LOOK.flatMap(([codePoints, others]) => codePoints.map(codePoint => [codePoint, others])),
);

/**
 * The glyph for a character, or for one that looks the same. 0 if the font has none.
 *
 * @param direction Brackets open to the other side in text from right to left
 */
export function glyphFor(file: FontFile, codePoint: number, direction?: TextDirection): number {
  const mirrored = direction === "rtl" ? mirrorOf(codePoint) : undefined;
  const glyph = (mirrored === undefined ? 0 : file.glyphOf(mirrored)) || file.glyphOf(codePoint);

  if (glyph) {
    return glyph;
  }

  for (const other of others.get(codePoint) ?? []) {
    const found = file.glyphOf(other);

    if (found) {
      return found;
    }
  }

  return 0;
}

/** Characters that only tell how to treat the ones around them, and have no look of their own */
export const isInvisible = (char: string): boolean =>
  /^[\p{Default_Ignorable_Code_Point}\p{Cc}]$/u.test(char);

/**
 * Writing systems with rules that no font can tell: letters are joined, or are written in another
 * order than they are spoken
 */
export const NEEDS_PLUGIN = new RegExp(
  // Their digits have no rules, and people write them next to other letters
  `(?=[\\p{L}\\p{M}])[${[
    ...["Arabic", "Syriac", "Thaana", "Nko", "Mandaic", "Adlam", "Hanifi_Rohingya", "Mongolian"],
    ...["Phags_Pa", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu"],
    ...["Kannada", "Malayalam", "Sinhala", "Meetei_Mayek", "Chakma", "Lepcha", "Limbu", "Tibetan"],
    ...["Saurashtra", "Syloti_Nagri", "Khmer", "Myanmar", "Tai_Tham", "Tai_Viet", "Cham"],
    ...["Javanese", "Balinese", "Sundanese", "Buginese", "Batak", "Rejang", "Kayah_Li"],
    ...["Tagalog", "Hanunoo", "Buhid", "Tagbanwa"],
  ]
    .map(name => `\\p{Script=${name}}`)
    .join("")}]`,
  "u",
);

/** Whether a letter would be wrong if only the glyph for it was drawn */
export const needsPlugin = (char: string): boolean => NEEDS_PLUGIN.test(char);

/**
 * How far a letter goes that a font without a glyph for this has no width for. Many viewers show it
 * all the same, with a font of their own.
 */
export const widthWithoutGlyph = (char: string): number =>
  // Vowels and tone marks go above or below the letter in front of them
  /^\p{Mn}/u.test(char) ? 0 : FULL_WIDTH.test(char) ? 1000 : /^\p{Lu}/u.test(char) ? 750 : 600;

const FULL_WIDTH =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}]/u;

/** One glyph for each character. This is all that most writing systems need. */
export function shapeSimply(
  file: FontFile,
  text: string,
  direction: TextDirection = "ltr",
): ShapedGlyph[] {
  const glyphs: ShapedGlyph[] = [];

  for (const char of text) {
    // Fonts can have a glyph for them, such as a hyphen for U+00AD
    if (!isInvisible(char)) {
      const glyph = glyphFor(file, char.codePointAt(0)!, direction);

      const advance = file.width(glyph) || (glyph === 0 ? widthWithoutGlyph(char) : 0);

      glyphs.push({ glyph, text: char, advance });
    }
  }

  return direction === "rtl" ? glyphs.reverse() : glyphs;
}
