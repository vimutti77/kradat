/** Reads the values of attributes and styles: numbers, lengths, colors and transformations. */

import type { Color } from "../graphics/color";
import { Matrix } from "../graphics/matrix";
import { fromColorSpace } from "./color-spaces";

/** Larger numbers are mistakes. With these, products of them can still be written */
export const LIMIT = 1e9;

/** Whether numbers that were calculated can be written into a PDF. */
export const areUsable = (...numbers: number[]): boolean =>
  numbers.every(number => Math.abs(number) < 1e14);

const NUMBER = "[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[-+]?\\d+)?";

/** Read a list of numbers. It ends where there is something else. */
export function numbersOf(text: string | undefined): number[] {
  const numbers: number[] = [];
  const next = new RegExp(`[\\s,]*(${NUMBER})`, "iy");

  for (let match = next.exec(text ?? ""); match; match = next.exec(text ?? "")) {
    numbers.push(between(Number(match[1]), -LIMIT, LIMIT));
  }

  return numbers;
}

/** What lengths can be relative to */
export interface LengthContext {
  /** Of the area that percentages are parts of */
  width: number;
  height: number;
  fontSize: number;
  /** Of the first element */
  rootFontSize: number;
}

/** In pixels, of which 96 are an inch */
const UNITS: Record<string, number> = {
  "": 1,
  px: 1,
  pt: 96 / 72,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  q: 96 / 101.6,
};

const LENGTH = /* @__PURE__ */ (() => new RegExp(`^(${NUMBER})\\s*(%|[a-z]*)$`, "i"))();

/**
 * Read a length, in pixels. Undefined if it is none.
 *
 * @param side What percentages are parts of. `diagonal` is for what has no direction
 */
export function lengthOf(
  text: string | undefined,
  context: LengthContext,
  side: "width" | "height" | "diagonal" = "diagonal",
): number | undefined {
  const [, number, unit] = LENGTH.exec(text?.trim() ?? "") ?? [];
  const length = number === undefined ? undefined : toPixels(Number(number), unit, context, side);

  return length === undefined ? undefined : between(length, -LIMIT, LIMIT);
}

function toPixels(
  value: number,
  unit: string,
  context: LengthContext,
  side: "width" | "height" | "diagonal",
): number | undefined {
  const { width, height, fontSize } = context;

  switch (unit.toLowerCase()) {
    case "%":
      return (value / 100) * (side === "diagonal" ? diagonalOf(width, height) : context[side]);
    case "em":
      return value * fontSize;
    case "rem":
      return value * context.rootFontSize;
    case "ex":
    case "ch":
      return (value * fontSize) / 2;
    default: {
      const factor = UNITS[unit.toLowerCase()];

      return factor === undefined ? undefined : value * factor;
    }
  }
}

/** The length that percentages without a direction are parts of */
const diagonalOf = (width: number, height: number): number =>
  Math.sqrt((width ** 2 + height ** 2) / 2);

/** A number from 0 to 1, which can also be written as a percentage */
export function shareOf(text: string | undefined): number | undefined {
  const [, number, unit] = LENGTH.exec(text?.trim() ?? "") ?? [];

  return number === undefined || (unit !== "" && unit !== "%")
    ? undefined
    : between(Number(number) / (unit ? 100 : 1));
}

export const between = (value: number, from = 0, to = 1): number =>
  Math.min(to, Math.max(from, value));

export interface Paint {
  color: Color;
  /** From 0 to 1 */
  opacity: number;
}

const BLACK: Paint = { color: "#000", opacity: 1 };

/**
 * The color for light backgrounds, such as paper, if there is another one for dark ones. It takes two colors, and is
 * no color without one of them (https://www.w3.org/TR/css-color-5/#light-dark).
 */
