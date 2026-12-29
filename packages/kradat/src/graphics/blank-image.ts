/** Takes parts out of the images in PDF files (ISO 32000-1, 8.9). */

import { PdfError } from "../syntax/errors";
import { decodeStream, DEFAULT_MAX_DECODED_SIZE } from "../syntax/filters";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import { blankJpeg } from "./blank-jpeg";
import { CMYK, type ColorSpace, GRAY, readColorSpace, RGB } from "./color-space";
import { compressPixels, predictorParameters, rowSize } from "./compress-pixels";
import {
  attempt,
  isReversed,
  readJpeg2000,
  readSamples,
  type Samples,
  type Source,
} from "./image-file";
import type { Rows } from "./region";

/** Entries that can have the picture once more, or tell about it */
export const COPIES = ["AF", "Alternates", "Metadata", "OPI", "PieceInfo"];

/** What documents call the colors that JPEG 2000 files can say themselves */
const NAMES = new Map([
  [GRAY, "DeviceGray"],
  [RGB, "DeviceRGB"],
  [CMYK, "DeviceCMYK"],
]);

/** What to take out of an image, and what it needs for that */
interface Blanking {
  resources: PdfDict | undefined;
  rows: Rows;
  /** Put a mask into the document */
  add: (mask: PdfStream) => PdfRef;
  /** Tell that the image is damaged, and only the rest of it can stay */
  warn: (problem: PdfError) => void;
}

/** An image without the pixels in some parts of it. */
export function blankImage(image: PdfStream, blanking: Blanking): PdfStream {
  const { resources, rows, add, warn } = blanking;
  const dict = image.dict.clone();
  const decoded = decodeStream(image);
  const { imageFilter: filter } = decoded;

  for (const key of COPIES) {
    dict.delete(key);
  }

  if (filter?.name === "DCTDecode") {
    blankMasks(dict, blanking);
    dict.set("Filter", PdfName.of("DCTDecode")).set("DecodeParms", filter.params);

    return new PdfStream(dict, blankJpeg(decoded.data, rows));
  }

  const isStencil = dict.bool("ImageMask") === true;
  const limits = { pixels: undefined, bytes: DEFAULT_MAX_DECODED_SIZE };
  const source: Source = { ...decoded, limits, problems: [] };
  const space = () => readColorSpace(dict.raw("ColorSpace"), resources);
  const samples =
    filter?.name === "JPXDecode" && !isStencil
      ? withoutJpeg2000(dict, source, attempt(space))
      : readSamples(dict, source, isStencil ? 1 : space().components);
  const { width, height, bits, components } = samples;
  const size = rowSize(width, bits * components);
  const data = samples.data.slice();
  // What cannot be seen in a mask. The others get their first color, which is black most often
  const blank = isStencil !== isReversed(dict);

  source.problems.forEach(warn);
  blankMasks(dict, blanking);

  for (let y = 0; y < height; y++) {
    for (const [from, to] of rows(y / height, (y + 1) / height)) {
      const start = Math.max(Math.floor(from * width), 0);
      const end = Math.min(Math.ceil(to * width), width);

      setBits(
        data,
        y * size * 8 + start * bits * components,
        (end - start) * bits * components,
        blank,
      );
    }
  }

  // JPEG 2000 files have a size of their own (7.4.9)
  dict
    .set("Width", width)
    .set("Height", height)
    .set("Filter", PdfName.of("FlateDecode"))
    .set("DecodeParms", predictorParameters(width, components, bits));

  if (!isStencil) {
    dict.set("BitsPerComponent", bits);
  }

  return new PdfStream(dict, compressPixels(data, width, height, bits * components));
}

/** The shape of a picture can say what is on it */
function blankMasks(dict: PdfDict, blanking: Blanking): void {
  for (const key of ["SMask", "Mask"]) {
    const mask = dict.stream(key);

    if (mask) {
      dict.set(key, blanking.add(blankImage(mask, blanking)));
    }
  }
}

/** The samples of a JPEG 2000 file. The document has to say then what only the file has said (7.4.9). */
function withoutJpeg2000(dict: PdfDict, source: Source, space: ColorSpace | undefined): Samples {
  const picture = readJpeg2000(dict, source, space);
  const { samples, decode, opacity } = picture;
  const name = picture.space === space ? undefined : NAMES.get(picture.space);
  const isUsual = picture.space.ranges(samples.bits).every((value, i) => value === decode[i]);

  if (name) {
    dict.set("ColorSpace", PdfName.of(name));
  }

  dict.set("Decode", isUsual ? undefined : [...decode]).delete("SMaskInData");

  if (opacity && !dict.stream("SMask") && !dict.stream("Mask")) {
    const { width, height, data, matte } = opacity;
    const mask = new PdfDict({
      Type: PdfName.of("XObject"),
      Subtype: PdfName.of("Image"),
      Width: width,
      Height: height,
      ColorSpace: PdfName.of("DeviceGray"),
      BitsPerComponent: 8,
      Matte: matte && Array.from({ length: samples.components }, () => 0),
    });

    dict.set("SMask", new PdfStream(mask, data));
  }

  return samples;
}

function setBits(data: Uint8Array, start: number, count: number, value: boolean): void {
  for (let at = start; at < start + count;) {
    // Too many bits for the operators that work with bits
    const [byte, bit] = [Math.floor(at / 8), at % 8];
    const length = Math.min(8 - bit, start + count - at);

    if (length === 8) {
      const whole = Math.floor((start + count - at) / 8);

      data.fill(value ? 0xff : 0, byte, byte + whole);
      at += whole * 8;
      continue;
    }

    const mask = ((1 << length) - 1) << (8 - bit - length);

    data[byte] = value ? data[byte] | mask : data[byte] & ~mask;
    at += length;
  }
}
