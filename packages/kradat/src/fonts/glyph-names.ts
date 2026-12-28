/** What the names of glyphs stand for (Adobe Glyph List). */

import { DINGBAT_NAMES, GLYPH_NAMES, GLYPH_SEQUENCES } from "./adobe-data.generated";

/** Read a list of names, as described in `adobe-data.generated.ts`. */
export function* readNames(list: string): Generator<[code: number, names: string[]]> {
  let code = 0;

  for (const token of list.split(" ")) {
    if (token.startsWith("0")) {
      code = Number.parseInt(token, 16);
    } else {
      yield [code++, token.split(",")];
    }
  }
}

const once = <T>(make: () => T): (() => T) => {
  let value: T | undefined;

  return () => (value ??= make());
};

function textByName(list: string, sequences = ""): Map<string, string> {
  const texts = new Map<string, string>();

  for (const [code, names] of readNames(list)) {
    for (const name of names) {
      texts.set(name, String.fromCodePoint(code));
    }
  }

  for (const sequence of sequences ? sequences.split(",") : []) {
    const [name, ...codes] = sequence.split(" ");

    texts.set(name, String.fromCodePoint(...codes.map(code => Number.parseInt(code, 16))));
  }

  return texts;
}

const glyphTexts = once(() => textByName(GLYPH_NAMES, GLYPH_SEQUENCES));
const dingbatTexts = once(() => textByName(DINGBAT_NAMES));

const namesByCode = once(() => {
  const names = new Map<number, string>();

  for (const [code, [first]] of readNames(GLYPH_NAMES)) {
    names.set(code, first);
  }

  return names;
});

/** The usual glyph name of a character. */
export const nameOfChar = (codePoint: number): string =>
  namesByCode().get(codePoint) ??
  (codePoint > 0xffff
    ? `u${codePoint.toString(16).toUpperCase()}`
    : `uni${codePoint.toString(16).toUpperCase().padStart(4, "0")}`);

/**
 * The text a glyph name stands for, or undefined if the name says nothing about it.
 *
 * Follows https://github.com/adobe-type-tools/agl-specification, and knows a few more
 * kinds of names that fonts in PDF files have.
 */
export function textOfName(name: string, dingbats = false): string | undefined {
  // The part behind the first dot only tells variants of a glyph apart
  const base = name.split(".", 1)[0];

  if (!base) {
    return undefined;
  }

  const known = (dingbats ? dingbatTexts().get(base) : undefined) ?? glyphTexts().get(base);

  if (known !== undefined) {
    return known;
  }

  // A ligature: the names of its parts
  if (base.includes("_")) {
    const parts = base.split("_").map(part => textOfName(part, dingbats));

    return parts.every(part => part !== undefined) ? parts.join("") : undefined;
  }

  const units = /^uni((?:[\dA-F]{4})+)$/i.exec(base);

  if (units) {
    const codes = units[1].match(/.{4}/g)!.map(code => Number.parseInt(code, 16));

    return checked(String.fromCharCode(...codes));
  }

  const point = /^u([\dA-F]{4,6})$/i.exec(base);

  if (point) {
    const code = Number.parseInt(point[1], 16);

    return code <= 0x10ffff ? checked(String.fromCodePoint(code)) : undefined;
  }

  return undefined;
}

const checked = (text: string): string | undefined =>
  /\p{Surrogate}/u.test(text) ? undefined : text;