export function lightOf(text: string): string {
  // One can be in another one. They are read from the inside to the outside, so that nothing is read twice
  const [starts] = LIGHT_DARK.exec(text) ?? [];

  if (starts === undefined) {
    return text;
  }

  let at = starts.length;
  const upToSign = (): string => {
    const from = at;

    for (let depth = 0; at < text.length; at++) {
      const char = text[at];

      if (depth === 0 && (char === "," || char === ")")) {
        break;
      }

      depth += char === "(" ? 1 : char === ")" ? -1 : 0;
    }

    return text.slice(from, at).trim();
  };
  const light = upToSign();

  for (let count = starts.split("(").length - 1; count > 0; count--) {
    const hasDark = text[at++] === "," && upToSign() !== "" && text[at++] === ")";

    if (!hasDark || upToSign() !== "") {
      return text;
    }
  }

  return at === text.length && light !== "" ? light : text;
}

const LIGHT_DARK = /^(?:\s*light-dark\()+/i;

/** Read a color. Undefined if it is none. */
export function colorOf(text: string): Paint | undefined {
  // Colors for printers used to stand behind the usual ones, for programs that know their profile
  const value = lightOf(text).toLowerCase().split("icc-color(", 1)[0].trim();

  if (value === "transparent") {
    return { ...BLACK, opacity: 0 };
  }

  const digits = /^#([0-9a-f]+)$/.exec(value)?.[1] ?? NAMED_COLORS.get(value);

  if (digits !== undefined) {
    return colorFromDigits(digits);
  }

  const [, name, inside] = /^([-a-z]+)\((.*)\)$/s.exec(value) ?? [];
  const parts = inside?.split(/[\s,/]+/).filter(Boolean) ?? [];

  switch (name) {
    case "rgb":
    case "rgba": {
      const [red, green, blue] = parts.map(part => partOf(part, 255));

      return paintFrom([red, green, blue], parts[3]);
    }
    case "hsl":
    case "hsla":
      return parts.length < 3
        ? undefined
        : paintFrom(
            fromHsl(turnOf(parts[0]), partOf(parts[1], 100), partOf(parts[2], 100)),
            parts[3],
          );
    case "device-cmyk": {
      const [cyan, magenta, yellow, black] = parts.map(part => partOf(part, 1));

      return [cyan, magenta, yellow, black].every(Number.isFinite)
        ? { color: { cmyk: [cyan, magenta, yellow, black] }, opacity: shareOf(parts[4]) ?? 1 }
        : undefined;
    }
    default: {
      const [before, opacity] = inside?.split("/") ?? [];
      const rgb = before && fromColorSpace(name, before.split(/\s+/).filter(Boolean), turnOf);

      return rgb ? paintFrom(rgb, opacity?.trim() === "none" ? "0" : opacity) : undefined;
    }
  }
}

function colorFromDigits(digits: string): Paint | undefined {
  const isShort = digits.length < 5;
  const pairs = isShort ? digits.replace(/./g, "$&$&") : digits;

  return pairs.length === 6 || pairs.length === 8
    ? { color: `#${pairs.slice(0, 6)}`, opacity: parseInt(pairs.slice(6) || "ff", 16) / 255 }
    : undefined;
}

/** A part of a color from 0 to 1, as a percentage or as a number up to a limit */
function partOf(text: string, limit: number): number {
  const value = Number.parseFloat(text);

  return between(text.endsWith("%") ? value / 100 : value / limit);
}

function paintFrom(rgb: readonly number[], opacity: string | undefined): Paint | undefined {
  const [red, green, blue] = rgb.map(value => Math.round(value * 1e4) / 1e4);

  return [red, green, blue].every(Number.isFinite)
    ? { color: { rgb: [red, green, blue] }, opacity: shareOf(opacity) ?? 1 }
    : undefined;
}

/** https://www.w3.org/TR/css-color-3/#hsl-color */
function fromHsl(hue: number, saturation: number, lightness: number): number[] {
  const reach = saturation * Math.min(lightness, 1 - lightness);

  return [0, 8, 4].map(offset => {
    const place = (offset + hue / 30) % 12;

    return lightness - reach * Math.max(-1, Math.min(place - 3, 9 - place, 1));
  });
}

const DEGREES: Record<string, number> = /* @__PURE__ */ (() => ({
  deg: 1,
  grad: 0.9,
  rad: 180 / Math.PI,
  turn: 360,
}))();

/** An angle in degrees, from 0 to 360 */
function turnOf(text: string): number {
  return ((angleOf(text) % 360) + 360) % 360;
}

/** An angle in degrees */
export const angleOf = (text: string): number =>
  between(Number.parseFloat(text), -LIMIT, LIMIT) *
  (DEGREES[LENGTH.exec(text.trim())?.[2].toLowerCase() ?? ""] ?? 1);

/**
 * Read a list of transformations, of an attribute or of a style. Undefined if there is something
 * in it that is not one.
 */
export function transformOf(text: string, context: LengthContext): Matrix | undefined {
  const next = /[\s,]*([a-z\d]+)\s*\(([^)]*)\)/iy;
  let matrix = Matrix.identity;
  let end = 0;

  for (let match = next.exec(text); match; match = next.exec(text)) {
    const [, name, inside] = match;
    const step = transformStep(name.toLowerCase(), inside.trim(), context);

    if (!step) {
      return undefined;
    }

    // The last one is the first to be done
    matrix = step.andThen(matrix);
    end = next.lastIndex;
  }

  return /^[\s,]*$/.test(text.slice(end)) && matrix.toArray().every(Number.isFinite)
    ? matrix
    : undefined;
}

