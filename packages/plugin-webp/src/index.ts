/** Lets Kradat draw WebP images, with a decoder of our own. */

import { type DecodedImage, PdfError, type PdfPlugin } from "kradat";

import { type AnimationCanvas, isWebp, readWebp } from "./container";
import { Decoder } from "./decoder";

export interface WebpOptions {
  /**
   * The quality of photos in the document, from 1 to 100. PDF files cannot contain WebP images, so
   * the plugin converts lossy WebP images, such as most photos, into JPEG. A higher quality means
   * larger files. The option has no effect on lossless WebP images, which keep every pixel exactly.
   * Defaults to 80.
   */
  quality?: number;
  /**
   * Whether photos keep every pixel exactly as well. The plugin then does not convert them into
   * JPEG, and they take up to ten times as many bytes as the WebP file. This cannot be used together
   * with `quality`. Defaults to false.
   */
  lossless?: boolean;
}

let decoder: Promise<Decoder> | undefined;

/**
 * Create a plugin that draws WebP images with `drawImage()`, also in browsers. The decoder is
 * included in the package, and starts when you call this function. If an image is animated, the
 * plugin draws its first frame.
 *
 * @example
 * const pdf = k.createPdf({ plugins: [await webp()] });
 */
export async function webp(options: WebpOptions = {}): Promise<PdfPlugin> {
  const quality = qualityOf(options);

  decoder ??= Decoder.start();

  const started = await decoder;

  return {
    name: "webp",
    imageDecoder: { canDecode: isWebp, decode: file => decode(started, file, quality) },
  };
}

/** What the options say, or 0 for all pixels. */
function qualityOf(options: WebpOptions): number {
  // Without TypeScript, it can be anything
  const { quality, lossless = false }: WebpOptions = Object(options);

  if (typeof lossless !== "boolean") {
    throw new PdfError(
      "invalid-use",
      `The option lossless has to be true or false, and cannot be ${JSON.stringify(lossless)}`,
    );
  }

  if (quality !== undefined && !(Number.isInteger(quality) && quality >= 1 && quality <= 100)) {
    throw new PdfError(
      "invalid-use",
      `The option quality has to be a whole number from 1 to 100, and cannot be ${JSON.stringify(quality)}`,
    );
  }

  if (lossless && quality !== undefined) {
    throw new PdfError(
      "invalid-use",
      "The options lossless and quality cannot be used together. With lossless, images keep every pixel exactly",
    );
  }

  return lossless ? 0 : (quality ?? 80);
}

function decode(decoder: Decoder, file: Uint8Array, quality: number): DecodedImage {
  const { data, isLossless, opacity, canvas, colorProfile, orientation } = readWebp(file);
  const info = { colorProfile, orientation };

  // Blocks of a JPEG file cannot start everywhere, so a part of a picture needs its pixels
  if (!isLossless && quality > 0 && !canvas) {
    return { ...info, ...decoder.convertLossy(data, quality, opacity) };
  }

  const pixels = isLossless ? decoder.readLossless(data) : decoder.readLossy(data, opacity);

  return { ...info, ...(canvas ? placeOn(canvas, pixels) : pixels) };
}

/** Put a part of a picture at its place. Around it, the picture is transparent. */
function placeOn(
  canvas: AnimationCanvas,
  { width, height, rgba }: { width: number; height: number; rgba: Uint8Array },
): { width: number; height: number; rgba: Uint8Array } {
  const all = new Uint8Array(canvas.width * canvas.height * 4);
  const columns = Math.max(0, Math.min(width, canvas.width - canvas.x));

  for (let row = 0; row < height && canvas.y + row < canvas.height; row++) {
    const from = row * width * 4;

    all.set(
      rgba.subarray(from, from + columns * 4),
      ((canvas.y + row) * canvas.width + canvas.x) * 4,
    );
  }

  return { width: canvas.width, height: canvas.height, rgba: all };
}
