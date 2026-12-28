/** Turns text into the glyphs of a font. */

import type { FontFile } from "./font-file";

/** A glyph with its place. All measures are in thousandths of the font size. */
export interface ShapedGlyph {
  /** Its number in the font file */
  glyph: number;
  /**
   * The part of the text it stands for. The texts of all glyphs together are the text that was
   * shaped. Empty for a glyph that only adds to the one before it
   */
  text: string;
  /** How far it moves the text on */
  advance: number;
  /** How far it is moved from its usual place: to the right, and up */
  x?: number;
  y?: number;
}

/**
 * Features of a font to turn on or off, by their four letters, such as `{ tnum: true }` for
 * digits of the same width.
 * https://learn.microsoft.com/typography/opentype/spec/featurelist
 */
export type FontFeatures = Readonly<Record<string, boolean | undefined>>;

/** Turns a piece of text into glyphs, by the rules of a writing system. */
export interface TextShaper {
  shape(text: string, features: FontFeatures): ShapedGlyph[];
}

/** Characters that look the same as another one, which more fonts have */
const SAME_LOOK: ReadonlyArray<readonly [codePoints: number[], others: number[]]> = [
  // Spaces of all kinds
  [
    [0x00a0, 0x2000, 0x2002, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x202f, 0x3000],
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

/** The glyph for a character, or for one that looks the same. 0 if the font has none. */
export function glyphFor(file: FontFile, codePoint: number): number {
  const glyph = file.glyphOf(codePoint);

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

/** One glyph for each character. This is all that most writing systems need. */
export function shapeSimply(file: FontFile, text: string): ShapedGlyph[] {
  const glyphs: ShapedGlyph[] = [];

  for (const char of text) {
    // Fonts can have a glyph for them, such as a hyphen for U+00AD
    if (!isInvisible(char)) {
      const glyph = glyphFor(file, char.codePointAt(0)!);

      glyphs.push({ glyph, text: char, advance: file.width(glyph) });
    }
  }

  return glyphs;
}
