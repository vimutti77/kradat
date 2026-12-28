/** Reads what a PDF has to say about a JPEG file. The file itself goes in as it is. */

import { ByteBuffer } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { PdfDict, PdfName } from "../syntax/values";
import type { ImageData } from "./image";

const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;

/** Markers of the header with the size (SOF), without those for tables between them */
const isFrameHeader = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

export function readJpeg(file: Uint8Array): ImageData {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let orientation = 1;
  let isAdobe = false;
  /** An ICC profile can be too long for one part */
  const profile: Uint8Array[] = [];

  for (let at = 2; at + 4 <= file.length;) {
    // Any number of these bytes can be in front of a marker
    if (file[at] !== 0xff || file[at + 1] === 0xff) {
      at++;
      continue;
    }

    const marker = file[at + 1];

    // Markers without data
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += 2;
      continue;
    }

    const size = view.getUint16(at + 2);
    const data = file.subarray(at + 4, at + 2 + size);

    if (isFrameHeader(marker) && data.length >= 6) {
      const [bits, , , , , components] = data;
      const colorSpace = { 1: "DeviceGray", 3: "DeviceRGB", 4: "DeviceCMYK" }[components];

      if (!colorSpace || bits !== 8) {
        throw new PdfError(
          "unsupported",
          `JPEG with ${components} components of ${bits} bits cannot be in a PDF`,
        );
      }

      return {
        width: view.getUint16(at + 7),
        height: view.getUint16(at + 5),
        dict: new PdfDict({
          ColorSpace: PdfName.of(colorSpace),
          BitsPerComponent: 8,
          Filter: PdfName.of("DCTDecode"),
          // Adobe's programs store the amount of ink the other way round, and all others
          // follow them
          Decode: components === 4 && isAdobe ? [1, 0, 1, 0, 1, 0, 1, 0] : undefined,
        }),
        data: file,
        profile: join(profile),
        orientation,
      };
    }

    if (marker === APP1) {
      orientation = readOrientation(data) ?? orientation;
    } else if (marker === APP2 && startsWith(data, "ICC_PROFILE\0")) {
      // Numbered from 1
      profile[data[12]] = data.subarray(14);
    } else if (marker === APP14) {
      isAdobe ||= startsWith(data, "Adobe");
    }

    at += 2 + size;
  }

  throw new PdfError("invalid-file", "The JPEG file is damaged: it does not tell its size");
}

const startsWith = (data: Uint8Array, text: string): boolean =>
  String.fromCharCode(...data.subarray(0, text.length)) === text;

function join(parts: readonly Uint8Array[]): Uint8Array | undefined {
  const all = new ByteBuffer();

  for (const part of parts.filter(Boolean)) {
    all.append(part);
  }

  return all.length > 0 ? all.finish() : undefined;
}

/** The tag for the orientation in the Exif data of a camera */
const ORIENTATION = 0x0112;

function readOrientation(data: Uint8Array): number | undefined {
  if (!startsWith(data, "Exif\0\0") || data.length < 14) {
    return undefined;
  }

  const view = new DataView(data.buffer, data.byteOffset + 6, data.length - 6);
  const isLittle = view.getUint16(0) === 0x4949;
  const directory = view.getUint32(4, isLittle);

  if (directory + 2 > view.byteLength) {
    return undefined;
  }

  const count = view.getUint16(directory, isLittle);

  for (let i = 0; i < count; i++) {
    const entry = directory + 2 + i * 12;

    if (entry + 12 > view.byteLength) {
      return undefined;
    }

    if (view.getUint16(entry, isLittle) === ORIENTATION) {
      const value = view.getUint16(entry + 8, isLittle);

      return value >= 1 && value <= 8 ? value : undefined;
    }
  }

  return undefined;
}
