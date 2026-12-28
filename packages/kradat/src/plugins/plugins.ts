/** What other packages can add. A document has its own plugins, so none of them is global. */

import type { TextShaper } from "../fonts/shaping";
import { PdfError } from "../syntax/errors";

/** The pixels of an image. */
export interface DecodedImage {
  width: number;
  height: number;
  /** Red, green, blue and opacity of each pixel, row by row from the top */
  rgba: Uint8Array;
}

/** Reads images in a format that kradat does not know. */
export interface ImageDecoder {
  canDecode(file: Uint8Array): boolean;
  decode(file: Uint8Array): DecodedImage;
}

/** Fills any number of these places. Of plugins that do the same, the last one is asked. */
export interface PdfPlugin {
  /** For error messages */
  readonly name: string;
  /**
   * Matches one letter of the writing system that `breakLines` and `createShaper` are for,
   * such as `/\p{Script=Thai}/u`. Spaces, digits and signs go along with the letters before
   * them. Without it, the plugin is for all text.
   */
  readonly script?: RegExp;
  /**
   * Divide text into the pieces that have to stay on one line. Together they have to be the
   * text again. A space belongs to the piece before it.
   */
  readonly breakLines?: (text: string) => string[];
  /** Make what turns text into glyphs, for a font file. Called once for each font */
  readonly createShaper?: (font: Uint8Array) => TextShaper;
  readonly imageDecoder?: ImageDecoder;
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
    const isLetter = /\p{L}|\p{M}/u.test(char);
    const owner = owners.find(({ script }) => !script || script.test(char));

    if (last && (!isLetter || owner === last.owner)) {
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

export class PluginSet {
  /** The one that is asked first comes first */
  private readonly plugins: readonly PdfPlugin[];
  private readonly shapers = new WeakMap<
    Uint8Array,
    Array<{ script?: RegExp; shaper: TextShaper }>
  >();

  constructor(plugins: readonly PdfPlugin[] = []) {
    this.plugins = [...plugins].reverse();
  }

  /** Divide text into runs with the plugin that breaks their lines, if there is one. */
  lineBreakers(text: string): Array<ScriptRun<{ breakLines(text: string): string[] }>> {
    const owners = this.plugins.flatMap(({ name, script, breakLines }) =>
      breakLines
        ? [
            {
              script,
              breakLines: (text: string) => {
                const pieces = breakLines(text);

                if (pieces.join("") !== text) {
                  throw new PdfError(
                    "invalid-use",
                    `The plugin ${name} changed the text while breaking lines`,
                  );
                }

                return pieces;
              },
            },
          ]
        : [],
    );

    return splitByScript(text, owners);
  }

  /** Divide text into runs with what turns them into glyphs of a font, if a plugin does. */
  shaperRuns(text: string, font: Uint8Array | undefined): Array<ScriptRun<{ shaper: TextShaper }>> {
    if (!font) {
      return splitByScript(text, []);
    }

    let owners = this.shapers.get(font);

    if (!owners) {
      owners = this.plugins.flatMap(({ script, createShaper }) =>
        createShaper ? [{ script, shaper: createShaper(font) }] : [],
      );
      this.shapers.set(font, owners);
    }

    return splitByScript(text, owners);
  }

  /** Decode an image, or give undefined if no plugin can. */
  decodeImage(file: Uint8Array): DecodedImage | undefined {
    for (const { name, imageDecoder } of this.plugins) {
      if (imageDecoder?.canDecode(file)) {
        const image = imageDecoder.decode(file);

        if (image.rgba.length !== image.width * image.height * 4) {
          throw new PdfError(
            "invalid-use",
            `The plugin ${name} gave ${image.rgba.length} bytes for an image of ` +
              `${image.width} × ${image.height} pixels`,
          );
        }

        return image;
      }
    }

    return undefined;
  }
}
