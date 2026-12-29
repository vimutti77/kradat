import { plainBytes } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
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
import { standardFont, type StandardFontName, standardFontName } from "./standard-14";
import { TrueTypeFont } from "./truetype";
import { VariableFont } from "./variable-font";
import { type AxisValues, type FontAxis, readAxes } from "./variations";

export interface FontOptions {
  /** Which font of a collection (.ttc) to use. Defaults to 0, the first one */
  face?: number;
  /**
   * How a variable font looks, such as `{ wght: 700 }` for bold letters. `font.axes` tells what can
   * be changed. Defaults to its usual look
   */
  axes?: AxisValues;
  /**
   * Put only the glyphs into documents that they use, which makes files much smaller.
   * Defaults to true. A form that people fill in with a viewer needs false for its fonts.
   */
  subset?: boolean;
}

/**
 * A font to write with. It belongs to no document: use it in as many as you like.
 *
 * The 14 standard fonts, such as `Helvetica`, need no file. But they look a bit different in each
 * viewer, and are for Latin letters only. Not every viewer shows more of them than those of
 * Western Europe, so load a font for the others.
 */
export class Font {
  private static readonly standardFonts = new Map<StandardFontName, Font>();
  private shaper: OpenTypeShaper | undefined;

  private constructor(
    /** @internal */
    readonly file: FontFile,
    /** The font file, or undefined for a standard font */
    readonly bytes: Uint8Array | undefined,
    /** Whether documents get only the glyphs that they use */
    readonly subset: boolean,
    /** What can be changed in a variable font. Empty for fonts with only one look */
    readonly axes: readonly FontAxis[] = [],
  ) {}

  /**
   * Read a font file: TTF, OTF, TTC or WOFF.
   *
   * @param file The bytes of the file
   */
  static load(file: Uint8Array | ArrayBuffer, options: FontOptions = {}): Font {
    const bytes = plainBytes(file);

    if (!isSfnt(bytes)) {
      throw new PdfError("invalid-file", "Not a font file in the format TTF, OTF, TTC or WOFF");
    }

    const font = TrueTypeFont.read(bytes, options.face);

    font.check();

    return new Font(
      VariableFont.of(font, options.axes ?? {}),
      bytes,
      options.subset ?? true,
      readAxes(font),
    );
  }

  /** One of the fonts that every PDF viewer has. */
  static standard(name: StandardFontName): Font {
    let font = Font.standardFonts.get(name);

    if (!font) {
      font = new Font(standardFont(name), undefined, true);
      Font.standardFonts.set(name, font);
    }

    return font;
  }

  /** @internal A font of a document, to write more with it. Undefined if that is not possible. */
  static existing(ref: PdfRef): Font | undefined {
    const { value } = ref;

    if (!(value instanceof PdfDict)) {
      return undefined;
    }

    const font = readFont(value);
    // It is better to write a standard font anew, with an encoding that has all its letters
    const standard = font.file ? undefined : standardFontName(font.name);

    if (standard) {
      return Font.standard(standard);
    }

    return font.vertical || value.name("Subtype") === "Type3"
      ? undefined
      : new Font(new ExistingFont(ref, font), undefined, true);
  }

  /** The name of the font, such as "NotoSans-Bold". */
  get name(): string {
    return this.file.name;
  }

  /** Measures of the font, in thousandths of the font size. */
  get metrics(): FontMetrics {
    return this.file.metrics;
  }

  /**
   * @internal The font as TTF or OTF, also if its file is compressed or has several fonts or looks.
   * Undefined if there is no file.
   */
  get plainFile(): Uint8Array | undefined {
    const { bytes, file } = this;

    return file instanceof TrueTypeFont &&
      bytes &&
      (file instanceof VariableFont || !isPlainSfnt(bytes))
      ? writeTables(Array.from(file.allTables, ([tag, { bytes }]) => [tag, bytes]))
      : bytes;
  }

  /**
   * Whether the font can show all of the text.
   *
   * @param text What you want to write
   */
  supports(text: string): boolean {
    return this.missing(text).length === 0;
  }

  /** The characters that the font does not have. */
  missing(text: string): string[] {
    const { bytes, file } = this;

    return [...new Set(text)].filter(char => {
      // Plugins need the file of a font, so another font can write them better
      if (!bytes && needsPlugin(char)) {
        return true;
      }

      const parts = file instanceof TrueTypeFont ? partsOf(file, char) : [char.codePointAt(0)!];

      return !isInvisible(char) && parts.some(part => glyphFor(file, part) === 0);
    });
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
