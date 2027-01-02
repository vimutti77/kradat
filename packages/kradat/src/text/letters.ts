/** What belongs together in text, and how people type it. */

// Both are asked several times for each letter of a page, and most letters are ASCII. So they look
// at the first character before they try a regular expression

/** Signs on or below a letter. The space without width is what kradat writes for parts of a letter */
export const isMark = (text: string): boolean =>
  // The first sign of Unicode
  text.charCodeAt(0) >= 0x300 && /^[\p{M}\u200b]+$/u.test(text);

/** Whether the next character is a part of the same picture, such as a child in a family */
export const isJoined = (text: string | undefined): boolean =>
  text !== undefined && text.endsWith("\u200d") && /\p{Extended_Pictographic}/u.test(text);

export function isBlank(text: string): boolean {
  const first = text.charCodeAt(0);

  return !(first > 0x20 && first < 0x7f) && /^\s*$/.test(text);
}

/** The text of some glyphs together. */
export function joinText(glyphs: ReadonlyArray<{ text: string }>): string {
  let text = "";

  for (const glyph of glyphs) {
    text += glyph.text;
  }

  return text;
}

/** Letters with their signs, which stay together. */
export function clustersOf<T extends { text: string }>(glyphs: readonly T[]): T[][] {
  const clusters: T[][] = [];

  for (const glyph of glyphs) {
    const last = clusters.at(-1);
    const first = glyph.text.charCodeAt(0);
    // The second half of the vowel "am" in Thai and Lao, which is drawn in two parts
    const isRest =
      (first === 0x0e32 || first === 0x0eb2) &&
      last?.some(({ text }) => /[\u0e4d\u0ecd]/.test(text));

    if (last && (isMark(glyph.text) || isRest || isJoined(last.at(-1)?.text))) {
      last.push(glyph);
    } else {
      clusters.push([glyph]);
    }
  }

  return clusters;
}

/** Bring text from a page to the form that people type. */
export function cleanText(text: string): string {
  // Nothing below changes ASCII. Most text is, and this is called for each letter
  if (/^[ -~]*$/.test(text)) {
    return text;
  }

  return (
    text
      .replace(/[\u200b\ufeff\0]/g, "")
      // Letters that are drawn as one, and the forms of Arabic letters
      .replace(/[\ufb00-\ufb06\ufb50-\ufdfb\ufe70-\ufefc]/g, form => form.normalize("NFKC").trim())
      .normalize("NFC")
      // "Am" is a ring and "aa", with the tone mark between them or before them
      .replace(/\u0e4d([\u0e48-\u0e4b]?)\u0e32/g, "$1\u0e33")
      .replace(/\u0ecd([\u0ec8-\u0ecb]?)\u0eb2/g, "$1\u0eb3")
  );
}
