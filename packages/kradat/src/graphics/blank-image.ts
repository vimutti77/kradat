/** Takes parts out of the images in PDF files (ISO 32000-1, 8.9). */

import { PdfError } from "../syntax/errors";
import { decodeStream, DEFAULT_MAX_DECODED_SIZE } from "../syntax/filters";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import { blankJpeg } from "./blank-jpeg";
import { readColorSpace } from "./color-space";
import { compressPixels, predictorParameters, rowSize } from "./compress-pixels";
import { isReversed, readSamples } from "./image-file";
import type { Rows } from "./region";

/** Entries that can have the picture once more, or tell about it */
export const COPIES = ["AF", "Alternates", "Metadata", "OPI", "PieceInfo"];

/** An image without the pixels in some parts of it. `add` puts its masks into the document. */
export function blankImage(
  image: PdfStream,
  resources: PdfDict | undefined,
  rows: Rows,
  add: (mask: PdfStream) => PdfRef,
): PdfStream {
  const dict = image.dict.clone();
  const decoded = decodeStream(image);
  const { imageFilter: filter } = decoded;

  for (const key of COPIES) {
    dict.delete(key);
  }

  // The shape of a picture can say what is on it
  for (const key of ["SMask", "Mask"]) {
    const mask = dict.stream(key);

    if (mask) {
      dict.set(key, add(blankImage(mask, resources, rows, add)));
    }
  }

  if (filter?.name === "DCTDecode") {
    dict.set("Filter", PdfName.of("DCTDecode")).set("DecodeParms", filter.params);

    return new PdfStream(dict, blankJpeg(decoded.data, rows));
  }

  if (filter && filter.name !== "CCITTFaxDecode") {
    throw new PdfError(
      "unsupported",
      `A part of a picture with ${filter.name} cannot be removed, only all of it`,
    );
  }

  const isStencil = dict.bool("ImageMask") === true;
  const { components } = isStencil
    ? { components: 1 }
    : readColorSpace(dict.raw("ColorSpace"), resources);
  const limits = { pixels: undefined, bytes: DEFAULT_MAX_DECODED_SIZE };
  const samples = readSamples(dict, { ...decoded, limits, problems: [] }, components);
  const { width, height, bits } = samples;
  const size = rowSize(width, bits * components);
  const data = samples.data.slice();
  // What cannot be seen in a mask. The others get their first color, which is black most often
  const blank = isStencil !== isReversed(dict);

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

  dict
    .set("Filter", PdfName.of("FlateDecode"))
    .set("DecodeParms", predictorParameters(width, components, bits));

  if (!isStencil) {
    dict.set("BitsPerComponent", bits);
  }

  return new PdfStream(dict, compressPixels(data, width, height, bits * components));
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
