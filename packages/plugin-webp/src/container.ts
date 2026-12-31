/** Takes WebP files apart (RFC 9649, 2). The pixels are in one of their parts, and `decoder.ts` reads those. */

/** What a file has to say about its picture */
export interface WebpFile {
  /** The data of the picture */
  data: Uint8Array;
  /** Whether nothing of the picture was lost when the file was made */
  isLossless: boolean;
  /** The opacity of a picture that lost something. The others have it in their pixels */
  opacity?: Uint8Array | undefined;
  /** The canvas that this picture is only a part of. Undefined if it is all of it, as always without animation */
  canvas?: AnimationCanvas | undefined;
  /** An ICC profile */
  colorProfile?: Uint8Array | undefined;
  /** How to turn it: 1 to 8, as in Exif */
  orientation?: number | undefined;
}

export interface AnimationCanvas {
  width: number;
  height: number;
  /** Where the picture is on it */
  x: number;
  y: number;
}

/** The file has a header of 12 bytes, a chunk one of 8, and the part of an animation has 16 bytes about itself */
const FILE_HEADER = 12;
const CHUNK_HEADER = 8;
const FRAME_HEADER = 16;

const textAt = (file: Uint8Array, at: number): string =>
  String.fromCharCode(...file.subarray(at, at + 4));

export const isWebp = (file: Uint8Array): boolean =>
  textAt(file, 0) === "RIFF" && textAt(file, 8) === "WEBP";

/**
 * The first chunk of each kind. If the end of a file is missing, the last one is shorter than it says.
 *
 * The data of a picture says itself where it ends. As in browsers, it goes on up to the end of the file here, so a wrong
 * size of its chunk does no harm.
 */
function chunksOf(file: Uint8Array, start: number): Map<string, Uint8Array> {
  const view = new DataView(file.buffer, file.byteOffset, file.length);
  const chunks = new Map<string, Uint8Array>();

  for (let at = start; at + CHUNK_HEADER <= file.length;) {
    const name = textAt(file, at);
    const size = view.getUint32(at + 4, true);

    if (!chunks.has(name)) {
      const end = name === "VP8 " || name === "VP8L" ? file.length : at + CHUNK_HEADER + size;

      chunks.set(name, file.subarray(at + CHUNK_HEADER, end));
    }

    // They always start at an even place
    at += CHUNK_HEADER + size + (size & 1);
  }

  return chunks;
}

/** Take a file apart. Of an animation, it gives the first picture. */
export function readWebp(file: Uint8Array): WebpFile {
  const chunks = chunksOf(file, FILE_HEADER);
  const animated = chunks.get("ANMF");
  const header = chunks.get("VP8X");
  const parts = animated ? chunksOf(animated, FRAME_HEADER) : chunks;
  const lossless = parts.get("VP8L");
  const data = lossless ?? parts.get("VP8 ");

  if (!data) {
    throw new Error("The file contains no image");
  }

  return {
    data,
    isLossless: lossless !== undefined,
    opacity: parts.get("ALPH"),
    canvas: animated && header && header.length >= 10 ? readCanvas(animated, header) : undefined,
    colorProfile: chunks.get("ICCP"),
    orientation: readOrientation(chunks.get("EXIF")),
  };
}

const u24 = (data: Uint8Array, at: number): number =>
  data[at] | (data[at + 1] << 8) | (data[at + 2] << 16);

/** All sizes are one less than they mean, and places are divided by two (2.7.1.1). */
function readCanvas(animated: Uint8Array, header: Uint8Array): AnimationCanvas | undefined {
  const width = u24(header, 4) + 1;
  const height = u24(header, 7) + 1;

  return u24(animated, 6) + 1 === width && u24(animated, 9) + 1 === height
    ? undefined
    : { width, height, x: u24(animated, 0) * 2, y: u24(animated, 3) * 2 };
}

const ORIENTATION = 0x0112;

/** What the first directory of the Exif data says about how to turn the picture */
function readOrientation(exif: Uint8Array | undefined): number | undefined {
  if (!exif) {
    return undefined;
  }

  // Some programs write the name in front that this has in JPEG files
  const data = textAt(exif, 0) === "Exif" ? exif.subarray(6) : exif;
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  const isLittle = data[0] === 0x49;
  const directory = data.length >= 8 ? view.getUint32(4, isLittle) : Infinity;
  const count = directory + 2 <= data.length ? view.getUint16(directory, isLittle) : 0;

  for (let i = 0, at = directory + 2; i < count && at + 12 <= data.length; i++, at += 12) {
    if (view.getUint16(at, isLittle) === ORIENTATION) {
      const value = view.getUint16(at + 8, isLittle);

      return value >= 1 && value <= 8 ? value : undefined;
    }
  }

  return undefined;
}
