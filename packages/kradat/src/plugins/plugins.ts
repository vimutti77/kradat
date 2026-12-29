/** What other packages can add. A document has its own plugins, so none of them is global. */

import type { CheckedDocument, PdfStandard } from "../document/standards";
import type { Font } from "../fonts/font";
import type { TextShaper } from "../fonts/shaping";
import { PdfError } from "../syntax/errors";

/** The pixels of an image. */
export interface DecodedImage {
  /** In pixels */
  width: number;
  /** In pixels */
  height: number;
  /** Red, green, blue and opacity of each pixel, row by row from the top */
  rgba: Uint8Array;
}

/** The numbers of an image, for documents that say themselves which colors they are. */
export interface DecodedSamples {
  /** In pixels */
  width: number;
  /** In pixels */
  height: number;
  /** How many bits each number has: 1 to 16 */
  bits: number;
  /** The numbers of each pixel, row by row from the top. Up to 8 bits, they are bytes */
  samples: Uint8Array | Uint16Array;
  /** What can be seen of each pixel, from 0 to 255, if the file says so */
  opacity?: Uint8Array;
}

/** Reads images in a format that kradat does not know. */
export interface ImageDecoder {
  /**
   * Whether a file has this format. Look only at its first bytes, because all images are asked
   * about
   */
  canDecode(file: Uint8Array): boolean;
  /** Read the pixels of a file. */
  decode(file: Uint8Array): DecodedImage;
  /**
   * The same before its numbers become colors, for images in PDF files. Undefined if there are
   * fewer numbers than the document needs. Without this function, the colors of `decode()` count.
   *
   * @param components How many numbers each pixel should have
   */
  decodeSamples?(file: Uint8Array, components: number): DecodedSamples | undefined;
}

/** Fills any number of these places. Of plugins that do the same, the last one is asked. */
export interface PdfPlugin {
  /** For error messages */
  readonly name: string;
  /**
   * Matches one letter of the writing system that `findWords` and `createShaper` are for,
   * such as `/\p{Script=Thai}/u`. Without it, the plugin is for all letters.
   */
  readonly script?: RegExp;
  /**
   * Divide letters into words, for writing systems without spaces between them. A line can end
   * after each. The text has no spaces and signs. Together the words have to be the text again.
   */
  readonly findWords?: (text: string) => string[];
  /**
   * Make what turns text into glyphs, for a font file in the format TTF or OTF. Called once for
   * each font. Spaces, digits and signs go along with the letters before them.
   */
  readonly createShaper?: (font: Uint8Array) => TextShaper;
  /** Read images in a format that Kradat does not know */
  readonly imageDecoder?: ImageDecoder;
  /**
   * Add what standards such as PDF/A ask for when a document is saved, and list what they do not
   * allow. Only for `@kradat/standards`, so not in the documentation.
   */
  readonly followStandards?: (
    document: CheckedDocument,
    standards: readonly PdfStandard[],
  ) => string[];
}

/** Finds the words in text of a writing system */
export interface WordFinder {
  readonly script: RegExp;
  findWords(text: string): string[];
}

/** A part of a text, and what is for it */
export interface ScriptRun<T> {
  text: string;
  owner: T | undefined;
}

/**
 * Divide text by who is for its letters.
 *
 * @param owners The first one that matches a letter gets it
 */
export function splitByScript<T extends { readonly script?: RegExp }>(
  text: string,
  owners: readonly T[],
): Array<ScriptRun<T>> {
  const runs: Array<ScriptRun<T>> = [];

  if (owners.length === 0) {
    return text ? [{ text, owner: undefined }] : [];
  }

  for (const char of text) {
    const last = runs.at(-1);
    const owner = owners.find(({ script }) => !script || script.test(char));

    // Marks belong to their letter. Many are for several writing systems, and match none of them
    if (last && (!/\p{L}/u.test(char) || owner === last.owner)) {
      last.text += char;
    } else if (last && !runs.some(run => /\p{L}/u.test(run.text))) {
      // What comes before the first letter goes along with it
      last.text += char;
      last.owner = owner;
    } else {
      runs.push({ text: char, owner });
    }
  }

  return runs;
}

