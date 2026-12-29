/** Reads JPEG 2000 images (ISO 15444-1). */

import type { PdfError } from "../../syntax/errors";
import { damaged } from "./errors";
import { COLOR_COUNTS, type Picture, readChannels, readPicture } from "./jp2";
import type { Plane } from "./tile";

type Samples = Uint8Array | Uint16Array;

export interface DecodedImage {
  width: number;
  height: number;
  /** How many bits each number has: 1 to 16 */
  bits: number;
  /** The numbers of each pixel, row by row from the top. Up to 8 bits, they are bytes */
  samples: Samples;
  /** Which colors they are, if they are not those that the document asks for */
  colors?: "gray" | "rgb" | "cmyk";
  /** What can be seen of each pixel, from 0 to 255, if the file says so */
  opacity?: Uint8Array;
  /** What is wrong, if a part of the image is not there */
  problem?: PdfError;
}

/**
 * Read an image.
 *
 * @param components How many numbers a color has in the document. The image has colors of its own
 *   if there are fewer in the file, or if the document does not say what they are
 * @param maxPixels Without it, as many as take about 1 GB of memory
 */
export function decodeJpeg2000(
  file: Uint8Array,
  components = Infinity,
  maxPixels?: number,
): DecodedImage {
  const picture = readPicture(file, maxPixels);
  const { width, height, problem } = picture;
  const { colors, opacity, space } = readChannels(picture);
  // The document can have the palette, and then that of the file does not count
  const known = components === 1 && picture.planes.length === 1 ? picture.planes : colors;
  const isOwn = known.length < components;
  const planes = known.slice(0, isOwn ? COLOR_COUNTS[space] : components);

  if (planes.length === 0) {
    throw damaged("it has no colors");
  }

  const bits = Math.max(...planes.map(plane => plane.bits));
  const samples = joinPlanes(picture, planes, bits);

  // Documents call them red, green and blue as well
  if (planes.length === 3 && space === "ycc") {
    toRgb(samples, bits);
  }

  return {
    width,
    height,
    bits,
    samples,
    colors: isOwn ? (space === "ycc" ? "rgb" : space) : undefined,
    opacity: opacity && joinPlanes(picture, [opacity], 8),
    problem,
  };
}

/** Put the numbers of planes next to each other, all with as many pixels and bits. */
function joinPlanes(picture: Picture, planes: readonly Plane[], bits: 8): Uint8Array;
function joinPlanes(picture: Picture, planes: readonly Plane[], bits: number): Samples;
function joinPlanes(
  { width, height, left, top }: Picture,
  planes: readonly Plane[],
  bits: number,
): Samples {
  const count = planes.length;
  const all = new (bits > 8 ? Uint16Array : Uint8Array)(width * height * count);

  for (const [i, plane] of planes.entries()) {
    const { samples } = plane;
    const factor = (2 ** bits - 1) / (2 ** plane.bits - 1);
    const columns = placesOf(width, left, plane.across, plane.width);
    const rows = placesOf(height, top, plane.down, plane.height);
    let to = i;

    for (let y = 0; y < height; y++) {
      const row = rows[y] * plane.width;

      for (let x = 0; x < width; x++) {
        const value = samples[row + columns[x]];

        all[to] = factor === 1 ? value : Math.round(value * factor);
        to += count;
      }
    }
  }

  return all;
}

/** Which number of a plane is for each pixel of a row or a column, if it has fewer of them. */
function placesOf(count: number, start: number, step: number, length: number): Uint32Array {
  const first = Math.ceil(start / step);

  return Uint32Array.from({ length: count }, (_, i) =>
    Math.min(Math.max(Math.floor((start + i) / step) - first, 0), length - 1),
  );
}

/** Make red, green and blue of the brightness and how two colors are different from it. */
function toRgb(samples: Samples, bits: number): void {
  const middle = 2 ** (bits - 1);
  const last = 2 ** bits - 1;

  for (let i = 0; i < samples.length; i += 3) {
    // Assigning rounds down
    const light = samples[i] + 0.5;
    const blue = samples[i + 1] - middle;
    const red = samples[i + 2] - middle;

    samples[i] = clamp(light + 1.402 * red, last);
    samples[i + 1] = clamp(light - 0.344136 * blue - 0.714136 * red, last);
    samples[i + 2] = clamp(light + 1.772 * blue, last);
  }
}

const clamp = (value: number, last: number): number =>
  value < 0 ? 0 : value > last ? last : value;
