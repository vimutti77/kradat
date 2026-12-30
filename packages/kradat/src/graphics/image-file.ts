/** Makes files of the images in PDF files (ISO 32000-1, 8.9). */

import { sameBytes } from "../syntax/bytes";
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
import { readJpeg, withProfile } from "./jpeg";
import { type DecodedImage, decodeJpeg2000 } from "./jpeg2000/jpeg2000";
import { type PngPixels, writePng } from "./write-png";

/** How to make a file of an image. */
export interface SaveImageOptions {
  /**
   * How much of its color profile is in the file. The profile says exactly what the colors are, and
   * those for printing are often longer than the picture: 500 KB and more.
   *
   * - `full`: all of it
   * - `compact`: only what programs need to show the picture, in the same colors. Of those for
   *   printing, 15 to 40 % are left. What is not there is how to make the inks of other colors
   * - `false`: nothing. The colors are different then, in each program in its own way
   *
   * Defaults to `"full"`.
   */
  attachColorProfile?: "full" | "compact" | false;
  /**
   * Give JPEG 2000 images as they are in the document, and not as PNG files. That is faster, the
   * files are smaller, and nothing is lost. But few programs open them, and the colors can be wrong
   * there, because sometimes only the document says what they are. `attachColorProfile` does not
   * change them. Stencils become PNG files in any case. Defaults to false.
   */
  keepJpeg2000?: boolean;
  /**
   * How many pixels an image can have. Each takes up to 20 bytes of memory while the file is made. Images
   * with more pixels are reported, as those that cannot be read. JPEG files have no limit, because
   * they stay as they are. Without it, that is 67 million pixels or more, depending on the colors and
   * the format, which take 1 to 2 GB.
   */
  maxPixels?: number;
}

