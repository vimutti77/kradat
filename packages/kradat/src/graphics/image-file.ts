/** Makes files of the images in PDF files (ISO 32000-1, 8.9). */

import { plainBytes, sameBytes } from "../syntax/bytes";
import { PdfError, wordOrFalseOf, type Words } from "../syntax/errors";
import { type DecodedStream, decodeStream, DEFAULT_MAX_DECODED_SIZE } from "../syntax/filters";
import type { PdfDict, PdfStream } from "../syntax/values";
import { compactProfile } from "./color-profile";
import { CMYK, type ColorSpace, GRAY, readColorSpace, RGB } from "./color-space";
import { rowSize } from "./compress-pixels";
import { decodeFax } from "./fax";
import type { Ink } from "./fill";
import { componentsOfProfile, type ImageData } from "./image";
import { decodeJbig2 } from "./jbig2";
import { isLightAndColor, readJpeg, withProfile } from "./jpeg";
import { decodeJpeg, negativeJpeg } from "./jpeg-pixels";
import { type DecodedImage, decodeJpeg2000 } from "./jpeg2000/jpeg2000";
import { type PngPixels, writePng } from "./write-png";

/** The options for turning an image into a file */
export interface SaveImageOptions {
  /**
   * How much of the color profile the file contains. The profile defines exactly how the colors
   * look. Profiles for printing are often larger than the image: 500 KB and more.
   *
   * - `full`: the whole profile
   * - `compact`: only what programs need to show the image in the same colors. For a printing
   *   profile, 15 to 40 % remain. It leaves out how to convert other colors to the same inks
   * - `false`: no profile. Each program then shows the colors in its own way
   *
   * Defaults to `"full"`.
   */
  attachColorProfile?: "full" | "compact" | false;
  /**
   * Whether to keep JPEG and JPEG 2000 images exactly as they are in the document. This is faster,
   * and nothing is lost. But the file can look different from the page:
   *
   * - The transparency is in a second file, `mask`
   * - The colors can be inverted, see `isInverted`
   * - Other programs can show wrong colors if only the document defines them
   *
   * `attachColorProfile` has no effect on these files. Few programs open JPEG 2000 files. All other
   * images, and stencils, always become PNG files. Defaults to false.
   */
  keepOriginal?: boolean;
  /**
   * The maximum number of pixels of an image. While Kradat makes the file, each pixel needs up to
   * 20 bytes of memory. An image with more pixels is reported, like an image that Kradat cannot
   * read. JPEG files that stay as they are have no limit. Without this option, the limit is 67
   * million pixels or more, depending on the colors and the format, which needs 1 to 2 GB of
   * memory.
   */
  maxPixels?: number;
}

/** An image as a file */
export interface ImageFile {
  /** The bytes of the file */
  readonly data: Uint8Array<ArrayBuffer>;
  /** The type of the file */
  readonly type: "image/jpeg" | "image/png" | "image/jp2";
  /** The usual file extension */
  readonly extension: "jpg" | "png" | "jp2";
  /**
   * The transparency of the image, if `data` does not contain it: a gray image, where white is
   * visible and black is transparent. You get it with `keepOriginal`, or if a single file would be
   * too large. It can have a different number of pixels.
   */
  readonly mask?: ImageFile;
  /**
   * Whether other programs show the file as a negative. The colors of some JPEG files are inverted,
   * and only the document says so, not the file. This is only possible with `keepOriginal`, or if
   * Kradat cannot read the file.
   */
  readonly isInverted?: boolean;
}

/**
 * Hears of an image that cannot be read, or a part of it, and how it goes on. It throws if that is
 * a reason to stop.
 *
 * @param isWarning Whether that is no reason, because the rest of the image is there
 */
export type ReportImage = (error: PdfError, outcome: string, isWarning?: boolean) => void;

const NO_FILE = "\nsaveImage() returns undefined for this image";
const NO_OPACITY = "\nThe file does not contain the transparency of the image";
const TWO_FILES = "\nThe transparency is a second file, in `mask`";
const NOT_WHOLE = "\nThe file contains the rest of the image";
const WHOLE_PROFILE = "\nThe file contains the full profile";
const USUAL_LIMIT = "\nKradat uses the usual limit";

/** Data can end too early, but then most often the size is wrong if more than this is not there */
const MAX_LOST_BYTES = 1 << 26;
/** Numbers are exact up to 53 bits, which is enough for so many bytes */
const MAX_KEY_COMPONENTS = 6;
/** Colors and opacity that would have more pixels than this together become two files */
const MAX_JOINED_PIXELS = 1 << 26;
/** The parts of PNG files cannot be longer than 2 GB */
const MAX_BYTES = 2_000_000_000;

const PROFILES: Words<"full" | "compact"> = { full: true, compact: true };

