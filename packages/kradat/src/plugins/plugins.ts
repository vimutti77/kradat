/** What other packages can add. A document has its own plugins, so none of them is global. */

import type { Font } from "../fonts/font";
import type { TextShaper } from "../fonts/shaping";
import { PdfError, type Reporter, reportValue } from "../syntax/errors";
import { listFrom, optionsOf } from "../syntax/options";

/** What a plugin returns for every image, as pixels or as a JPEG file */
export interface DecodedImageInfo {
  /** The width in pixels */
  width: number;
  /** The height in pixels */
  height: number;
  /**
   * The ICC color profile of the file, which defines exactly how the colors look. Without it, each
   * viewer shows the colors in its own way
   */
  colorProfile?: Uint8Array | undefined;
  /**
   * How to rotate and mirror the image to show it, from 1 to 8, as in the Exif data of cameras.
   * Defaults to 1, which changes nothing
   */
  orientation?: number | undefined;
}

/** An image as pixels. Nothing of them is lost in the document */
export interface DecodedPixels extends DecodedImageInfo {
  /** The red, green, blue and opacity values of each pixel, row by row from the top */
  rgba: Uint8Array;
  jpeg?: undefined;
}

/**
 * An image as a JPEG file, which the document contains as it is. For photos, this is many times
 * smaller than pixels
 */
export interface DecodedJpeg extends DecodedImageInfo {
  /** The JPEG file. It has to have the same width and height */
  jpeg: Uint8Array;
  /**
   * The opacity of each pixel, from 0 to 255, row by row from the top. Without it, the image is not
   * transparent
   */
  alpha?: Uint8Array | undefined;
  rgba?: undefined;
}

/** An image that a plugin has read: its pixels, or a JPEG file */
export type DecodedImage = DecodedPixels | DecodedJpeg;

/** Reads images in a format that Kradat does not support */
export interface ImageDecoder {
  /**
   * Whether a file has this format. Kradat calls this for every image, so only look at the first
   * bytes
   */
  canDecode(file: Uint8Array): boolean;
  /**
   * Read a file. Return its pixels, or a JPEG file if the image has lost some quality before, as
   * most photos have
   */
  decode(file: Uint8Array): DecodedImage;
}

/**
 * A plugin: an object with any of these functions. If several plugins do the same, Kradat uses the
 * last one.
 */
