/**
 * Thai in fonts from before OpenType. They have several forms of the signs around a letter, as
 * characters for private use, and programs had to choose one: Windows and Mac OS had each
 * their own codes for them.
 */

import type { FontFile } from "./font-file";

/** The usual form, and other ones for Windows and for Mac OS */
type Forms = Readonly<Record<number, readonly [windows: number, mac: number]>>;

/** For letters with a stroke in the upper right corner, where the signs would be */
const LEFT: Forms = {
  0x0e31: [0xf710, 0xf884],
  0x0e34: [0xf701, 0xf885],
  0x0e35: [0xf702, 0xf886],
  0x0e36: [0xf703, 0xf887],
  0x0e37: [0xf704, 0xf888],
  0x0e47: [0xf712, 0xf889],
  0x0e48: [0xf713, 0xf88a],
  0x0e49: [0xf714, 0xf88d],
  0x0e4a: [0xf715, 0xf890],
  0x0e4b: [0xf716, 0xf893],
  0x0e4c: [0xf717, 0xf896],
  0x0e4d: [0xf711, 0xf899],
};

/** For tone marks that have no vowel below them */
const LOW: Forms = {
  0x0e48: [0xf70a, 0xf88b],
  0x0e49: [0xf70b, 0xf88e],
  0x0e4a: [0xf70c, 0xf891],
  0x0e4b: [0xf70d, 0xf894],
  0x0e4c: [0xf70e, 0xf897],
};

const LOW_LEFT: Forms = {
  0x0e48: [0xf705, 0xf88c],
  0x0e49: [0xf706, 0xf88f],
  0x0e4a: [0xf707, 0xf892],
  0x0e4b: [0xf708, 0xf895],
  0x0e4c: [0xf709, 0xf898],
};

/** For vowels below letters that go down there themselves */
const LOWER: Forms = {
  0x0e38: [0xf718, 0xf89b],
  0x0e39: [0xf719, 0xf89c],
  0x0e3a: [0xf71a, 0xf89d],
};

/** Letters that lose their lower part when a vowel comes there */
const WITHOUT_TAIL: Forms = {
  0x0e0d: [0xf70f, 0xf89a],
  0x0e10: [0xf700, 0xf89e],
};

const TALL = new Set([0x0e1b, 0x0e1d, 0x0e1f]);
const DEEP = new Set([0x0e0e, 0x0e0f, 0x0e24, 0x0e26]);

const isTone = (codePoint: number): boolean => codePoint >= 0x0e48 && codePoint <= 0x0e4c;
const isAbove = (codePoint: number): boolean => codePoint in LEFT;

const USUAL = new Map(
  [LEFT, LOW, LOW_LEFT, LOWER, WITHOUT_TAIL].flatMap(forms =>
    Object.entries(forms).flatMap(([usual, others]) =>
      others.map(other => [String.fromCodePoint(other), String.fromCodePoint(Number(usual))]),
    ),
  ) as Array<[string, string]>,
);

/** The usual character for one of the other forms. */
export const usualThai = (char: string): string => USUAL.get(char) ?? char;

/** Whether the font has other forms of the Thai signs. */
export const hasOldForms = (font: FontFile): boolean =>
  font.glyphOf(0xf70a) !== 0 || font.glyphOf(0xf88b) !== 0;

/** Put the forms in the place of the letters and signs, where the font has them. */
export function useOldForms(font: FontFile, letters: Array<{ codePoint: number }>): void {
  const change = (item: { codePoint: number }, forms: Forms): void => {
    const form = forms[item.codePoint]?.find(codePoint => font.glyphOf(codePoint) !== 0);

    item.codePoint = form ?? item.codePoint;
  };

  let base: { codePoint: number } | undefined;
  let isTall = false;
  let isDeep = false;
  let hasVowel = false;

  for (const letter of letters) {
    const { codePoint } = letter;

    if (codePoint in LOWER) {
      if (isDeep) {
        change(letter, LOWER);
      } else if (base) {
        change(base, WITHOUT_TAIL);
      }
    } else if (isTone(codePoint) && !hasVowel) {
      change(letter, isTall ? LOW_LEFT : LOW);
    } else if (isAbove(codePoint)) {
      hasVowel = true;

      if (isTall) {
        change(letter, LEFT);
      }
    } else {
      base = letter;
      isTall = TALL.has(codePoint);
      isDeep = DEEP.has(codePoint);
      hasVowel = false;
    }
  }
}