function transformStep(name: string, inside: string, context: LengthContext): Matrix | undefined {
  // Numbers need no space between them if there is a sign, as in "1-2"
  const [first = "", ...others] = inside.match(new RegExp(`${NUMBER}(?:%|[a-z]*)`, "gi")) ?? [];
  const parts = [first, ...others];
  const numbers = parts.map(part => between(Number.parseFloat(part), -LIMIT, LIMIT));
  const length = (index: number, side: "width" | "height"): number =>
    lengthOf(parts[index], context, side) ?? 0;

  switch (name) {
    case "matrix": {
      const [a, b, c, d, e, f] = numbers;

      return numbers.length === 6 ? new Matrix(a, b, c, d, e, f) : undefined;
    }
    case "translate":
      return Matrix.translate(length(0, "width"), length(1, "height"));
    case "translatex":
      return Matrix.translate(length(0, "width"), 0);
    case "translatey":
      return Matrix.translate(0, length(0, "height"));
    case "scale":
      return Matrix.scale(numbers[0], numbers[1] ?? numbers[0]);
    case "scalex":
      return Matrix.scale(numbers[0], 1);
    case "scaley":
      return Matrix.scale(1, numbers[0]);
    case "rotate": {
      const [, x = 0, y = 0] = numbers;

      return Matrix.translate(-x, -y)
        .andThen(Matrix.rotate(angleOf(first)))
        .andThen(Matrix.translate(x, y));
    }
    case "skewx":
      return new Matrix(1, 0, Math.tan((angleOf(first) * Math.PI) / 180), 1, 0, 0);
    case "skewy":
      return new Matrix(1, Math.tan((angleOf(first) * Math.PI) / 180), 0, 1, 0, 0);
    default:
      return undefined;
  }
}