export interface PdfPlugin {
  /** The name of the plugin, for error messages */
  readonly name: string;
  /**
   * Matches one letter of the writing system that `findWords` and `createShaper` are for, such as
   * `/\p{Script=Thai}/u`. Without it, the plugin is for all letters.
   */
  readonly script?: RegExp;
  /**
   * Split text into words, for writing systems without spaces between them. A line can break after
   * each word. The text contains only letters, without spaces and punctuation. All words together
   * must be the same as the text.
   */
  readonly findWords?: (text: string) => string[];
  /**
   * Create a shaper, which turns text into glyphs, for a font file in the format TTF or OTF. Kradat
   * calls this once for each font. Spaces, digits and punctuation are shaped together with the
   * letters before them. Without it, Kradat shapes the text itself.
   */
  readonly createShaper?: (font: Uint8Array) => TextShaper;
  /**
   * Reads images in a format that Kradat does not support. Without it, the plugin is not for images
   */
  readonly imageDecoder?: ImageDecoder;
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

/** The plugins that a caller gave, without what is none. */
export const pluginsOf = (given: readonly PdfPlugin[], reporter: Reporter): PdfPlugin[] =>
  listFrom(given, "plugins", reporter).flatMap(plugin => {
    // Everything would go on without it, until an error says that a plugin is missing
    const missing = isPromise(plugin)
      ? "write await before the function that makes it, as in await harfbuzz()"
      : typeof plugin === "function"
        ? "call the function that makes it, as in thaiBreak()"
        : undefined;

    if (missing !== undefined) {
      reportValue(reporter, `This is not a plugin yet: ${missing}`, ". Kradat leaves it out");

      return [];
    }

    return [optionsOf(plugin, reporter, { name: "only text" })];
  });

const isPromise = (value: unknown): boolean => typeof Object(value).then === "function";

const isSize = (value: unknown): boolean => Number.isInteger(value) && Number(value) > 0;

/** Decoders have errors of their own for files that are damaged. */
function decodeWith(name: string, decode: () => DecodedImage): DecodedImage {
  let image: DecodedImage;

  try {
    image = decode();
  } catch (cause) {
    const why = cause instanceof Error ? cause.message : String(cause);

    throw new PdfError("invalid-file", `The plugin ${name} cannot read an image: ${why}`, {
      cause,
    });
  }

  if (isPromise(image)) {
    throw new PdfError(
      "invalid-use",
      `The decode() of the plugin ${name} cannot be async. It has to return the image directly`,
    );
  }

  const {
    width,
    height,
    rgba,
    jpeg,
    colorProfile,
    orientation = 1,
  }: Partial<DecodedImage> = Object(image);

  if (!isSize(width) || !isSize(height) || (rgba ?? jpeg)?.length === undefined) {
    throw new PdfError(
      "invalid-use",
      `The plugin ${name} returned no image. An image needs a width, a height, and the rgba of its pixels or a jpeg`,
    );
  }

  const values = image.jpeg ? image.alpha : image.rgba;

  if (values && values.length !== image.width * image.height * (image.jpeg ? 1 : 4)) {
    throw new PdfError(
      "invalid-use",
      `The plugin ${name} returned ${values.length} bytes for an image of ` +
        `${width} × ${height} pixels`,
    );
  }

  if (![1, 2, 3, 4, 5, 6, 7, 8].includes(orientation)) {
    throw new PdfError(
      "invalid-use",
      `The orientation of an image has to be a number from 1 to 8, and the plugin ${name} returned ${String(orientation)}`,
    );
  }

  if (colorProfile !== undefined && Object(colorProfile).length === undefined) {
    throw new PdfError(
      "invalid-use",
      `The plugin ${name} returned a colorProfile that is not a Uint8Array`,
    );
  }

  return image;
}

/** Give what a plugin has made, if it is a list. */
function listOf<T>(made: T[], name: string, of: string): T[] {
  if (!Array.isArray(made)) {
    throw new PdfError(
      "invalid-use",
      `The plugin ${name} has to return a list of ${of}${isPromise(made) ? ", and cannot be async" : ""}`,
    );
  }

  return made;
}

/** With the flags `g` and `y`, it goes on after what it has found, and would miss every other letter. */
const scriptOf = ({ script }: PdfPlugin): RegExp | undefined =>
  script && new RegExp(script.source, script.flags.replace(/[gy]/g, ""));

/** A plugin that knows the format of an image */
export interface FoundDecoder {
  name: string;
  /** Always the same object for the same plugin */
  decoder: ImageDecoder;
  /** Read the image. What the plugin returns is checked */
  decode: () => DecodedImage;
}

export class PluginSet {
  /** The one that is asked first comes first */
  private readonly plugins: readonly PdfPlugin[];
  /** What finds the words in text, for the writing systems that plugins know */
  readonly wordFinders: readonly WordFinder[];
  private readonly shapers = new WeakMap<Font, Array<{ script?: RegExp; shaper: TextShaper }>>();

  constructor(plugins: readonly PdfPlugin[] = []) {
    this.plugins = [...plugins].reverse();
    this.wordFinders = this.plugins.flatMap(plugin =>
      plugin.findWords
        ? [
            {
              script: scriptOf(plugin) ?? /./su,
              findWords: (text: string) => {
                const { name } = plugin;
                // It can use `this`, as a class or an object with more in it does
                const words = listOf(plugin.findWords!(text), name, "words");

                if (words.join("") !== text) {
                  throw new PdfError(
                    "invalid-use",
                    `The plugin ${name} changed the text when it split it into words`,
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
        ? makers.map(plugin => {
            const shaper = plugin.createShaper!(file);

            if (typeof Object(shaper).shape !== "function") {
              throw new PdfError(
                "invalid-use",
                `The createShaper() of the plugin ${plugin.name} has to return an object with shape()${isPromise(shaper) ? ", and cannot be async" : ""}`,
              );
            }

            const shape: TextShaper["shape"] = (...given) =>
              listOf(shaper.shape(...given), plugin.name, "glyphs");

            return { script: scriptOf(plugin), shaper: { shape } };
          })
        : [];
      this.shapers.set(font, owners);
    }

    return splitByScript(text, owners);
  }

  /** The plugin that can decode an image, or undefined if none can. */
  decoderFor(file: Uint8Array): FoundDecoder | undefined {
    for (const { name, imageDecoder } of this.plugins) {
      const canDecode: unknown = imageDecoder?.canDecode(file);

      // It would count as yes for every image
      if (isPromise(canDecode)) {
        throw new PdfError(
          "invalid-use",
          `The canDecode() of the plugin ${name} cannot be async. It has to return true or false directly`,
        );
      }

      if (imageDecoder && canDecode) {
        return {
          name,
          decoder: imageDecoder,
          decode: () => decodeWith(name, () => imageDecoder.decode(file)),
        };
      }
    }

    return undefined;
  }
}