/** What pictures can take */
interface Limits {
  /** Undefined for as many as the bytes allow */
  pixels: number | undefined;
  bytes: number;
}

/** The data of a picture, and what comes out while it is read */
export interface Source extends DecodedStream {
  limits: Limits;
  /** What is wrong with parts of it that are not there */
  problems: PdfError[];
}

/** Samples as they are in the PDF file, in rows of whole bytes */
export interface Samples {
  width: number;
  height: number;
  bits: number;
  components: number;
  data: Uint8Array;
  /** How many bytes others can have that are made of them */
  maxBytes: number;
}

/** Samples, and what they mean */
interface Picture {
  samples: Samples;
  space: ColorSpace;
  decode: readonly number[];
  /** What can be seen of it, if the data of the picture says so */
  opacity?: Opacity;
}

/** An image whose pixels are only read if a file needs them */
interface Part {
  read: () => Picture;
  /** What is wrong with parts of it that are not there. It is only known after they were needed */
  problems: PdfError[];
  /** What the document has, if that is a file already */
  stored?: ImageFile;
  /** That file as the page shows it, but without opacity. Undefined if such files cannot look like that */
  shown?: () => ImageFile;
  /** How many pixels that file says it has */
  size?: Size;
}

interface Size {
  width: number;
  height: number;
}

/** The opacity of each pixel in a byte */
interface Opacity {
  width: number;
  height: number;
  data: Uint8Array;
  /** The color that is already mixed into the picture, where one can see through it */
  matte?: number[];
}

const png = (pixels: PngPixels): ImageFile => ({
  data: plainBytes(writePng(pixels)),
  type: "image/png",
  extension: "png",
});

/** What a file gets of a profile */
type Shorten = (profile: Uint8Array) => Uint8Array | undefined;

/** Do something that damaged files can make impossible. */
export function attempt<T>(read: () => T, report?: (error: PdfError) => void): T | undefined {
  try {
    return read();
  } catch (error) {
    // That is how lists tell that they do not fit into the memory
    const problem =
      error instanceof RangeError
        ? new PdfError("too-large", `An image needs too much memory: ${error.message}`, {
            cause: error,
          })
        : error;

    if (!(problem instanceof PdfError)) {
      throw problem;
    }

    report?.(problem);

    return undefined;
  }
}

/**
 * An image as a file. Undefined if it cannot be read, and that is no reason to stop.
 *
 * @param ink What stencils are drawn with
 */
