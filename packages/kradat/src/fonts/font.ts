import type { FontChoice } from "../graphics/text-layout";
import { plainBytes } from "../syntax/bytes";
import { needWord, PdfError, type Reporter, reportValue, wordOf } from "../syntax/errors";
import { optionsOf, reporterOf, textFrom } from "../syntax/options";
import { PdfDict, type PdfRef } from "../syntax/values";
import type { TextDirection } from "./bidi";
import { ExistingFont } from "./existing-font";
import type { FontFile } from "./font-file";
import type { FontMetrics } from "./metrics";
import { OpenTypeShaper, partsOf } from "./open-type";
import { readFont } from "./read-font";
import { isPlainSfnt, isSfnt, writeTables } from "./sfnt";
import {
  type FontFeatures,
  glyphFor,
  isInvisible,
  needsPlugin,
  type ShapedGlyph,
  shapeSimply,
} from "./shaping";
import { FONTS, standardFont, type StandardFontName, standardFontName } from "./standard-14";
import { TrueTypeFont } from "./truetype";

export interface LoadFontOptions {
  /** The index of the font in a font collection (.ttc). Defaults to 0, the first one */
  face?: number;
  /**
   * Whether documents contain only the glyphs that they use, which makes files much smaller.
   * Defaults to true. Use false for the fonts of a form that people fill in with a viewer.
   */
  subset?: boolean;
}

/**
 * A font for text. It does not belong to a document, so you can use it in as many documents as you
 * like.
 *
 * The 14 standard fonts, such as `Helvetica`, need no font file. They look a little different in
 * each viewer, and only have Latin letters. Some viewers only show the letters of Western Europe,
 * so load a font file for all others.
 */
export class Font {
  private shaper: OpenTypeShaper | undefined;
  private measures: FontMetrics | undefined;

  /** @internal */
  constructor(
    /** @internal */
    readonly file: FontFile,
    /** The font file, or undefined for a standard font */
    readonly bytes: Uint8Array | undefined,
    /** Whether documents contain only the glyphs that they use */
    readonly subset: boolean,
  ) {}

  /** The name of the font, such as "NotoSans-Bold" */
  get name(): string {
    return this.file.name;
  }

  /** The metrics of the font, in thousandths of the font size */
  get metrics(): FontMetrics {
    const { ascent, descent, lineGap, capHeight, xHeight } = this.file.metrics;

    // All documents have the same standard fonts, so nobody may change how large the letters are
    return (this.measures ??= Object.freeze({ ascent, descent, lineGap, capHeight, xHeight }));
  }

  /**
   * @internal The font as TTF or OTF, also if its file is compressed or has several fonts.
   * Undefined if there is no file.
   */
  get plainFile(): Uint8Array | undefined {
    const { bytes, file } = this;

    return bytes && file instanceof TrueTypeFont && !isPlainSfnt(bytes)
      ? writeTables(Array.from(file.tables, ([tag, { bytes }]) => [tag, bytes]))
      : bytes;
  }

  /** @internal The glyphs for a text. */
  shape(text: string, features: FontFeatures, direction: TextDirection = "ltr"): ShapedGlyph[] {
    const { file } = this;

    if (!(file instanceof TrueTypeFont)) {
      return shapeSimply(file, text, direction);
    }

    return (this.shaper ??= new OpenTypeShaper(file)).shape(text, features, direction);
  }
}

/** Every document can have the same ones */
const standardFonts = new Map<StandardFontName, Font>();

/**
 * Load a font file: TTF, OTF, TTC or WOFF. For a WOFF2 file, use `decompressWoff2()` first. For a
 * look of a variable font, use `extractStaticFont()`.
 *
 * @param file The bytes of the file
 */
export function loadFont(file: Uint8Array | ArrayBuffer, options: LoadFontOptions = {}): Font {
  options = optionsOf(options, reporterOf());

  const bytes = plainBytes(file);

  if (!isSfnt(bytes)) {
    throw new PdfError(
      "invalid-file",
      "This is not a font file in the format TTF, OTF, TTC or WOFF",
    );
  }

  const font = TrueTypeFont.read(bytes, options.face);

  font.check();

  return new Font(font, bytes, options.subset ?? true);
}

const FONT_NAME = "name of a standard font";

/** Get one of the 14 standard fonts, which every PDF viewer has */
export function getStandardFont(name: StandardFontName): Font {
  let font = standardFonts.get(name);

  if (!font) {
    font = new Font(standardFont(needWord(FONTS, name, FONT_NAME)), undefined, true);
    standardFonts.set(name, font);
  }

  return font;
}

/**
 * The font that somebody chose. Undefined for what is none: names often come from data, and the bytes
 * of a file have to be read first.
 */
export function fontFrom(
  choice: FontChoice,
  reporter: Reporter,
  outcome = ". Kradat ignores it",
): Font | undefined {
  if (choice instanceof Font) {
    return choice;
  }

  if (typeof choice === "string") {
    const name = wordOf(FONTS, choice, FONT_NAME, reporter, outcome);

    return name && getStandardFont(name);
  }

  reportValue(
    reporter,
    "This is not a font. Pass the result of loadFont(), or the name of a standard font",
    outcome,
  );

  return undefined;
}

export const isList = (font: FontChoice | readonly FontChoice[]): font is readonly FontChoice[] =>
  Array.isArray(font);

/** The fonts of a style, of which there can be one or several. None if it does not say any that can be. */
export function fontsFrom(
  font: FontChoice | readonly FontChoice[] | undefined,
  reporter: Reporter,
): readonly Font[] {
  const choice = font ?? undefined;

  if (choice === undefined) {
    return [];
  }

  if (!isList(choice)) {
    return [fontFrom(choice, reporter) ?? []].flat();
  }

  if (choice.length === 0) {
    reportValue(reporter, "The list of fonts is empty", ". Kradat ignores it");
  }

  return choice.flatMap(item => fontFrom(item, reporter, ". Kradat uses the others") ?? []);
}

/** A font of a document, to write more with it. Undefined if that is not possible. */
export function existingFont(ref: PdfRef): Font | undefined {
  const { value } = ref;

  if (!(value instanceof PdfDict)) {
    return undefined;
  }

  const font = readFont(value);
  // It is better to write a standard font anew, with an encoding that has all its letters
  const standard = font.file ? undefined : standardFontName(font.name);

  if (standard) {
    return getStandardFont(standard);
  }

  return font.vertical || value.name("Subtype") === "Type3"
    ? undefined
    : new Font(new ExistingFont(ref, font), undefined, true);
}

/**
 * Find the letters of a text that a font does not have. If the result is empty, the font has all of
 * them. Some writing systems, such as Arabic and Khmer, also need a plugin.
 *
 * @param text The text that you want to write
 */
export function findMissingLetters(font: Font, text: string): string[] {
  const { bytes, file } = font;

  return [...new Set(textFrom(text, "text to write", reporterOf()))].filter(char => {
    // Plugins need the file of a font, so another font can write them better
    if (!bytes && needsPlugin(char)) {
      return true;
    }

    const parts = file instanceof TrueTypeFont ? partsOf(file, char) : [char.codePointAt(0)!];

    return !isInvisible(char) && parts.some(part => glyphFor(file, part) === 0);
  });
}
