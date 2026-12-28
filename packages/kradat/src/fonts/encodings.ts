/**
 * Encodings of simple fonts: which glyph each of the 256 codes stands for
 * (ISO 32000-1, 9.6.6 and Annex D).
 */

import { deref, PdfDict, PdfName, type PdfValue } from "../syntax/values";
import { DINGBATS_ENCODING, STANDARD_ENCODING, SYMBOL_ENCODING } from "./adobe-data.generated";
import { nameOfChar, readNames } from "./glyph-names";

/** Glyph names by code */
export type Encoding = ReadonlyArray<string | undefined>;

/** Characters from 0x80 on. A space stands for a code without a character. */
const WIN_ANSI =
  "€ ‚ƒ„…†‡ˆ‰Š‹Œ Ž  ‘’“”•–—˜™š›œ žŸ" +
  "\u00a0¡¢£¤¥¦§¨©ª«¬\u00ad®¯°±²³´µ¶·¸¹º»¼½¾¿" +
  "ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖ×ØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõö÷øùúûüýþÿ";

/**
 * With the mathematical characters that Mac OS has and the PDF specification leaves out.
 * Glyph names have the signs for ohm and increment instead of the Greek letters.
 */
const MAC_ROMAN =
  "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü" +
  "†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªº\u2126æø" +
  "¿¡¬√ƒ≈\u2206«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄¤‹›ﬁﬂ" +
  "‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ ÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";

function fromChars(upperHalf: string): Encoding {
  const names: Array<string | undefined> = Array.from({ length: 256 });

  for (let code = 0x20; code < 0x7f; code++) {
    names[code] = nameOfChar(code);
  }

  for (let i = 0; i < upperHalf.length; i++) {
    if (upperHalf[i] !== " ") {
      names[0x80 + i] = nameOfChar(upperHalf.charCodeAt(i));
    }
  }

  return names;
}

function fromNames(list: string): Encoding {
  const names: Array<string | undefined> = Array.from({ length: 256 });

  for (const [code, [name]] of readNames(list)) {
    if (code < 256) {
      names[code] = name;
    }
  }

  return names;
}

const MAKERS = {
  StandardEncoding: () => fromNames(STANDARD_ENCODING),
  WinAnsiEncoding: () => {
    const names = [...fromChars(WIN_ANSI)];

    // Annex D.2: these codes are for another look of the same glyph
    names[0xa0] = "space";
    names[0xad] = "hyphen";

    // Codes without a glyph show a bullet
    return names.map((name, code) => name ?? (code > 0x7e ? "bullet" : undefined));
  },
  MacRomanEncoding: () => {
    const names = [...fromChars(MAC_ROMAN)];

    names[0xca] = "space";

    return names;
  },
  Symbol: () => fromNames(SYMBOL_ENCODING),
  ZapfDingbats: () => fromNames(DINGBATS_ENCODING),
};

/** Glyphs of the standard order for TrueType fonts that are not in the encoding of Mac OS */
const MORE_MAC_GLYPHS =
  "Lslash lslash Scaron scaron Zcaron zcaron brokenbar Eth eth Yacute yacute Thorn thorn minus " +
  "multiply onesuperior twosuperior threesuperior onehalf onequarter threequarters franc Gbreve " +
  "gbreve Idotaccent Scedilla scedilla Cacute cacute Ccaron ccaron dcroat";

/** The names of glyphs that fonts share, by their number in the "post" table. */
export function macGlyphOrder(): string[] {
  const names = [...namedEncoding("MacRomanEncoding")];

  names[0xca] = "nonbreakingspace";
  names[0xf0] = "apple";
  // The code of the delete key
  names.splice(0x7f, 1);

  return [
    ".notdef",
    ".null",
    "nonmarkingreturn",
    ...names.slice(0x20).map(name => name ?? ".notdef"),
    ...MORE_MAC_GLYPHS.split(" "),
  ];
}

export type EncodingName = keyof typeof MAKERS;

const encodings = new Map<EncodingName, Encoding>();

export function namedEncoding(name: EncodingName): Encoding {
  let encoding = encodings.get(name);

  if (!encoding) {
    encoding = MAKERS[name]();
    encodings.set(name, encoding);
  }

  return encoding;
}

const isEncodingName = (name: string | undefined): name is EncodingName =>
  name !== undefined && Object.hasOwn(MAKERS, name);

/**
 * The `/Encoding` of a simple font.
 *
 * @param builtIn What the codes mean without it: the encoding of the font program
 */
export function readEncoding(
  value: PdfValue | undefined,
  builtIn: Encoding,
): { encoding: Encoding; named?: EncodingName; differences: ReadonlyMap<number, string> } {
  const target = deref(value);
  const differences = new Map<number, string>();
  const name =
    target instanceof PdfName
      ? target.text
      : target instanceof PdfDict
        ? target.name("BaseEncoding")
        : undefined;
  const named = isEncodingName(name) ? name : undefined;
  const encoding = named ? namedEncoding(named) : builtIn;

  if (target instanceof PdfDict) {
    let code = 0;

    for (const raw of target.array("Differences") ?? []) {
      const item = deref(raw);

      if (typeof item === "number") {
        code = item;
      } else if (item instanceof PdfName) {
        differences.set(code++, item.text);
      }
    }
  }

  return {
    encoding: differences.size
      ? Array.from({ length: 256 }, (_, code) => differences.get(code) ?? encoding[code])
      : encoding,
    named,
    differences,
  };
}
