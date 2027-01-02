/** Finds the fonts for text that people type, which files only name (ISO 32000-1, 12.7.3.3). */

import type { DocumentContext } from "../document/context";
import { existingFont, findMissingLetters, Font, getStandardFont } from "../fonts/font";
import { type StandardFontName, standardFontName } from "../fonts/standard-14";
import type { PdfDict, PdfRef } from "../syntax/values";

/** Names that all programs know, also if the file does not list them */
export const USUAL_NAMES: Record<string, StandardFontName> = {
  Helv: "Helvetica",
  HeBo: "Helvetica-Bold",
  HeOb: "Helvetica-Oblique",
  HeBO: "Helvetica-BoldOblique",
  TiRo: "Times-Roman",
  TiBo: "Times-Bold",
  TiIt: "Times-Italic",
  TiBI: "Times-BoldItalic",
  Cour: "Courier",
  CoBo: "Courier-Bold",
  CoOb: "Courier-Oblique",
  CoBO: "Courier-BoldOblique",
  Symb: "Symbol",
  ZaDb: "ZapfDingbats",
};

/** The short name of a font that all programs know, for `/DA`. Undefined for all others */
export function usualNameOf({ name }: Font): string | undefined {
  const standard = standardFontName(name);

  return Object.keys(USUAL_NAMES).find(short => USUAL_NAMES[short] === standard);
}

/** The fonts of files, by their dictionaries. Undefined for those that cannot write */
const known = new WeakMap<PdfDict, { font: Font | undefined }>();

/** Remember a font that is not complete in the file yet, so that nobody reads it before that. */
export function rememberFont(dict: PdfDict, font: Font): void {
  known.set(dict, { font });
}

/**
 * The font that a name in `/DA` stands for.
 *
 * @param holders What can list it: resources, or a drawing that has some. The first one counts
 */
export function fontNamed(
  name: string | undefined,
  holders: ReadonlyArray<PdfDict | undefined>,
  context: DocumentContext,
): Font | undefined {
  if (name === undefined) {
    return undefined;
  }

  for (const holder of holders) {
    const fonts = fontsOf(holder);
    const dict = fonts?.dict(name);
    const font = dict && fontOf(dict, fonts?.ref(name), context);

    if (font) {
      return font;
    }
  }

  const usual = Object.hasOwn(USUAL_NAMES, name) ? USUAL_NAMES[name] : standardFontName(name);

  return usual && getStandardFont(usual);
}

/** The fonts that a drawing or a form lists, by their names there */
const fontsOf = (holder: PdfDict | undefined): PdfDict | undefined =>
  (holder?.dict("Font") ? holder : holder?.dict("Resources"))?.dict("Font");

/** A font of a drawing that has all letters of a text. */
export function fontFor(
  text: string,
  drawing: PdfDict,
  context: DocumentContext,
): Font | undefined {
  const fonts = fontsOf(drawing);

  for (const [name] of fonts?.entries() ?? []) {
    const dict = fonts?.dict(name);
    const font = dict && fontOf(dict, fonts?.ref(name), context);

    if (font && canWrite([font], text)) {
      return font;
    }
  }

  return undefined;
}

function fontOf(
  dict: PdfDict,
  ref: PdfRef | undefined,
  { objects }: DocumentContext,
): Font | undefined {
  let found = known.get(dict);

  if (!found) {
    found = { font: existingFont(ref ?? objects.refOf(dict) ?? objects.add(dict)) };
    known.set(dict, found);
  }

  return found.font;
}

/** Whether fonts have all letters of a text, each at least in one of them. */
export const canWrite = (fonts: readonly Font[], text: string): boolean =>
  fonts.length > 0 &&
  Array.from(text).every(char => fonts.some(font => findMissingLetters(font, char).length === 0));

/** The fonts for a text: those that it should have, then others for what these do not have. */
export function chooseFonts(
  text: string,
  own: readonly Font[],
  others: readonly Font[],
): readonly Font[] {
  if (canWrite(own, text)) {
    return own;
  }

  const [first] = own;
  const similar = getStandardFont((first && standardFontName(first.name)) ?? "Helvetica");
  // A font with only some of its letters would stand out in the middle of a word
  const complete = own.filter(
    font => font.bytes !== undefined || findMissingLetters(font, "AEaeno09").length === 0,
  );

  return [...complete, ...others, similar];
}
