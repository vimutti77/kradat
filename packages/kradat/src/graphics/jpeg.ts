/** Reads what a PDF has to say about a JPEG file. The file itself goes in as it is, and comes out so. */

import { ascii, ByteBuffer } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { PdfDict, PdfName } from "../syntax/values";
import { dpiOf, type ImageData } from "./image";

const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;
/** The pixels are behind it (SOS) */
const SCAN = 0xda;

/** Markers of the header with the size (SOF), without those for tables between them */
const isFrameHeader = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

const PROFILE = "ICC_PROFILE\0";
/** A segment has 65,535 bytes: its size, the name, two numbers, and this much of a profile */
const PROFILE_PART = 65_519;

/** A part of the header */
interface Segment {
  marker: number;
  /** From its marker to the next one */
  start: number;
  end: number;
  data: Uint8Array;
}

const isProfile = ({ marker, data }: Segment): boolean =>
  marker === APP2 && startsWith(data, PROFILE);

function* segmentsOf(file: Uint8Array): Generator<Segment> {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);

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

    const end = at + 2 + view.getUint16(at + 2);

    yield { marker, start: at, end, data: file.subarray(at + 4, end) };
    at = end;
  }
}

export function readJpeg(file: Uint8Array): ImageData {
  let orientation = 1;
  let dpi: number | undefined;
  let cameraDpi: number | undefined;
  let isAdobe = false;
  /** An ICC profile can be too long for one part */
  const profile: Uint8Array[] = [];

  for (const segment of segmentsOf(file)) {
    const { marker, data } = segment;

    if (isFrameHeader(marker) && data.length >= 6) {
      const [bits, high, low, wide, narrow, components] = data;
      const colorSpace = { 1: "DeviceGray", 3: "DeviceRGB", 4: "DeviceCMYK" }[components];

      if (!colorSpace || bits !== 8) {
        throw new PdfError(
          "unsupported",
          `A JPEG file with ${components} components of ${bits} bits cannot be in a PDF`,
        );
      }

      const isWhole = hasEnd(file, segment.end);

      if (!isWhole && !hasScan(file)) {
        throw new PdfError("invalid-file", "The JPEG file is damaged: it has no pixels");
      }

      return {
        width: (wide << 8) | narrow,
        height: (high << 8) | low,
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
        // Whoever wrote the file wrote the first one, and often left what the camera said
        dpi: dpi ?? cameraDpi,
        missing: isWhole ? undefined : "perhaps",
      };
    }

    if (marker === APP0 && startsWith(data, "JFIF\0")) {
      const [unit, high, low, tall, short] = data.subarray(7);

      // 0 only tells the proportions of a pixel (ITU-T T.871, 10.1)
      dpi = dpiOf((high << 8) | low, (tall << 8) | short, [0, 1, CM_PER_INCH][unit] ?? 0);
    } else if (marker === APP1) {
      const exif = readExif(data);

      orientation = exif?.orientation ?? orientation;
      cameraDpi = exif?.dpi ?? cameraDpi;
    } else if (isProfile(segment)) {
      // Numbered from 1
      profile[data[12]] = data.subarray(14);
    } else if (marker === APP14) {
      isAdobe ||= startsWith(data, "Adobe");
    }
  }

  throw new PdfError("invalid-file", "The JPEG file is damaged: its size is missing");
}

function hasScan(file: Uint8Array): boolean {
  for (const { marker } of segmentsOf(file)) {
    if (marker === SCAN) {
      return true;
    }
  }

  return false;
}

/** Whether there is the marker for the end (EOI) after the header. Pictures in the header have one, too. */
function hasEnd(file: Uint8Array, headerEnd: number): boolean {
  for (let at = file.lastIndexOf(0xd9); at > headerEnd; at = file.lastIndexOf(0xd9, at - 1)) {
    if (file[at - 1] === 0xff) {
      return true;
    }
  }

  return false;
}