export function imageFile(
  image: PdfStream,
  resources: PdfDict | undefined,
  report: ReportImage,
  ink: Ink = { color: [0, 0, 0] },
  { attachColorProfile, keepOriginal = false, maxPixels }: SaveImageOptions = {},
): ImageFile | undefined {
  const { dict } = image;
  const kept = wordOrFalseOf(
    PROFILES,
    attachColorProfile,
    "attachColorProfile",
    { report: (error, _, outcome = "") => report(error, outcome) },
    WHOLE_PROFILE,
  );
  const limits = limitsFor(maxPixels, report);
  const shorten: Shorten = profile =>
    kept === "compact" ? compactProfile(profile) : kept === false ? undefined : profile;
  // Not inside of each other: what `report` throws would be reported again
  const tryTo = <T>(read: () => T, outcome: string): T | undefined =>
    attempt(read, error => report(error, outcome));
  const load = (stream: PdfStream, outcome: string): Source | undefined =>
    tryTo(
      () => ({ ...decodeStream(stream, { maxSize: limits.bytes }), limits, problems: [] }),
      outcome,
    );
  /** Make something of an image, and tell which parts of it are not there. */
  const use = <T>(problems: PdfError[], make: () => T, outcome: string): T | undefined => {
    const made = tryTo(make, outcome);

    for (const problem of made ? problems.splice(0) : []) {
      report(problem, NOT_WHOLE, true);
    }

    return made;
  };
  const readPart = (part: Part, outcome: string): Picture | undefined =>
    use(part.problems, part.read, part.stored ? asStored(part.stored) : outcome);
  /** The file of an image without opacity */
  const fileOf = (
    { problems, stored, shown }: Part,
    picture: Picture | undefined,
    outcome: string,
  ): ImageFile | undefined => {
    if (stored && (keepOriginal || !(shown ?? picture))) {
      return stored;
    }

    return stored && shown
      ? (use(problems, shown, asStored(stored)) ?? stored)
      : picture && tryTo(() => opaqueFile(picture), outcome);
  };

  const source = load(image, NO_FILE);

  if (source && dict.bool("ImageMask") && source.imageFilter?.name !== "DCTDecode") {
    return use(source.problems, () => stencilFile(dict, source, ink, shorten), NO_FILE);
  }

  const colors = source && openColors(dict, source, resources, shorten, keepOriginal);

  if (!colors) {
    return undefined;
  }

  const isKept = keepOriginal && colors.stored !== undefined;
  // Most JPEG files look right, so that nobody needs their pixels
  let picture = isKept || colors.shown ? undefined : readPart(colors, NO_FILE);

  if (!picture && !colors.stored) {
    return undefined;
  }

  const readOpacity = (): { pixels?: Opacity; file: () => ImageFile | undefined } | undefined => {
    const found = tryTo(() => maskOf(dict), NO_OPACITY);

    if (found) {
      const maskSource = load(found.image, NO_OPACITY);
      const mask = maskSource && openMask(found, maskSource, shorten, keepOriginal);
      const gray = mask && !(isKept && mask.stored) ? readPart(mask, NO_OPACITY) : undefined;

      return (
        mask &&
        (gray ?? mask.stored) && {
          pixels: gray && tryTo(() => opacityOf(gray), NO_OPACITY),
          file: () => fileOf(mask, gray, NO_OPACITY),
        }
      );
    }

    if (Array.isArray(dict.get("Mask"))) {
      picture ??= isKept
        ? use(colors.problems, colors.read, NO_OPACITY)
        : readPart(colors, NO_FILE);
    }

    const pixels =
      picture && ((isKept ? undefined : picture.opacity) ?? opacityOfColors(dict, picture.samples));

    return (
      pixels && {
        pixels,
        file: () => tryTo(() => png({ ...pixels, bits: 8, kind: "gray" }), NO_OPACITY),
      }
    );
  };
  const opacity = readOpacity();
  const { pixels } = opacity ?? {};

  if (!opacity || (pixels && isOpaque(pixels))) {
    return fileOf(colors, picture, NO_FILE);
  }

  if (pixels && !isKept) {
    const size = joinedSize(picture?.samples ?? colors.size ?? pixels, pixels);

    if (isTooLarge(size, limits)) {
      report(
        new PdfError(
          "too-large",
          `An image has ${size.width} × ${size.height} pixels together with its transparency. ` +
            "To allow it, use a larger `maxPixels`",
        ),
        TWO_FILES,
        true,
      );
    } else {
      picture ??= colors.shown && readPart(colors, NO_FILE);

      const all = picture;

      if (all) {
        const matte = pixels.matte ?? matteOf(dict, all.space);

        return tryTo(() => transparentFile(all, { ...pixels, matte }), NO_FILE);
      }
    }
  }

  const file = fileOf(colors, picture, NO_FILE);
  const second = file && opacity.file();

  return second ? { ...file, mask: second } : file;
}

const NAMES = { "image/jpeg": "JPEG", "image/jp2": "JPEG 2000", "image/png": "PNG" };

const asStored = ({ type }: ImageFile): string =>
  `\nThe file is the one from the document, without changes: a ${NAMES[type]} file`;

function limitsFor(maxPixels: number | undefined, report: ReportImage): Limits {
  if (maxPixels !== undefined && !(maxPixels > 0)) {
    report(new PdfError("invalid-use", `\`maxPixels\` cannot be ${maxPixels}`), USUAL_LIMIT);
    maxPixels = undefined;
  }

  // Four colors with two bytes each
  const bytes = Math.max((maxPixels ?? 0) * 8, DEFAULT_MAX_DECODED_SIZE);

  return { pixels: maxPixels, bytes: Math.min(bytes, MAX_BYTES) };
}

/** The image that says what can be seen of another one. Soft ones have the opacity of each pixel. */
function maskOf(dict: PdfDict): { image: PdfStream; isSoft: boolean } | undefined {
  const soft = dict.stream("SMask");
  const image = soft ?? dict.stream("Mask");

  // Stencils cannot have one (table 89)
  if (!image || dict.bool("ImageMask")) {
    return undefined;
  }

  // Some programs forget to say that a mask is a stencil, or put one here that is none. That one has
  // colors, and PDFium and MuPDF read it like a soft one
  const isStencil = image.dict.bool("ImageMask") ?? !image.dict.has("ColorSpace");

  return { image, isSoft: soft !== undefined || !isStencil };
}

const jpeg = (data: Uint8Array, isInverted = false): ImageFile => ({
  data: plainBytes(data),
  type: "image/jpeg",
  extension: "jpg",
  ...(isInverted ? { isInverted } : {}),
});

/**
 * An image that is a JPEG file.
 *
 * @param given What the document says its colors are, if that can be read
 */
