/** Reads JPEG 2000 images (ISO 15444-1) for Kradat. */

import type { DecodedImage, DecodedSamples, PdfPlugin } from "kradat";

import { COLOR_COUNTS, isJpeg2000, type Picture, readChannels, readPicture } from "./jp2";
import type { Plane } from "./tile";

type Samples = Uint8Array | Uint16Array;

/**
 * JPEG 2000 images: `page.drawImage()` takes them, and `toFile()` of images in documents gives PNG
 * files of them.
 *
 * @example
 * const pdf = await PdfDocument.load(file, { plugins: [jpeg2000()] });
 */
export function jpeg2000(): PdfPlugin {
  return {
    name: "jpeg2000",
    imageDecoder: { canDecode: isJpeg2000, decode, decodeSamples },
  };
}

function decode(file: Uint8Array): DecodedImage {
  const picture = readPicture(file);
  const { colors, opacity, isMultiplied, space } = readChannels(picture);
  const { width, height } = picture;
  const count = COLOR_COUNTS[space];
  const samples = joinPlanes(picture, colors.slice(0, count), 8);
  const alphas = opacity && joinPlanes(picture, [opacity], 8);
  const rgba = new Uint8Array(width * height * 4);
  // All of them are the same in gray
  const [green, blue] = count === 1 ? [0, 0] : [1, 2];

  if (space === "ycc") {
    toRgb(samples, 8);
  } else if (space === "cmyk") {
    mixBlack(samples);
  }

  for (let from = 0, to = 0; to < rgba.length; from += count, to += 4) {
    rgba[to] = samples[from];
    rgba[to + 1] = samples[from + green];
    rgba[to + 2] = samples[from + blue];
    rgba[to + 3] = 255;
  }

  if (alphas) {
    addOpacity(rgba, alphas, isMultiplied);
  }

  return { width, height, rgba };
}

/** Make red, green and blue of inks, by the simple formula (ISO 32000-1, 10.3.5). */
function mixBlack(inks: Uint8Array): void {
  for (let i = 0; i < inks.length; i += 4) {
    const light = 255 - inks[i + 3];

    inks[i] = Math.max(light - inks[i], 0);
    inks[i + 1] = Math.max(light - inks[i + 1], 0);
    inks[i + 2] = Math.max(light - inks[i + 2], 0);
  }
}

/** @param isMultiplied Whether the colors are already darker by it */
function addOpacity(rgba: Uint8Array, opacity: Uint8Array, isMultiplied: boolean): void {
  for (let i = 0; i < opacity.length; i++) {
    const alpha = opacity[i];

    rgba[i * 4 + 3] = alpha;

    if (isMultiplied && alpha > 0) {
      for (let part = i * 4; part < i * 4 + 3; part++) {
        rgba[part] = Math.min(Math.round((rgba[part] * 255) / alpha), 255);
      }
    }
  }
}

function decodeSamples(file: Uint8Array, components: number): DecodedSamples | undefined {
  const picture = readPicture(file);
  const { colors, opacity, space } = readChannels(picture);
  // If the document has colors for the numbers of the file, those of the file do not count
  const hasOwnColors = components === 1 && picture.planes.length === 1;
  const planes = (hasOwnColors ? picture.planes : colors).slice(0, components);

  if (planes.length < components) {
    return undefined;
  }

  const bits = Math.max(...planes.map(plane => plane.bits));
  const samples = joinPlanes(picture, planes, bits);

  if (components === 3 && space === "ycc") {
    toRgb(samples, bits);
  }

  return {
    width: picture.width,
    height: picture.height,
    bits,
    samples,
    opacity: opacity && joinPlanes(picture, [opacity], 8),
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
