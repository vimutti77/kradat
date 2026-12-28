/**
 * The 14 fonts that every PDF viewer has, so a file does not have to contain them
 * (ISO 32000-1, 9.6.2.2).
 */

import { DINGBATS_ENCODING, LATIN_GLYPHS, SYMBOL_ENCODING, WIDTHS } from "./adobe-data.generated";
import { type EncodingName } from "./encodings";
import { readNames } from "./glyph-names";
import type { FontMetrics } from "./metrics";

type Values = [
  ascent: number,
  descent: number,
  capHeight: number,
  xHeight: number,
  stemV: number,
  italicAngle: number,
  bbox: FontMetrics["bbox"],
];

/** From Adobe's metrics files. Symbol and ZapfDingbats have only the box and the stem there. */
const FONTS = {
  Courier: [629, -157, 562, 426, 51, 0, [-23, -250, 715, 805]],
  "Courier-Bold": [629, -157, 562, 439, 106, 0, [-113, -250, 749, 801]],
  "Courier-Oblique": [629, -157, 562, 426, 51, -12, [-27, -250, 849, 805]],
  "Courier-BoldOblique": [629, -157, 562, 439, 106, -12, [-57, -250, 869, 801]],
  Helvetica: [718, -207, 718, 523, 88, 0, [-166, -225, 1000, 931]],
  "Helvetica-Bold": [718, -207, 718, 532, 140, 0, [-170, -228, 1003, 962]],
  "Helvetica-Oblique": [718, -207, 718, 523, 88, -12, [-170, -225, 1116, 931]],
  "Helvetica-BoldOblique": [718, -207, 718, 532, 140, -12, [-174, -228, 1114, 962]],
  "Times-Roman": [683, -217, 662, 450, 84, 0, [-168, -218, 1000, 898]],
  "Times-Bold": [683, -217, 676, 461, 139, 0, [-168, -218, 1000, 935]],
  "Times-Italic": [683, -217, 653, 441, 76, -15.5, [-169, -217, 1010, 883]],
  "Times-BoldItalic": [683, -217, 669, 462, 121, -15, [-200, -218, 996, 921]],
  Symbol: [1010, -293, 673, 450, 85, 0, [-180, -293, 1090, 1010]],
  ZapfDingbats: [820, -143, 692, 450, 90, 0, [-1, -143, 981, 820]],
} satisfies Record<string, Values>;

export type StandardFontName = keyof typeof FONTS;

export interface StandardFont {
  name: StandardFontName;
  metrics: FontMetrics;
  /** The encoding the font has when a file names none */
  encoding: EncodingName;
  /** Width of a glyph, or undefined if the font does not have it */
  width(glyphName: string): number | undefined;
}

/** Names that other programs use for the same fonts */
const FAMILIES: Record<string, "Courier" | "Helvetica" | "Times"> = {
  arial: "Helvetica",
  arialmt: "Helvetica",
  courier: "Courier",
  couriernew: "Courier",
  couriernewps: "Courier",
  couriernewpsmt: "Courier",
  helvetica: "Helvetica",
  times: "Times",
  timesnewroman: "Times",
  timesnewromanps: "Times",
  timesnewromanpsmt: "Times",
};

const STYLES: Record<string, { bold: boolean; italic: boolean }> = {
  "": { bold: false, italic: false },
  roman: { bold: false, italic: false },
  regular: { bold: false, italic: false },
  normal: { bold: false, italic: false },
  bold: { bold: true, italic: false },
  italic: { bold: false, italic: true },
  oblique: { bold: false, italic: true },
  bolditalic: { bold: true, italic: true },
  boldoblique: { bold: true, italic: true },
};

const isStandardName = (name: string): name is StandardFontName => Object.hasOwn(FONTS, name);

/**
 * The standard font that a `/BaseFont` names, also in the way of other programs, such as
 * `ArialMT` or `TimesNewRomanPS-BoldMT`.
 */
export function standardFontName(baseFont: string): StandardFontName | undefined {
  // Fonts that are in the file in part have a name such as ABCDEF+Helvetica
  const name = baseFont.replace(/^[A-Z]{6}\+/, "");

  if (isStandardName(name)) {
    return name;
  }

  const [family, style = ""] = name.toLowerCase().replaceAll(" ", "").split(/[-,]/);
  const found = Object.hasOwn(FAMILIES, family) ? FAMILIES[family] : undefined;
  const variant = style.replace(/mt$/, "");

  if (!found || !Object.hasOwn(STYLES, variant)) {
    return undefined;
  }

  const { bold, italic } = STYLES[variant];
  const slanted = found === "Times" ? "Italic" : "Oblique";
  const suffix = `${bold ? "Bold" : ""}${italic ? slanted : ""}` || (found === "Times" && "Roman");
  const full = suffix ? `${found}-${suffix}` : found;

  return isStandardName(full) ? full : undefined;
}

const fonts = new Map<StandardFontName, StandardFont>();

export function standardFont(name: StandardFontName): StandardFont {
  let font = fonts.get(name);

  if (!font) {
    font = makeFont(name);
    fonts.set(name, font);
  }

  return font;
}

function makeFont(name: StandardFontName): StandardFont {
  const [ascent, descent, capHeight, xHeight, stemV, italicAngle, bbox] = FONTS[name];
  const widths = readWidths(name);

  return {
    name,
    metrics: {
      ascent,
      descent,
      lineGap: 0,
      capHeight,
      xHeight,
      bbox,
      italicAngle,
      stemV,
      fixedPitch: name.startsWith("Courier"),
    },
    encoding: name === "Symbol" || name === "ZapfDingbats" ? name : "StandardEncoding",
    width: glyphName => widths.get(glyphName),
  };
}

function readWidths(name: StandardFontName): Map<string, number> {
  if (name.startsWith("Courier")) {
    return new Map(LATIN_GLYPHS.split(" ").map(glyph => [glyph, 600]));
  }

  const upright = name.replace("-BoldOblique", "-Bold").replace("-Oblique", "");
  const widths = new Map(Object.entries(WIDTHS)).get(upright) ?? "";
  const glyphs =
    name === "Symbol" || name === "ZapfDingbats"
      ? [...readNames(name === "Symbol" ? SYMBOL_ENCODING : DINGBATS_ENCODING)].map(
          ([, [first]]) => first,
        )
      : LATIN_GLYPHS.split(" ");

  return new Map(
    glyphs.map((glyph, i) => [glyph, Number.parseInt(widths.slice(i * 2, i * 2 + 2), 36)]),
  );
}
