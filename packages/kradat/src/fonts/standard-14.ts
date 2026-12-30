/**
 * The 14 fonts that every PDF viewer has, so a file does not have to contain them
 * (ISO 32000-1, 9.6.2.2).
 */

import { DINGBATS_ENCODING, LATIN_GLYPHS, SYMBOL_ENCODING, WIDTHS } from "./adobe-data.generated";
import { type Encoding, namedEncoding } from "./encodings";
import type { FontFile } from "./font-file";
import { GlyphIndex } from "./glyph-index";
import { readNames } from "./glyph-names";
import type { FileMetrics } from "./metrics";

type Values = [
  ascent: number,
  descent: number,
  capHeight: number,
  xHeight: number,
  stemV: number,
  italicAngle: number,
  bbox: FileMetrics["bbox"],
];

/** From one line to the next. The files do not say it, but fonts with the same letters do */
const LINE_HEIGHT = 1150;

/** From Adobe's metrics files. Symbol and ZapfDingbats have only the box and the stem there. */
export const FONTS = {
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

/** The names of the 14 standard fonts, which every PDF viewer has. They need no font file. */
export type StandardFontName = keyof typeof FONTS;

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

const isPictures = (name: StandardFontName): name is "Symbol" | "ZapfDingbats" =>
  name === "Symbol" || name === "ZapfDingbats";

const fonts = new Map<StandardFontName, StandardFont>();

export function standardFont(name: StandardFontName): StandardFont {
  let font = fonts.get(name);

  if (!font) {
    font = new StandardFont(name);
    fonts.set(name, font);
  }

  return font;
}

/** A standard font. Its glyphs are numbered in the order of Adobe's metrics files, from 1 on. */
export class StandardFont implements FontFile {
  readonly metrics: FileMetrics;
  readonly encoding: Encoding;
  readonly glyphs: GlyphIndex;
  /** By glyph */
  private readonly widths: number[];

  constructor(readonly name: StandardFontName) {
    const [ascent, descent, capHeight, xHeight, stemV, italicAngle, bbox] = FONTS[name];
    const fixedPitch = name.startsWith("Courier");
    const names = isPictures(name)
      ? Array.from(
          readNames(name === "Symbol" ? SYMBOL_ENCODING : DINGBATS_ENCODING),
          item => item[1][0],
        )
      : LATIN_GLYPHS.split(" ");

    this.metrics = {
      ascent,
      descent,
      lineGap: Math.max(0, LINE_HEIGHT - ascent + descent),
      capHeight,
      xHeight,
      bbox,
      italicAngle,
      stemV,
      fixedPitch,
    };
    this.encoding = namedEncoding(isPictures(name) ? name : "StandardEncoding");
    this.glyphs = new GlyphIndex([undefined, ...names], name === "ZapfDingbats");
    this.widths = fixedPitch ? [600, ...names.map(() => 600)] : [0, ...readWidths(name)];
  }

  get glyphCount(): number {
    return this.widths.length;
  }

  glyphOf(codePoint: number): number {
    return this.glyphs.of(codePoint);
  }

  glyphNamed(name: string): number {
    return this.glyphs.named(name);
  }

  textOf(glyph: number): string | undefined {
    return this.glyphs.textOf(glyph);
  }

  width(glyph: number): number {
    return this.widths[glyph] ?? 0;
  }
}

function readWidths(name: StandardFontName): number[] {
  // Slanting a font does not change its widths. Only the italic Times is a font of its own
  const upright = name.replace("-BoldOblique", "-Bold").replace("-Oblique", "");
  const widths = new Map(Object.entries(WIDTHS)).get(upright) ?? "";

  return (widths.match(/../g) ?? []).map(digits => Number.parseInt(digits, 36));
}