/** Decoders have errors of their own for files that are damaged. */
function decodeWith<T>(name: string, decode: () => T): T {
  try {
    return decode();
  } catch (cause) {
    const why = cause instanceof Error ? cause.message : String(cause);

    throw new PdfError("invalid-file", `The plugin ${name} cannot read an image: ${why}`, {
      cause,
    });
  }
}

export class PluginSet {
  /** What knows the rules of standards, if a plugin does */
  readonly followStandards: PdfPlugin["followStandards"];
  /** The one that is asked first comes first */
  private readonly plugins: readonly PdfPlugin[];
  /** What finds the words in text, for the writing systems that plugins know */
  readonly wordFinders: readonly WordFinder[];
  private readonly shapers = new WeakMap<Font, Array<{ script?: RegExp; shaper: TextShaper }>>();

  constructor(plugins: readonly PdfPlugin[] = []) {
    this.plugins = [...plugins].reverse();
    this.followStandards = this.plugins.find(plugin => plugin.followStandards)?.followStandards;
    this.wordFinders = this.plugins.flatMap(({ name, script = /./su, findWords }) =>
      findWords
        ? [
            {
              script,
              findWords: (text: string) => {
                const words = findWords(text);

                if (words.join("") !== text) {
                  throw new PdfError(
                    "invalid-use",
                    `The plugin ${name} changed the text while finding its words`,
                  );
                }

                return words;
              },
            },
          ]
        : [],
    );
  }

  /** Divide text into runs with what turns them into glyphs of a font, if a plugin does. */
  shaperRuns(text: string, font: Font): Array<ScriptRun<{ shaper: TextShaper }>> {
    let owners = this.shapers.get(font);

    if (!owners) {
      const makers = this.plugins.filter(({ createShaper }) => createShaper);
      const file = makers.length > 0 ? font.plainFile : undefined;

      owners = file
        ? makers.map(({ script, createShaper }) => ({ script, shaper: createShaper!(file) }))
        : [];
      this.shapers.set(font, owners);
    }

    return splitByScript(text, owners);
  }

  /** Decode an image, or give undefined if no plugin can. */
  decodeImage(file: Uint8Array): DecodedImage | undefined {
    const plugin = this.decoderOf(file);
    const image = plugin && decodeWith(plugin.name, () => plugin.imageDecoder?.decode(file));

    if (image) {
      checkCount(plugin, image, image.rgba, 4);
    }

    return image;
  }

  /** The numbers of an image, or undefined if no plugin can give so many for each pixel. */
  decodeSamples(file: Uint8Array, components: number): DecodedSamples | undefined {
    const plugin = this.decoderOf(file);
    const image =
      plugin &&
      decodeWith(plugin.name, () => plugin.imageDecoder?.decodeSamples?.(file, components));

    if (image) {
      checkCount(plugin, image, image.samples, components);
      checkCount(plugin, image, image.opacity, 1);
    }

    return image;
  }

  private decoderOf(file: Uint8Array): PdfPlugin | undefined {
    return this.plugins.find(({ imageDecoder }) => imageDecoder?.canDecode(file));
  }
}

/** Check that a plugin gave as many numbers as the image needs. */
function checkCount(
  { name }: PdfPlugin,
  { width, height }: { width: number; height: number },
  numbers: Uint8Array | Uint16Array | undefined,
  each: number,
): void {
  if (numbers && numbers.length !== width * height * each) {
    throw new PdfError(
      "invalid-use",
      `The plugin ${name} gave ${numbers.length} numbers for an image of ` +
        `${width} × ${height} pixels`,
    );
  }
}