function openJpeg(
  dict: PdfDict,
  source: Source,
  given: ColorSpace | undefined,
  shorten: Shorten,
  isKept: boolean,
): Part {
  const { data, problems } = source;
  const own = attempt(() => readJpeg(data));
  const read = () => readJpegPixels(dict, source, readJpeg(data), given, shorten);

  if (!own) {
    const stored = jpeg(data, isReversed(dict));

    // Other programs may still know what it is
    return { problems, stored, shown: () => stored, read };
  }

  const space = spaceOf(own, given);
  const file = isKept ? data : withSameColors(data, own, given, shorten);
  const stored = jpeg(file, isNegative(own, dict, space));
  const look = lookOf(own, source, space, readDecode(dict, space, 8));
  const showNegative = () => {
    const negative = negativeJpeg(file);

    if (!negative.isWhole) {
      problems.push(endsEarly());
    }

    return jpeg(negative.data);
  };

  return {
    problems,
    stored,
    size: own,
    shown: { same: () => stored, inverted: showNegative, other: undefined }[look],
    read,
  };
}

const endsEarly = (): PdfError =>
  new PdfError("invalid-file", "An image in the PDF file ends too early");

/** What the document says that the colors of a JPEG file are. Damaged ones tell those of others */
function spaceOf(own: ImageData, given: ColorSpace | undefined): ColorSpace {
  const usual = DEVICE_SPACES[own.dict.name("ColorSpace") ?? ""] ?? RGB;

  return given?.components === usual.components ? given : usual;
}

function readJpegPixels(
  dict: PdfDict,
  { data, imageFilter, limits, problems }: Source,
  own: ImageData,
  given: ColorSpace | undefined,
  shorten: Shorten,
): Picture {
  const { width, height } = own;
  const space = spaceOf(own, given);
  const { components, plain } = space;

  checkPixels(width, height, limits);
  checkSize(width * height * components, limits.bytes);

  const { data: samples, isWhole } = decodeJpeg(
    data,
    isLightAndColor(data, transformOf(imageFilter)),
  );
  const profile = plain ? profileOf(own, given) : space.profile;
  // Its own one can be for other colors, if the file is damaged
  const isRight = !plain || (profile && componentsOfProfile(profile, own.dict.name("ColorSpace")));

  if (!isWhole) {
    problems.push(endsEarly());
  }

  return {
    samples: { width, height, bits: 8, components, data: samples, maxBytes: limits.bytes },
    space: { ...space, profile: profile && isRight ? shorten(profile) : undefined },
    decode: readDecode(dict, space, 8),
  };
}

const transformOf = (filter: DecodedStream["imageFilter"]): number | undefined =>
  filter?.params?.number("ColorTransform");

/** The color profile of the document for a JPEG file, or that of the file itself */
function profileOf(own: ImageData, space: ColorSpace | undefined): Uint8Array | undefined {
  const right = attempt(() => (space?.plain ? space.profile : space?.readInkProfile?.()));

  return right && componentsOfProfile(right, own.dict.name("ColorSpace")) ? right : own.profile;
}

/**
 * A JPEG file with the color profile of the image, if it has another one, or none. Many programs move
 * it to the PDF file, which other programs do not see: they would show different colors.
 */
function withSameColors(
  file: Uint8Array,
  own: ImageData,
  space: ColorSpace | undefined,
  shorten: Shorten,
): Uint8Array {
  const all = profileOf(own, space);
  const profile = all && shorten(all);
  const isSame = profile && own.profile ? sameBytes(profile, own.profile) : profile === own.profile;

  return isSame ? file : withProfile(file, profile);
}

/** Whether programs show a JPEG file the other way round than the PDF file asks for. */
function isNegative(own: ImageData, dict: PdfDict, space: ColorSpace): boolean {
  if (space.components === 1) {
    // Programs show it in gray, from black to white. A single ink goes from white to dark
    const [first, last] = readDecode(dict, space, 8).map(value =>
      space.toRgb([value]).reduce((sum, part) => sum + part),
    );

    return first > last;
  }

  // Adobe's programs store four inks the other way round. Other programs know that, but PDF files
  // have to say it
  return isReversed(dict) !== isReversed(own.dict);
}

/** How far the parts of a gray can be from each other. Those of inks are not always the same */
const NEUTRAL = 12;
/** How much lighter black ink can be than the black of a screen: the one of Kradat has 33 */
const LIGHT_BLACK = 40;

/** How the page shows a JPEG file, compared with programs that only have the file */
function lookOf(
  own: ImageData,
  { data, imageFilter }: Source,
  space: ColorSpace,
  decode: readonly number[],
): "same" | "inverted" | "other" {
  // Only the document says it, and programs guess something else
  if (isLightAndColor(data, transformOf(imageFilter)) !== isLightAndColor(data)) {
    return "other";
  }

  const order = orderOf(decode, space.ranges(8));

  if (space.plain) {
    return order;
  }

  if (space.components === 1) {
    const colors = colorsOf(space, decode, 8);
    const isGray = (isInverted: boolean) =>
      colors.every((value, i) => {
        const sample = Math.floor(i / 3);
        const first = colors[sample * 3];

        return (
          Math.abs(value - first) <= NEUTRAL &&
          Math.abs(value - (isInverted ? 255 - sample : sample)) <= LIGHT_BLACK
        );
      });

    return isGray(false) ? "same" : isGray(true) ? "inverted" : "other";
  }

  // Four numbers can also be for other inks, which no file says
  if (space.toRgb !== CMYK.toRgb || order === "other") {
    return "other";
  }

  return (order === "inverted") === isReversed(own.dict) ? "same" : "inverted";
}