/** https://www.w3.org/TR/css-color-4/#named-colors, with the first digits for each */
const NAMED_COLORS = /* @__PURE__ */ (() =>
  new Map(
    (
      "aliceblue f0f8ff antiquewhite faebd7 aqua 00ffff aquamarine 7fffd4 azure f0ffff beige f5f5dc bisque ffe4c4 " +
      "black 000000 blanchedalmond ffebcd blue 0000ff blueviolet 8a2be2 brown a52a2a burlywood deb887 " +
      "cadetblue 5f9ea0 chartreuse 7fff00 chocolate d2691e coral ff7f50 cornflowerblue 6495ed cornsilk fff8dc " +
      "crimson dc143c cyan 00ffff darkblue 00008b darkcyan 008b8b darkgoldenrod b8860b darkgray a9a9a9 " +
      "darkgreen 006400 darkgrey a9a9a9 darkkhaki bdb76b darkmagenta 8b008b darkolivegreen 556b2f " +
      "darkorange ff8c00 darkorchid 9932cc darkred 8b0000 darksalmon e9967a darkseagreen 8fbc8f " +
      "darkslateblue 483d8b darkslategray 2f4f4f darkslategrey 2f4f4f darkturquoise 00ced1 darkviolet 9400d3 " +
      "deeppink ff1493 deepskyblue 00bfff dimgray 696969 dimgrey 696969 dodgerblue 1e90ff firebrick b22222 " +
      "floralwhite fffaf0 forestgreen 228b22 fuchsia ff00ff gainsboro dcdcdc ghostwhite f8f8ff gold ffd700 " +
      "goldenrod daa520 gray 808080 green 008000 greenyellow adff2f grey 808080 honeydew f0fff0 hotpink ff69b4 " +
      "indianred cd5c5c indigo 4b0082 ivory fffff0 khaki f0e68c lavender e6e6fa lavenderblush fff0f5 " +
      "lawngreen 7cfc00 lemonchiffon fffacd lightblue add8e6 lightcoral f08080 lightcyan e0ffff " +
      "lightgoldenrodyellow fafad2 lightgray d3d3d3 lightgreen 90ee90 lightgrey d3d3d3 lightpink ffb6c1 " +
      "lightsalmon ffa07a lightseagreen 20b2aa lightskyblue 87cefa lightslategray 778899 lightslategrey 778899 " +
      "lightsteelblue b0c4de lightyellow ffffe0 lime 00ff00 limegreen 32cd32 linen faf0e6 magenta ff00ff " +
      "maroon 800000 mediumaquamarine 66cdaa mediumblue 0000cd mediumorchid ba55d3 mediumpurple 9370db " +
      "mediumseagreen 3cb371 mediumslateblue 7b68ee mediumspringgreen 00fa9a mediumturquoise 48d1cc " +
      "mediumvioletred c71585 midnightblue 191970 mintcream f5fffa mistyrose ffe4e1 moccasin ffe4b5 " +
      "navajowhite ffdead navy 000080 oldlace fdf5e6 olive 808000 olivedrab 6b8e23 orange ffa500 " +
      "orangered ff4500 orchid da70d6 palegoldenrod eee8aa palegreen 98fb98 paleturquoise afeeee " +
      "palevioletred db7093 papayawhip ffefd5 peachpuff ffdab9 peru cd853f pink ffc0cb plum dda0dd " +
      "powderblue b0e0e6 purple 800080 rebeccapurple 663399 red ff0000 rosybrown bc8f8f royalblue 4169e1 " +
      "saddlebrown 8b4513 salmon fa8072 sandybrown f4a460 seagreen 2e8b57 seashell fff5ee sienna a0522d " +
      "silver c0c0c0 skyblue 87ceeb slateblue 6a5acd slategray 708090 slategrey 708090 snow fffafa " +
      "springgreen 00ff7f steelblue 4682b4 tan d2b48c teal 008080 thistle d8bfd8 tomato ff6347 " +
      "turquoise 40e0d0 violet ee82ee wheat f5deb3 white ffffff whitesmoke f5f5f5 yellow ffff00 " +
      "yellowgreen 9acd32"
    )
      .match(/\S+ \S+/g)
      ?.map((pair): [string, string] => [pair.slice(0, -7), pair.slice(-6)]),
  ))();

/** `transform-origin`, from the corner of the box that it is about */
export function originOf(text: string, context: LengthContext): [number, number] {
  const words = text.toLowerCase().split(/\s+/);
  const shares: Record<string, string> = {
    ...{ left: "0%", right: "100%", top: "0%", bottom: "100%", center: "50%" },
  };
  const isTurned = /^(?:top|bottom)$/.test(words[0]) || /^(?:left|right)$/.test(words[1] ?? "");
  const [x, y = "50%"] = (isTurned ? [words[1] ?? "center", words[0]] : words).map(
    word => shares[word] ?? word,
  );

  return [lengthOf(x, context, "width") ?? 0, lengthOf(y, context, "height") ?? 0];
}

/** A transform around the point that `transform-origin` says, which is usually the corner. */
export function transformAround(
  text: string | undefined,
  origin: string | undefined,
  context: LengthContext,
): Matrix {
  const matrix = transformOf(text ?? "", context) ?? Matrix.identity;
  const [x, y] = origin ? originOf(origin, context) : [0, 0];

  return Matrix.translate(-x, -y).andThen(matrix).andThen(Matrix.translate(x, y));
}
