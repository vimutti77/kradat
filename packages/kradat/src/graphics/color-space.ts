/** What the numbers of a color mean (ISO 32000-1, 8.6). */

import { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import {
  deref,
  type PdfDict,
  PdfName,
  PdfStream,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import { readFunction } from "./functions";

export type Rgb = [red: number, green: number, blue: number];

export interface ColorSpace {
  /** How many numbers a color has */
  readonly components: number;
  /** Spaces that files for pictures have as well */
  readonly plain?: "gray" | "rgb";
  /** What the numbers mean exactly, or what `toRgb` gives: an ICC profile */
  readonly profile?: Uint8Array;
  /** What the numbers of inks mean exactly. Not what `toRgb` gives, and long, so it is read later */
  readonly readInkProfile?: () => Uint8Array;
  /** The color until content chooses one. Zeros, if there is none here */
  readonly initial?: readonly number[];
  /** The numbers of the smallest and the largest sample, for each component */
  ranges(bits: number): number[];
  /** Red, green and blue from 0 to 1 */
  toRgb(color: readonly number[]): Rgb;
  /** The same for many colors at once, with a byte for each number */
  convert?(colors: Uint8Array, out: Uint8Array): void;
}

/** From 0 to 1 for each component, as in most spaces */
const unitRanges = (components: number) => (): number[] =>
  Array.from({ length: components }, () => [0, 1]).flat();

export const GRAY: ColorSpace = {
  components: 1,
  plain: "gray",
  ranges: unitRanges(1),
  toRgb: ([gray]) => [gray, gray, gray],
};

export const RGB: ColorSpace = {
  components: 3,
  plain: "rgb",
  ranges: unitRanges(3),
  toRgb: ([red, green, blue]) => [red, green, blue],
};

/**
 * What the usual inks look like on white paper: none, cyan, magenta, both, and then the same with
 * yellow. The simple formula of the standard (10.3.5) makes colors that no printer has.
 */
const INKS = [
  [255, 255, 255],
  [0, 174, 239],
  [236, 0, 140],
  [46, 49, 146],
  [255, 242, 0],
  [0, 166, 81],
  [237, 28, 36],
  [54, 54, 57],
];
/** How much of the light black ink takes */
const BLACK_INK = 0.87;

/** What each ink changes in red, green and blue, alone and together with the others */
const CHANGES = [0, 1, 2].map(part => {
  const changes = INKS.map(ink => ink[part]);

  for (const ink of [1, 2, 4]) {
    for (const index of changes.keys()) {
      if (index & ink) {
        changes[index] -= changes[index ^ ink];
      }
    }
  }

  return changes;
});

/** Red, green or blue from 0 to 255, for inks from 0 to 1 */
function mixInks(part: number, cyan: number, magenta: number, yellow: number, black: number) {
  const changes = CHANGES[part];
  // Those that have an ink are changes of those without it
  const both = changes[0] + changes[1] * cyan + (changes[2] + changes[3] * cyan) * magenta;
  const all = changes[4] + changes[5] * cyan + (changes[6] + changes[7] * cyan) * magenta;

  return (both + all * yellow) * (1 - black * BLACK_INK);
}

export const CMYK: ColorSpace = {
  components: 4,
  initial: [0, 0, 0, 1],
  ranges: unitRanges(4),
  toRgb: ([cyan, magenta, yellow, black]) => {
    const part = (index: number) => mixInks(index, cyan, magenta, yellow, black) / 255;

    return [part(0), part(1), part(2)];
  },
  convert: (colors, out) => {
    for (let from = 0, to = 0; from + 3 < colors.length; from += 4) {
      const cyan = colors[from] / 255;
      const magenta = colors[from + 1] / 255;
      const yellow = colors[from + 2] / 255;
      const black = colors[from + 3] / 255;

      for (let part = 0; part < 3; part++) {
        // Assigning rounds down
        out[to++] = mixInks(part, cyan, magenta, yellow, black) + 0.5;
      }
    }
  },
};

const DEVICE: Record<string, ColorSpace> = {
  DeviceGray: GRAY,
  CalGray: GRAY,
  DeviceRGB: RGB,
  CalRGB: RGB,
  DeviceCMYK: CMYK,
  // From drafts of the standard
  CalCMYK: CMYK,
};

/** Spaces can be made of others. Damaged files have some that are made of themselves */
const MAX_DEPTH = 8;

export function readColorSpace(
  value: PdfValue | undefined,
  resources: PdfDict | undefined,
  depth = 0,
): ColorSpace {
  const target = deref(value);

  if (depth > MAX_DEPTH) {
    throw damaged();
  }

  if (target instanceof PdfName) {
    const named = resources?.dict("ColorSpace")?.raw(target.text);

    if (Object.hasOwn(DEVICE, target.text)) {
      return DEVICE[target.text];
    }

    if (named === undefined) {
      throw damaged(target.text);
    }

    return readColorSpace(named, resources, depth + 1);
  }

  if (!Array.isArray(target)) {
    throw damaged();
  }

  const family = deref(target[0]);
  const name = family instanceof PdfName ? family.text : "";
  const other = (index: number) => readColorSpace(target[index], resources, depth + 1);

  switch (name) {
    case "ICCBased":
      return iccSpace(deref(target[1]), resources, depth);
    case "Lab":
      return labSpace(toDict(target[1]));
    case "I":
    case "Indexed":
      return indexedSpace(other(1), target[2], target[3]);
    case "Separation":
    case "DeviceN": {
      const names = deref(target[1]);
      const inks = other(2);
      const toInks = readFunction(target[3]);
      const components = Array.isArray(names) ? names.length : 1;

      return {
        components,
        initial: Array.from({ length: components }, () => 1),
        // A color of ink: from no ink to all of it
        ranges: unitRanges(components),
        toRgb: color => inks.toRgb(toInks(color)),
      };
    }
    default:
      if (Object.hasOwn(DEVICE, name)) {
        return DEVICE[name];
      }

      throw damaged(name);
  }
}

const damaged = (name = "none"): PdfError =>
  new PdfError("invalid-file", `The PDF file does not define the colors of an image: ${name}`);

function iccSpace(
  value: PdfValue | undefined,
  resources: PdfDict | undefined,
  depth: number,
): ColorSpace {
  if (!(value instanceof PdfStream)) {
    throw damaged("ICCBased");
  }

  const space = { 1: GRAY, 3: RGB, 4: CMYK }[value.dict.number("N") ?? 0];

  if (!space) {
    return readColorSpace(value.dict.raw("Alternate"), resources, depth + 1);
  }

  if (!space.plain) {
    return { ...space, readInkProfile: () => decodeStream(value).data };
  }

  const profile = decodeStream(value).data;
  // The space of its colors (ICC.1, 7.2). Damaged files have profiles of others
  const kind = String.fromCharCode(...profile.subarray(16, 20));

  if (kind === "Lab ") {
    return labSpace(value.dict);
  }

  return kind === (space.plain === "gray" ? "GRAY" : "RGB ") ? { ...space, profile } : space;
}

function indexedSpace(
  base: ColorSpace,
  last: PdfValue | undefined,
  table: PdfValue | undefined,
): ColorSpace {
  const value = deref(table);
  const bytes =
    value instanceof PdfStream
      ? decodeStream(value).data
      : value instanceof PdfString
        ? value.bytes
        : new Uint8Array();
  const highest = deref(last);
  const count = typeof highest === "number" ? highest + 1 : 256;
  const { components } = base;
  const ranges = base.ranges(8);

  return {
    components: 1,
    profile: base.plain === "rgb" ? base.profile : undefined,
    ranges: bits => [0, 2 ** bits - 1],
    toRgb: ([index]) => {
      const place = Math.min(Math.max(Math.round(index), 0), count - 1) * components;

      return base.toRgb(
        Array.from({ length: components }, (_, i) => {
          const [first, end] = [ranges[i * 2], ranges[i * 2 + 1]];

          return first + ((bytes[place + i] ?? 0) / 255) * (end - first);
        }),
      );
    },
  };
}

/** White in daylight, which screens have */
const DAYLIGHT = [0.9505, 1, 1.089];

/** Colors by how people see them (8.6.5.4). */
function labSpace(dict: PdfDict | undefined): ColorSpace {
  const range = dict?.numbers("Range") ?? [-100, 100, -100, 100];
  const part = (value: number): number =>
    value >= 6 / 29 ? value ** 3 : (108 / 841) * (value - 4 / 29);

  return {
    components: 3,
    ranges: () => [0, 100, ...range],
    toRgb: ([light, a, b]) => {
      const middle = (light + 16) / 116;
      // White stays white, whatever the light is that the file has it for
      const x = part(middle + a / 500) * DAYLIGHT[0];
      const y = part(middle) * DAYLIGHT[1];
      const z = part(middle - b / 200) * DAYLIGHT[2];

      return [
        screenValue(3.2406 * x - 1.5372 * y - 0.4986 * z),
        screenValue(-0.9689 * x + 1.8758 * y + 0.0415 * z),
        screenValue(0.0557 * x - 0.204 * y + 1.057 * z),
      ];
    },
  };
}

/** From an amount of light to the number that screens have for it (sRGB) */
const screenValue = (light: number): number =>
  light <= 0.0031308 ? Math.max(light, 0) * 12.92 : Math.min(1.055 * light ** (1 / 2.4) - 0.055, 1);