/** The image without its opacity */
function openColors(
  dict: PdfDict,
  source: Source,
  resources: PdfDict | undefined,
  shorten: Shorten,
  isKept: boolean,
): Part {
  const { imageFilter, problems, data } = source;
  const readSpace = (): ColorSpace => readColorSpace(dict.raw("ColorSpace"), resources);
  const readShorter = (): ColorSpace => {
    const space = readSpace();

    return { ...space, profile: space.profile && shorten(space.profile) };
  };

  switch (imageFilter?.name) {
    case "DCTDecode":
      return openJpeg(dict, source, attempt(readSpace), shorten, isKept);
    case "JPXDecode":
      return {
        problems,
        stored: jpeg2000(data),
        // These files can say themselves what their colors are
        read: () => readJpeg2000(dict, source, attempt(readShorter)),
      };
    default:
      return { problems, read: () => readPicture(dict, source, readShorter()) };
  }
}

const jpeg2000 = (data: Uint8Array): ImageFile => ({
  data: plainBytes(data),
  type: "image/jp2",
  extension: "jp2",
});

/** A shape in one color */
function stencilFile(dict: PdfDict, source: Source, ink: Ink, shorten: Shorten): ImageFile {
  const color = ink.color.map(toByte);

  // Where its samples are 1, there is nothing. Both have the same color, for programs that mix
  // pixels with those next to them
  return png({
    ...readSamples(dict, source, 1),
    kind: "palette",
    palette: Uint8Array.from([...color, ...color]),
    profile: ink.profile && shorten(ink.profile),
    opacity: isReversed(dict) ? Uint8Array.of(0, 255) : Uint8Array.of(255, 0),
  });
}

/** What a mask in gray lets see of its image */
function opacityOf(mask: Picture): Opacity {
  if (mask.space.plain !== "gray") {
    throw new PdfError("unsupported", "The transparency of an image is in color, and not in gray");
  }

  return { ...mask.samples, data: toBytes(mask) };
}

/** The color that a mask says is already mixed into the picture (11.6.5.3) */
function matteOf(dict: PdfDict, space: ColorSpace): number[] | undefined {
  const matte = dict.stream("SMask")?.dict.numbers("Matte");

  return matte?.length === space.components
    ? (space.plain ? matte : space.toRgb(matte)).map(toByte)
    : undefined;
}

function checkPixels(width: number, height: number, { pixels }: Limits): void {
  if (pixels !== undefined && width * height > pixels) {
    throw new PdfError(
      "too-large",
      `An image has ${width} × ${height} pixels. To allow it, use a larger \`maxPixels\``,
    );
  }
}

function checkSize(size: number, maxBytes: number): void {
  if (size > maxBytes) {
    throw new PdfError(
      "too-large",
      `An image has ${size} bytes. To allow more, use a larger \`maxPixels\``,
    );
  }
}

/** Make place for the bytes of a picture. */
function placeFor(size: number, maxBytes: number): Uint8Array {
  checkSize(size, maxBytes);

  return new Uint8Array(size);
}

export const isReversed = (dict: PdfDict): boolean => dict.numbers("Decode")?.[0] === 1;

/** Whether everything can be seen. Then a JPEG file can stay one */
function isOpaque({ data }: Opacity): boolean {
  // There can be many millions of them
  for (let i = 0; i < data.length; i++) {
    if (data[i] !== 255) {
      return false;
    }
  }

  return true;
}

/** How many pixels a picture has together with its opacity: as many as the larger one of both */
const joinedSize = (first: Size, second: Size): Size => ({
  width: Math.max(first.width, second.width),
  height: Math.max(first.height, second.height),
});

/** Whether a file for a picture and its opacity would be too large. It has four bytes for a pixel */
const isTooLarge = ({ width, height }: Size, { pixels = 0, bytes }: Limits): boolean =>
  width * height > Math.max(pixels, MAX_JOINED_PIXELS) || width * height * 4 > bytes;

