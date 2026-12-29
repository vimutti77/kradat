/** Fonts that number their glyphs instead of naming them. Many of them mean characters by it. */

import { type Encoding, namedEncoding } from "./encodings";
import { textOfName } from "./glyph-names";
import { readRuns, type Runs } from "./runs";

interface Numbered {
  code: number;
  name: string;
}

/** Such as "g65" and "C0065" */
const DECIMAL = /^[A-Za-z]{1,3}(\d{1,5})$/;
/** Such as "G4B" */
const HEXADECIMAL = /^[A-Za-z]([\dA-Fa-f]{2})$/;

const numberOf = (name: string, form: RegExp): number =>
  Number.parseInt(form.exec(name)?.[1] ?? "", form === DECIMAL ? 10 : 16);

/** Whether the numbers are only right in hexadecimal: "C41" can be an A or a parenthesis. */
function isHexadecimal(names: readonly Numbered[]): boolean {
  const areCodes = (form: RegExp): boolean =>
    names.every(({ code, name }) => numberOf(name, form) === code);

  return (
    names.every(({ name }) => HEXADECIMAL.test(name)) &&
    (names.some(({ name }) => !DECIMAL.test(name)) || (areCodes(HEXADECIMAL) && !areCodes(DECIMAL)))
  );
}

/** The encodings of fonts for text in TeX. Letters and most other signs are the same as in ASCII */
const TEX: Runs = [
  [
    33,
    "!”#$%&’()*+,-./0123456789:;¡=¿?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[“]ˆ˙‘abcdefghijklmnopqrstuvwxyz",
  ],
  [123, "–—˝˜¨"],
  [0, "ΓΔΘΛΞΠΣΥΦΨΩ"],
  [11, ["ff", "fi", "fl", "ffi", "ffl"]],
  [16, "ıȷ`´ˇ˘¯˚¸ßæœøÆŒØ"],
];

/** "T1", which has the letters of most of Europe */
const TEX_EUROPE: Runs = [
  [0, "`´ˆ˜¨˝˚ˇ˘¯˙¸˛‚‹›“”„«»–—"],
  [25, "ıȷ"],
  [27, ["ff", "fi", "fl", "ffi", "ffl"]],
  [
    32,
    '␣!"#$%&’()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_‘abcdefghijklmnopqrstuvwxyz',
  ],
  [123, "{|}~-"],
  [128, "ĂĄĆČĎĚĘĞĹĽŁŃŇŊŐŔŘŚŠŞŤŢŰŮŸŹŽŻĲİđ§ăąćčďěęğĺľłńňŋőŕřśšşťţűůÿźžżĳ¡¿£"],
  [192, "ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖŒØÙÚÛÜÝÞẞàáâãäåæçèéêëìíîïðñòóôõöœøùúûüýþß"],
];

/**
 * What the codes mean in a font of TeX that is made of small pictures. Nothing in the file tells
 * its encoding, but the codes that a text needs do.
 */
function readTexCodes(codes: ReadonlySet<number>): ReadonlyMap<number, string> {
  const has = (first: number, last: number): boolean =>
    [...codes].some(code => code >= first && code <= last);

  // The others end before
  if (has(128, 255)) {
    return readRuns(TEX_EUROPE);
  }

  // Ligatures are at 11 or at 27, and most texts have one
  const texts = readRuns(has(27, 31) && !has(11, 15) ? TEX_EUROPE : TEX);

  if (!has(97, 122) || !(has(40, 41) || has(44, 57))) {
    // Without small letters, digits or punctuation, it can be a font for formulas. Those have
    // only the letters where others have them
    return new Map([...texts].filter(([, text]) => /^[A-Za-z]$/.test(text)));
  }

  return texts;
}

/**
 * The texts of codes whose glyphs have names with a number.
 *
 * @param isType3 The glyphs are in the PDF file, by any names it likes (ISO 32000-1, 9.6.5)
 */
export function textsOfNumbers(
  encoding: Encoding,
  isType3: boolean,
): (code: number) => string | undefined {
  const names = encoding.flatMap((name, code): Numbered[] =>
    // "a1" and the like are also the names of dingbats
    name !== undefined && /\d|^[A-Z]{3}$/i.test(name) && textOfName(name, !isType3) === undefined
      ? [{ code, name }]
      : [],
  );

  if (isType3 && names.length > 0 && names.every(({ code, name }) => name === `a${code}`)) {
    const texts = readTexCodes(new Set(names.map(({ code }) => code)));

    return code => texts.get(code);
  }

  const form = isHexadecimal(names) ? HEXADECIMAL : DECIMAL;
  const numbers = new Map(names.map(({ code, name }) => [code, numberOf(name, form)]));

  // Small numbers count the glyphs of the font instead
  if ([...numbers.values()].some(number => number < 32)) {
    return () => undefined;
  }

  return code => {
    const name = namedEncoding("WinAnsiEncoding")[numbers.get(code) ?? -1];

    return name === undefined ? undefined : textOfName(name);
  };
}