/**
 * Whether the first component is how bright a pixel is, and the next two are its color. Most files are
 * like that, but not all of them say so.
 *
 * @param given What the document says about it, which only counts if the file says nothing (ISO 32000-1,
 * table 13)
 */
export function isLightAndColor(file: Uint8Array, given?: number): boolean {
  let adobe: number | undefined;

  for (const { marker, data } of segmentsOf(file)) {
    if (marker === APP14 && startsWith(data, "Adobe")) {
      adobe = data[11];
    } else if (isFrameHeader(marker)) {
      const [, , , , , count, first, , , second, , , third] = data;

      if (count < 3) {
        return false;
      }

      if (adobe !== undefined) {
        return adobe !== 0;
      }

      // Some programs only say it with the names of the components
      const isNamed = String.fromCharCode(first, second, third) === "RGB";

      return !isNamed && (given === undefined ? count === 3 : given !== 0);
    }
  }

  return false;
}

/** The file with this color profile, or with none, and without the one that it has (ICC.1, B.4). */
export function withProfile(file: Uint8Array, profile: Uint8Array = new Uint8Array()): Uint8Array {
  const count = Math.ceil(profile.length / PROFILE_PART);

  if (count > 255) {
    // Longer than 16 MB, and there is only a byte for the number of parts
    return file;
  }

  const out = new ByteBuffer(file.length + profile.length + count * 18);
  let isAdded = false;
  let done = 0;

  for (const segment of segmentsOf(file)) {
    const { marker, start, end } = segment;

    if (isProfile(segment)) {
      out.append(file.subarray(done, start));
      done = end;
    } else if (!isAdded && (marker & 0xf0) !== 0xe0) {
      // Behind the parts for programs, because some of those have to be the first ones
      out.append(file.subarray(done, start));
      done = start;
      isAdded = true;

      for (let i = 0; i < count; i++) {
        const part = profile.subarray(i * PROFILE_PART, (i + 1) * PROFILE_PART);
        const size = part.length + 16;

        out.append(Uint8Array.of(0xff, APP2, size >> 8, size));
        out.append(ascii(PROFILE));
        out.append(Uint8Array.of(i + 1, count));
        out.append(part);
      }
    }

    if (isFrameHeader(marker)) {
      break;
    }
  }

  out.append(file.subarray(done));

  return out.finish();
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

const CM_PER_INCH = 2.54;

/** Tags in the Exif data of a camera */
const Tag = {
  Orientation: 0x0112,
  XResolution: 0x011a,
  YResolution: 0x011b,
  ResolutionUnit: 0x0128,
};

/** What the first directory of the Exif data says about how to show a picture */
function readExif(data: Uint8Array): { orientation?: number; dpi?: number } | undefined {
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
  const found = new Map<number, number>();

  for (let i = 0; i < count; i++) {
    const entry = directory + 2 + i * 12;

    // What comes before the end of damaged data still counts
    if (entry + 12 > view.byteLength) {
      break;
    }

    const tag = view.getUint16(entry, isLittle);

    if (tag === Tag.Orientation || tag === Tag.ResolutionUnit) {
      found.set(tag, view.getUint16(entry + 8, isLittle));
    } else if (tag === Tag.XResolution || tag === Tag.YResolution) {
      // Two numbers somewhere else: one divided by the other
      const place = view.getUint32(entry + 8, isLittle);

      if (place + 8 <= view.byteLength) {
        found.set(tag, view.getUint32(place, isLittle) / view.getUint32(place + 4, isLittle));
      }
    }
  }

  const orientation = found.get(Tag.Orientation) ?? 0;
  // Inches, if it does not say it. 1 only tells the proportions of a pixel
  const perInch = [0, 0, 1, CM_PER_INCH][found.get(Tag.ResolutionUnit) ?? 2] ?? 0;

  return {
    orientation: orientation >= 1 && orientation <= 8 ? orientation : undefined,
    dpi: dpiOf(found.get(Tag.XResolution) ?? 0, found.get(Tag.YResolution) ?? 0, perInch),
  };
}