/** What can be seen of another image, in gray */
function openMask(
  { image: { dict }, isSoft }: { image: PdfStream; isSoft: boolean },
  source: Source,
  shorten: Shorten,
  isKept: boolean,
): Part {
  const { imageFilter, problems, data } = source;

  if (imageFilter?.name === "DCTDecode") {
    return openJpeg(dict, source, GRAY, shorten, isKept);
  }

  if (!isSoft) {
    // In a stencil, 1 is what cannot be seen (8.9.6.3). Without the document, nobody knows that
    return {
      problems,
      read: () => ({
        ...readPicture(dict, source, GRAY),
        decode: isReversed(dict) ? [0, 1] : [1, 0],
      }),
    };
  }

  return imageFilter?.name === "JPXDecode"
    ? { problems, stored: jpeg2000(data), read: () => readJpeg2000(dict, source, GRAY) }
    : { problems, read: () => readPicture(dict, source, GRAY) };
}

const OWN_SPACES = { gray: GRAY, rgb: RGB, cmyk: CMYK };
const DEVICE_SPACES: Record<string, ColorSpace> = {
  DeviceGray: GRAY,
  DeviceRGB: RGB,
  DeviceCMYK: CMYK,
};

/** A picture in a JPEG 2000 file. Its size counts, and not that of the document (7.4.9). */
export function readJpeg2000(
  dict: PdfDict,
  source: Source,
  space: ColorSpace | undefined,
): Picture {
  const image = decodeFrom(source, space?.components);
  const { width, height, opacity } = image;
  // 1 for what can be seen, and 2 if the colors are already mixed with black by it (table 89)
  const kind = dict.number("SMaskInData") ?? 0;

  return {
    ...pictureOf(
      image,
      space && !image.colors ? space : OWN_SPACES[image.colors ?? "gray"],
      source,
    ),
    opacity:
      opacity && kind > 0
        ? { width, height, data: opacity, matte: kind === 2 ? [0, 0, 0] : undefined }
        : undefined,
  };
}

function decodeFrom({ data, limits, problems }: Source, components?: number): DecodedImage {
  const image = decodeJpeg2000(data, components, limits.pixels);

  if (image.problem) {
    problems.push(image.problem);
  }

  return image;
}

/** Samples of a JPEG 2000 file as those of other images. The `Decode` of these does not count (7.4.9). */
function pictureOf(
  { width, height, bits, samples }: DecodedImage,
  space: ColorSpace,
  { limits: { bytes: maxBytes } }: Source,
): Picture {
  const { components } = space;
  const last = 2 ** bits - 1;

  if (samples instanceof Uint8Array) {
    return {
      samples: { width, height, bits: 8, components, data: samples, maxBytes },
      space,
      // As if they went on up to the last byte
      decode: space.ranges(bits).map((value, i, all) => {
        const first = all[i & ~1];

        return first + ((value - first) * 255) / last;
      }),
    };
  }

  const data = placeFor(samples.length * 2, maxBytes);

  for (const [i, sample] of samples.entries()) {
    const value = Math.round((sample * 0xffff) / last);

    data[i * 2] = value >> 8;
    data[i * 2 + 1] = value;
  }

  return {
    samples: { width, height, bits: 16, components, data, maxBytes },
    space,
    decode: space.ranges(bits),
  };
}

