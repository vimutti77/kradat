/** Reads colors that are not given as parts of sRGB (https://www.w3.org/TR/css-color-4/). */

type Three = readonly [number, number, number];
type Rows = readonly [Three, Three, Three];

/** From the light that paper is seen in to that of screens (CIE XYZ, D50 to D65) */
const TO_SCREEN_LIGHT: Rows = [
  [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
  [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
  [0.012314014864481998, -0.020507649298898964, 1.330365926242124],
];
/** From CIE XYZ (D65) to the light of the three colors of a screen */
const XYZ_TO_SRGB: Rows = [
  [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
  [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
  [0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
];
const P3_TO_XYZ: Rows = [
  [0.4865709486482162, 0.26566769316909306, 0.1982172852343625],
  [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
  [0, 0.04511338185890264, 1.043944368900976],
];
const OKLAB_TO_LMS: Rows = [
  [1, 0.3963377773761749, 0.2158037573099136],
  [1, -0.1055613458156586, -0.0638541728258133],
  [1, -0.0894841775298119, -1.2914855480194092],
];
const LMS_TO_XYZ: Rows = [
  [1.2268798758459243, -0.5578149944602171, 0.2813910456659647],
  [-0.0405757452148008, 1.112286803280317, -0.0717110580655164],
  [-0.0763729366746601, -0.4214933324022432, 1.5869240198367816],
];
/** White in the light of paper */
const PAPER_WHITE: Three = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585];

/** What a screen cannot show is cut off, for each part on its own. Chrome does the same */
const shown = (part: number): number => Math.min(1, Math.max(0, part));

const times = (rows: Rows, [a, b, c]: Three): Three => {
  const [x, y, z] = rows.map(row => row[0] * a + row[1] * b + row[2] * c);

  return [x, y, z];
};

/** From light to what sRGB and Display P3 write for it */
const toWritten = (light: number): number =>
  light > 0.0031308 ? 1.055 * light ** (1 / 2.4) - 0.055 : 12.92 * light;

const toLight = (written: number): number =>
  written > 0.04045 ? ((written + 0.055) / 1.055) ** 2.4 : written / 12.92;

const fromXyz = (xyz: Three): number[] =>
  times(XYZ_TO_SRGB, xyz).map(light => shown(toWritten(light)));

const fromPaperXyz = (xyz: Three): number[] => fromXyz(times(TO_SCREEN_LIGHT, xyz));

function fromLab(lightness: number, a: number, b: number): number[] {
  const y = (lightness + 16) / 116;
  const [x, middle, z] = [y + a / 500, y, y - b / 200].map(part =>
    part ** 3 > 216 / 24389 ? part ** 3 : (116 * part - 16) / (24389 / 27),
  );

  return fromPaperXyz([x * PAPER_WHITE[0], middle * PAPER_WHITE[1], z * PAPER_WHITE[2]]);
}

function fromOklab(lightness: number, a: number, b: number): number[] {
  const [l, m, s] = times(OKLAB_TO_LMS, [lightness, a, b]);

  return fromXyz(times(LMS_TO_XYZ, [l ** 3, m ** 3, s ** 3]));
}

function fromHwb(hue: number, white: number, black: number): number[] {
  if (white + black >= 1) {
    const gray = white / (white + black);

    return [gray, gray, gray];
  }

  return [0, 8, 4].map(offset => {
    const place = (offset + hue / 30) % 12;
    const pure = 0.5 - 0.5 * Math.max(-1, Math.min(place - 3, 9 - place, 1));

    return pure * (1 - white - black) + white;
  });
}

/** From a distance from gray and an angle to the two directions of it */
const directionsOf = (chroma: number, hue: number): [number, number] => {
  const angle = (hue * Math.PI) / 180;

  return [Math.max(0, chroma) * Math.cos(angle), Math.max(0, chroma) * Math.sin(angle)];
};

/** Those of `color()`. The others are for photos, and drawing programs do not write them */
const SPACES = /* @__PURE__ */ (() =>
  new Map<string, (parts: Three) => number[]>([
    ["srgb", parts => parts.map(shown)],
    ["srgb-linear", parts => parts.map(part => shown(toWritten(part)))],
    [
      "display-p3",
      ([red, green, blue]) =>
        fromXyz(times(P3_TO_XYZ, [toLight(red), toLight(green), toLight(blue)])),
    ],
    ["xyz", fromXyz],
    ["xyz-d65", fromXyz],
    ["xyz-d50", fromPaperXyz],
  ]))();

/**
 * The parts of a color in sRGB, from 0 to 1. Undefined for a function that is not here, or with something else in it.
 *
 * @param name The name of the function, such as `oklch`
 * @param given What is in its brackets, without the opacity
 * @param angleOf Reads an angle, in degrees
 */
export function fromColorSpace(
  name: string,
  given: readonly string[],
  angleOf: (text: string) => number,
): number[] | undefined {
  const parts = name === "color" ? given.slice(1) : given;

  if (parts.length !== 3) {
    return undefined;
  }

  /** A number, or a percentage of what 100 % stands for */
  const part = (index: number, whole: number): number => {
    const text = parts[index];
    const number = text === "none" ? 0 : Number(text.replace(/%$/, "") || NaN);

    return text.endsWith("%") ? (number / 100) * whole : number;
  };
  const hue = (index: number): number => (parts[index] === "none" ? 0 : angleOf(parts[index]));
  const make = (): number[] | undefined => {
    switch (name) {
      case "hwb":
        // Both are percentages, also without the sign
        return fromHwb(hue(0), shown(part(1, 100) / 100), shown(part(2, 100) / 100));
      case "lab":
        return fromLab(shown(part(0, 100) / 100) * 100, part(1, 125), part(2, 125));
      case "lch":
        return fromLab(shown(part(0, 100) / 100) * 100, ...directionsOf(part(1, 150), hue(2)));
      case "oklab":
        return fromOklab(shown(part(0, 1)), part(1, 0.4), part(2, 0.4));
      case "oklch":
        return fromOklab(shown(part(0, 1)), ...directionsOf(part(1, 0.4), hue(2)));
      case "color":
        return SPACES.get(given[0])?.([part(0, 1), part(1, 1), part(2, 1)]);
      default:
        return undefined;
    }
  };
  const rgb = make();

  return rgb?.every(Number.isFinite) ? rgb : undefined;
}