/** An image as a file of its own. */
export interface ImageFile {
  /** The bytes of the file */
  readonly data: Uint8Array;
  /** What kind of file it is */
  readonly type: "image/jpeg" | "image/png" | "image/jp2";
  /** The usual ending of its name */
  readonly extension: "jpg" | "png" | "jp2";
  /**
   * The opacity of the picture in gray, from black for nothing to white, if it is not in `data`.
   * JPEG files cannot have it. It can have another number of pixels.
   */
  readonly opacity?: ImageFile;
  /**
   * Whether programs show the file as the negative of what the page shows. Some JPEG files are the
   * other way round, and the document says so, but not the file.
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

const NO_FILE = "\nThere is no file of it: saveImage() gives undefined";
const NO_OPACITY = "\nThe file of the picture does not have what is transparent";
const AS_STORED = "\nThe picture stays as it is in the document: a JPEG 2000 file";
const NOT_WHOLE = "\nThe file has the rest of the picture";
const WHOLE_PROFILE = "\nThe file has all of the profile";
const USUAL_LIMIT = "\nPictures can be as large as usual";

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

/** The opacity of each pixel in a byte */
interface Opacity {
  width: number;
  height: number;
  data: Uint8Array;
  /** The color that is already mixed into the picture, where one can see through it */
  matte?: number[];
}

const png = (pixels: PngPixels): ImageFile => ({
  data: writePng(pixels),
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
        ? new PdfError("too-large", `A picture takes too much memory: ${error.message}`, {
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
  { attachColorProfile, keepJpeg2000 = false, maxPixels }: SaveImageOptions = {},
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
  const load = (
    stream: PdfStream,
    outcome: string,
    isKept: boolean,
    read: (source: Source) => Picture | ImageFile,
  ): Picture | ImageFile | undefined => {
    const decoded = tryTo(() => decodeStream(stream, { maxSize: limits.bytes }), outcome);

    if (!decoded) {
      return undefined;
    }

    const isJpeg2000 = decoded.imageFilter?.name === "JPXDecode";
    const source = { ...decoded, limits, problems: [] as PdfError[] };
    const picture =
      isJpeg2000 && isKept
        ? undefined
        : tryTo(() => read(source), isJpeg2000 ? AS_STORED : outcome);

    for (const problem of picture ? source.problems : []) {
      report(problem, NOT_WHOLE, true);
    }

    return (
      picture ??
      (isJpeg2000 ? { data: decoded.data, type: "image/jp2", extension: "jp2" } : undefined)
    );
  };
  // Without the document, nobody knows that a file is a stencil
  const colors = load(image, NO_FILE, keepJpeg2000 && !dict.bool("ImageMask"), decoded =>
    readColors(dict, decoded, resources, ink, shorten),
  );
  const mask = colors && tryTo(() => maskOf(dict), NO_OPACITY);
  // A PNG file has the opacity in itself
  const isMaskKept = keepJpeg2000 && colors !== undefined && "type" in colors;
  const visible =
    mask &&
    load(mask.image, NO_OPACITY, isMaskKept && mask.isSoft, decoded =>
      readMask(mask.image.dict, decoded, mask.isSoft, shorten),
    );

  return colors && tryTo(() => joinedFile(dict, colors, visible), NO_FILE);
}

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
  return image && !dict.bool("ImageMask") ? { image, isSoft: soft !== undefined } : undefined;
}

/** A JPEG file that other programs show in the same colors */
function jpegFile(
  data: Uint8Array,
  dict: PdfDict,
  space: ColorSpace | undefined,
  shorten: Shorten,
): ImageFile {
  const own = attempt(() => readJpeg(data));
  const file = {
    data: withSameColors(data, own, space, shorten),
    type: "image/jpeg",
    extension: "jpg",
  } as const;

  return isNegative(own, dict, space) ? { ...file, isInverted: true } : file;
}

/**
 * A JPEG file with the color profile of the image, if it has another one, or none. Many programs move
 * it to the PDF file, which other programs do not see: they would show different colors.
 */
function withSameColors(
  file: Uint8Array,
  own: ImageData | undefined,
  space: ColorSpace | undefined,
  shorten: Shorten,
): Uint8Array {
  if (!own) {
    return file;
  }

  const right = attempt(() => (space?.plain ? space.profile : space?.readInkProfile?.()));
  const isRight = right && componentsOfProfile(right, own.dict.name("ColorSpace"));
  const all = isRight ? right : own.profile;
  const profile = all && shorten(all);
  const isSame = profile && own.profile ? sameBytes(profile, own.profile) : profile === own.profile;

  return isSame ? file : withProfile(file, profile);
}

/** Whether programs show a JPEG file the other way round than the PDF file asks for. */
function isNegative(
  own: ImageData | undefined,
  dict: PdfDict,
  space: ColorSpace | undefined,
): boolean {
  if (space?.components === 1) {
    // Programs show it in gray, from black to white. A single ink goes from white to dark
    const [first, last] = readDecode(dict, space, 8).map(value =>
      space.toRgb([value]).reduce((sum, part) => sum + part),
    );

    return first > last;
  }

  // Adobe's programs store four inks the other way round. Other programs know that, but PDF files
  // have to say it
  return isReversed(dict) !== (own !== undefined && isReversed(own.dict));
}

/** The image without its opacity. */
function readColors(
  dict: PdfDict,
  decoded: Source,
  resources: PdfDict | undefined,
  ink: Ink,
  shorten: Shorten,
): Picture | ImageFile {
  const readSpace = (): ColorSpace => readColorSpace(dict.raw("ColorSpace"), resources);

  if (decoded.imageFilter?.name === "DCTDecode") {
    return jpegFile(decoded.data, dict, attempt(readSpace), shorten);
  }

  if (dict.bool("ImageMask")) {
    const color = ink.color.map(toByte);

    // Where its samples are 1, there is nothing. Both have the same color, for programs that mix
    // pixels with those next to them
    return png({
      ...readSamples(dict, decoded, 1),
      kind: "palette",
      palette: Uint8Array.from([...color, ...color]),
      profile: ink.profile && shorten(ink.profile),
      opacity: isReversed(dict) ? Uint8Array.of(0, 255) : Uint8Array.of(255, 0),
    });
  }

  const readShorter = (): ColorSpace => {
    const space = readSpace();

    return { ...space, profile: space.profile && shorten(space.profile) };
  };

  // JPEG 2000 files can say themselves what their colors are
  return decoded.imageFilter?.name === "JPXDecode"
    ? readJpeg2000(dict, decoded, attempt(readShorter))
    : readPicture(dict, decoded, readShorter());
}

/** The image together with its opacity, in one file if that is possible. */
function joinedFile(
  dict: PdfDict,
  picture: Picture | ImageFile,
  mask: Picture | ImageFile | undefined,
): ImageFile {
  if ("type" in picture) {
    return mask ? { ...picture, opacity: "type" in mask ? mask : opaqueFile(mask) } : picture;
  }

  const { samples, space } = picture;

  if (mask && ("type" in mask || isTooLarge(samples, mask.samples))) {
    return { ...opaqueFile(picture), opacity: "type" in mask ? mask : opaqueFile(mask) };
  }

  if (mask) {
    const matte = dict.stream("SMask")?.dict.numbers("Matte");

    return transparentFile(picture, {
      ...mask.samples,
      data: toBytes(mask),
      matte:
        matte?.length === space.components
          ? (space.plain ? matte : space.toRgb(matte)).map(toByte)
          : undefined,
    });
  }

  const opacity = picture.opacity ?? opacityOfColors(dict, samples);

  if (opacity && isTooLarge(samples, samples)) {
    return { ...opaqueFile(picture), opacity: png({ ...opacity, bits: 8, kind: "gray" }) };
  }

  return opacity ? transparentFile(picture, opacity) : opaqueFile(picture);
}

function checkSize(size: number, maxBytes: number): void {
  if (size > maxBytes) {
    throw new PdfError(
      "too-large",
      `A picture has ${size} bytes. A larger \`maxPixels\` allows more`,
    );
  }
}

/** Make place for the bytes of a picture. */
function placeFor(size: number, maxBytes: number): Uint8Array {
  checkSize(size, maxBytes);

  return new Uint8Array(size);
}

export const isReversed = (dict: PdfDict): boolean => dict.numbers("Decode")?.[0] === 1;

const isTooLarge = (first: Samples, second: Samples): boolean =>
  Math.max(first.width, second.width) * Math.max(first.height, second.height) > MAX_JOINED_PIXELS;

/** What can be seen of another image, in gray, or as the file that it is. */
function readMask(
  dict: PdfDict,
  decoded: Source,
  isSoft: boolean,
  shorten: Shorten,
): Picture | ImageFile {
  if (decoded.imageFilter?.name === "DCTDecode") {
    return jpegFile(decoded.data, dict, GRAY, shorten);
  }

  if (isSoft) {
    return decoded.imageFilter?.name === "JPXDecode"
      ? readJpeg2000(dict, decoded, GRAY)
      : readPicture(dict, decoded, GRAY);
  }

  // In a stencil, 1 is what cannot be seen (8.9.6.3)
  return { ...readPicture(dict, decoded, GRAY), decode: isReversed(dict) ? [0, 1] : [1, 0] };
}

const OWN_SPACES = { gray: GRAY, rgb: RGB, cmyk: CMYK };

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
    throw new PdfError("invalid-file", "A picture of the PDF file does not tell its size");
  }

  if (limits.pixels !== undefined && width * height > limits.pixels) {
    throw new PdfError(
      "too-large",
      `A picture has ${width} × ${height} pixels. A larger \`maxPixels\` allows it`,
    );
  }

  const size = rowSize(width, bits * components) * height;
  let samples = data;

  checkSize(size, maxBytes);

  if (filter?.name === "CCITTFaxDecode") {
    const columns = Math.max(1, filter.params?.number("Columns") ?? 1728);

    samples = placeFor(rowSize(columns, 1) * height, maxBytes).fill(0xff);

    if (!decodeFax(data, filter.params, columns, samples).isWhole) {
      problems.push(new PdfError("invalid-file", "Rows of a fax picture are damaged or missing"));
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
    throw new PdfError("unsupported", `Pictures with ${filter.name} cannot be read`);
  }

  if (samples.length === 0 || size - samples.length > MAX_LOST_BYTES) {
    throw new PdfError("invalid-file", "A picture of the PDF file has no pixels");
  }

  if (samples.length < size) {
    // The end of it is lost
    problems.push(new PdfError("invalid-file", "A picture of the PDF file ends too early"));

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