/** A stencil in a JPEG 2000 file, with a bit for each pixel as in others. */
function stencilOf(source: Source): Samples {
  const { width, height, bits, samples } = decodeFrom(source, 1);
  const { bytes: maxBytes } = source.limits;
  const size = rowSize(width, 1);
  const data = placeFor(size * height, maxBytes);
  const half = 2 ** (bits - 1);

  for (const [i, sample] of samples.entries()) {
    const x = i % width;

    if (sample >= half) {
      data[Math.floor(i / width) * size + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }

  return { width, height, bits: 1, components: 1, data, maxBytes };
}

function readPicture(dict: PdfDict, decoded: Source, space: ColorSpace): Picture {
  const samples = readSamples(dict, decoded, space.components);

  return { samples, space, decode: readDecode(dict, space, samples.bits) };
}

/** The samples of an image, which can be compressed for black and white. */
export function readSamples(dict: PdfDict, source: Source, components: number): Samples {
  const { data, imageFilter: filter, limits, problems } = source;
  const { bytes: maxBytes } = limits;

  if (filter?.name === "JPXDecode") {
    // Only stencils: all others have more than samples
    return stencilOf(source);
  }

  const width = dict.number("Width") ?? 0;
  const height = dict.number("Height") ?? 0;
  const isStencil = dict.bool("ImageMask") === true;
  const isBlackAndWhite = filter?.name === "CCITTFaxDecode" || filter?.name === "JBIG2Decode";
  const bits = isStencil || isBlackAndWhite ? 1 : (dict.number("BitsPerComponent") ?? 8);

  if (
    !(width >= 1 && height >= 1) ||
    !(Number.isInteger(width) && Number.isInteger(height)) ||
    ![1, 2, 4, 8, 16].includes(bits)
  ) {
    throw new PdfError("invalid-file", "An image in the PDF file has no valid size");
  }

  checkPixels(width, height, limits);

  const size = rowSize(width, bits * components) * height;
  let samples = data;

  checkSize(size, maxBytes);

  if (filter?.name === "CCITTFaxDecode") {
    const columns = Math.max(1, filter.params?.number("Columns") ?? 1728);

    samples = placeFor(rowSize(columns, 1) * height, maxBytes).fill(0xff);

    if (!decodeFax(data, filter.params, columns, samples).isWhole) {
      problems.push(new PdfError("invalid-file", "Rows of a fax image are damaged or missing"));
    }

    if (rowSize(columns, 1) !== rowSize(width, 1)) {
      samples = cropRows(samples, rowSize(columns, 1), rowSize(width, 1), height, maxBytes);
    }
  } else if (filter?.name === "JBIG2Decode") {
    const shared = filter.params?.stream("JBIG2Globals");
    const streams = shared ? [decodeStream(shared).data, data] : [data];
    // More pixels than `maxPixels` are an error already
    const isAllowed = limits.pixels !== undefined;
    const { pixels, problem } = decodeJbig2(streams, width, height, isAllowed);

    samples = pixels;

    if (problem) {
      problems.push(problem);
    }
  } else if (filter) {
    throw new PdfError(
      "unsupported",
      `Kradat cannot read images with the compression ${filter.name}`,
    );
  }

  if (samples.length === 0 || size - samples.length > MAX_LOST_BYTES) {
    throw new PdfError("invalid-file", "An image in the PDF file has no pixels");
  }

  if (samples.length < size) {
    // The end of it is lost
    problems.push(endsEarly());

    const all = placeFor(size, maxBytes);

    all.set(samples);
    samples = all;
  }

  return { width, height, bits, components, data: samples.subarray(0, size), maxBytes };
}

function cropRows(
  data: Uint8Array,
  from: number,
  to: number,
  height: number,
  maxBytes: number,
): Uint8Array {
  const out = placeFor(to * height, maxBytes).fill(0xff);

  for (let y = 0; y < height; y++) {
    out.set(data.subarray(y * from, y * from + Math.min(from, to)), y * to);
  }

  return out;
}

/** What the smallest and the largest sample stand for, for each component (8.9.5.2). */
function readDecode(dict: PdfDict, space: ColorSpace, bits: number): number[] {
  const usual = space.ranges(bits);
  const decode = dict.numbers("Decode");

  return decode && decode.length >= usual.length ? decode.slice(0, usual.length) : usual;
}

/** Whether the samples are what files for pictures have, or the same the other way round */
function orderOf(
  decode: readonly number[],
  usual: readonly number[],
): "same" | "inverted" | "other" {
  if (decode.every((value, i) => value === usual[i])) {
    return "same";
  }

  return decode.every((value, i) => value === usual[i ^ 1]) ? "inverted" : "other";
}

const toByte = (value: number): number => Math.round(Math.min(Math.max(value, 0), 1) * 255);

function opaqueFile(picture: Picture): ImageFile {
  const { samples, space, decode } = picture;
  const { width, height, bits, components, data } = samples;
  const { plain, profile } = space;
  const order = orderOf(decode, space.ranges(bits));

  if (plain && order !== "other" && (plain === "gray" || bits >= 8)) {
    return png({
      width,
      height,
      bits,
      kind: plain,
      data: order === "same" ? data : data.map(byte => ~byte),
      profile,
    });
  }

  if (components === 1 && bits <= 8) {
    // The samples are the numbers of the colors
    return png({
      width,
      height,
      bits,
      kind: "palette",
      data,
      palette: colorsOf(space, decode, bits),
      // Palettes are always red, green and blue
      profile: plain === "gray" ? undefined : profile,
    });
  }

  return png({
    width,
    height,
    bits: 8,
    kind: plain ?? "rgb",
    data: toBytes(picture),
    profile,
  });
}

/** Red, green and blue for each value that a sample can have */
function colorsOf(space: ColorSpace, decode: readonly number[], bits: number): Uint8Array {
  const last = 2 ** bits - 1;

  return Uint8Array.from(
    Array.from({ length: last + 1 }, (_, i) =>
      space.toRgb([decode[0] + (i / last) * (decode[1] - decode[0])]).map(toByte),
    ).flat(),
  );
}

/** Gray, or red, green and blue, in a byte for each */
function toBytes(picture: Picture): Uint8Array {
  const { space, decode } = picture;
  const { plain } = space;
  const samples = picture.samples.bits === 16 ? halve(picture.samples) : picture.samples;
  const { width, height, bits, components, data, maxBytes } = samples;
  const isUsual = bits === 8 && orderOf(decode, space.ranges(bits)) === "same";

  if (plain && isUsual) {
    return data;
  }

  const out = placeFor(width * height * (plain === "gray" ? 1 : 3), maxBytes);

  if (space.convert && isUsual) {
    space.convert(data, out);

    return out;
  }

  if (components === 1 && bits <= 8) {
    const colors = colorsOf(space, decode, bits);
    let at = 0;

    forEachSample(samples, ([value]) => {
      out[at++] = colors[value * 3];

      if (plain !== "gray") {
        out[at++] = colors[value * 3 + 1];
        out[at++] = colors[value * 3 + 2];
      }
    });

    return out;
  }

  const last = 2 ** bits - 1;
  const known = new Map<number, number[]>();
  let at = 0;

  forEachSample(samples, values => {
    // Pictures have most colors more than once, and some take long to calculate
    const key = values.reduce((sum, value) => sum * (last + 1) + value, 0);
    let color = components <= MAX_KEY_COMPONENTS ? known.get(key) : undefined;

    if (!color) {
      const parts = values.map(
        (value, i) => decode[i * 2] + (value / last) * (decode[i * 2 + 1] - decode[i * 2]),
      );

      color = (plain === "gray" ? parts : space.toRgb(parts)).map(toByte);

      if (known.size < 1 << 16) {
        known.set(key, color);
      }
    }

    for (const value of color) {
      out[at++] = value;
    }
  });

  return out;
}

/** Samples of 8 bits from those of 16, for files that have no more. */
function halve(samples: Samples): Samples {
  const { data } = samples;
  const out = new Uint8Array(data.length >> 1);

  for (let i = 0; i < out.length; i++) {
    out[i] = Math.round(((data[i * 2] << 8) | data[i * 2 + 1]) / 257);
  }

  return { ...samples, bits: 8, data: out };
}

/** Give the samples of each pixel. The list is the same one each time. */
function forEachSample(
  { width, height, bits, components, data }: Samples,
  each: (values: number[]) => void,
): void {
  const size = rowSize(width, bits * components);
  const values = Array.from({ length: components }, () => 0);
  const mask = (1 << bits) - 1;

  for (let y = 0; y < height; y++) {
    const row = y * size;

    for (let x = 0; x < width; x++) {
      for (let i = 0; i < components; i++) {
        const sample = x * components + i;

        if (bits === 8) {
          values[i] = data[row + sample];
        } else if (bits === 16) {
          values[i] = (data[row + sample * 2] << 8) | data[row + sample * 2 + 1];
        } else {
          const bit = sample * bits;

          values[i] = (data[row + (bit >> 3)] >> (8 - bits - (bit & 7))) & mask;
        }
      }

      each(values);
    }
  }
}

/** Some images say which of their colors nobody can see (8.9.6.4). */
function opacityOfColors(dict: PdfDict, samples: Samples): Opacity | undefined {
  const { width, height, components } = samples;
  const hidden = Array.isArray(dict.get("Mask")) ? dict.numbers("Mask") : undefined;

  if (!hidden || hidden.length < components * 2) {
    return undefined;
  }

  const data = new Uint8Array(width * height);
  let at = 0;

  forEachSample(samples, values => {
    const isHidden = values.every(
      (value, i) => value >= hidden[i * 2] && value <= hidden[i * 2 + 1],
    );

    data[at++] = isHidden ? 0 : 255;
  });

  return { width, height, data };
}

/**
 * A file with colors and opacity. Scans have sharp letters as the opacity of a picture with fewer
 * pixels, so the file has as many as the larger one of both.
 */
function transparentFile(picture: Picture, opacity: Opacity): ImageFile {
  const { samples, space } = picture;
  const width = Math.max(samples.width, opacity.width);
  const height = Math.max(samples.height, opacity.height);
  const isGray = space.plain === "gray";
  const parts = isGray ? 1 : 3;
  const colors = toBytes(picture);
  const data = new Uint8Array(width * height * (parts + 1));
  let at = 0;

  for (let y = 0; y < height; y++) {
    const colorRow = Math.floor((y * samples.height) / height) * samples.width;
    const opacityRow = Math.floor((y * opacity.height) / height) * opacity.width;

    for (let x = 0; x < width; x++) {
      const color = (colorRow + Math.floor((x * samples.width) / width)) * parts;
      const alpha = opacity.data[opacityRow + Math.floor((x * opacity.width) / width)];

      for (let i = 0; i < parts; i++) {
        data[at++] = withoutMatte(colors[color + i], alpha, opacity.matte?.[i]);
      }

      data[at++] = alpha;
    }
  }

  return png({
    width,
    height,
    bits: 8,
    kind: isGray ? "gray-opacity" : "rgb-opacity",
    data,
    profile: space.profile,
  });
}

/** The color before it was mixed with the one behind the picture (11.6.5.3) */
const withoutMatte = (value: number, alpha: number, matte: number | undefined): number =>
  matte === undefined || alpha === 0
    ? value
    : Math.min(Math.max(Math.round(matte + ((value - matte) * 255) / alpha), 0), 255);
