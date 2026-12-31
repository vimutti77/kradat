/** What an element looks like: from its attributes, the style sheets, and the elements that it is in. */

import { type Declaration, parseDeclarations, splitAt, type StyleSheet } from "./css";
import { colorOf, type LengthContext, lengthOf, lightOf } from "./values";
import type { XmlElement } from "./xml";

/** Properties that elements take from the one that they are in */
const INHERITED = /* @__PURE__ */ (() =>
  new Set(
    (
      "clip-rule color color-interpolation direction dominant-baseline fill fill-opacity fill-rule font-family " +
      "font-size font-style " +
      "font-weight letter-spacing marker-end marker-mid marker-start paint-order stroke stroke-dasharray " +
      "stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width text-anchor " +
      "text-transform visibility white-space word-spacing writing-mode"
    ).split(" "),
  ))();

/** Those that only style sheets can have */
const ONLY_IN_STYLES = new Set(["font-kerning"]);

/** The others that count, also as attributes */
const OWN = /* @__PURE__ */ (() =>
  new Set(
    (
      "alignment-baseline baseline-shift clip-path display filter mask mask-type opacity overflow stop-color " +
      "stop-opacity text-decoration text-decoration-line transform transform-box transform-origin " +
      "vector-effect"
    ).split(" "),
  ))();

/** What styles can ask for that Kradat cannot draw, by the names of the properties */
const NOT_DRAWN: ReadonlyArray<[name: string, value: RegExp]> = /* @__PURE__ */ (() => {
  /** Everything but values that change nothing */
  const allBut = (values: string): RegExp =>
    new RegExp(`^(?!$|none|auto|normal|inherit|initial|unset|revert|var\\(|${values})`, "i");

  return [
    ["clip-path", allBut("url\\(")],
    ["mask", allBut("url\\(")],
    ["mask-image", allBut("$")],
    ["rotate", allBut("0(?:deg|grad|rad|turn)?$")],
    ["scale", allBut("(?:1|100%)(?:\\s+(?:1|100%))*$")],
    ["translate", allBut("(?:0(?:px|%)?\\s*)+$")],
    ["vector-effect", allBut("non-scaling-stroke$")],
    ["text-decoration", /\boverline\b/i],
    ["text-decoration-line", /\boverline\b/i],
  ] satisfies Array<[string, RegExp]>;
})();

/** What style sheets can say about the place and the size of elements. Kradat reads only their attributes */
const PLACES: Record<string, string> = {
  circle: "cx cy r",
  ellipse: "cx cy rx ry",
  image: "x y width height",
  path: "d",
  rect: "x y width height rx ry",
  svg: "x y width height",
  use: "x y width height",
};

/**
 * Colors that browsers know. Kradat cannot read all of them, such as mixed ones, and those that are made from another
 * one (https://www.w3.org/TR/css-color-5/)
 */
const COLOR_FUNCTION =
  /^(?:(?:hwb|lab|lch|oklab|oklch|color|color-mix)\(|(?:rgb|hsl)a?\((?:\s*from\s|.*calc\())/is;
/** Lengths that need a formula, or the size of the window */
const UNKNOWN_LENGTH = /^(?:(?:calc|clamp|max|min)\(|[-+.\de]+(?:vw|vh|vmin|vmax)$)/i;
const LENGTHS = /^(?:stroke-(?:width|dash)|font-size|(?:letter|word)-spacing|baseline-shift)/;

const DEFAULT_FONT_SIZE = 16;
const FONT_SIZES: Record<string, number> = {
  "xx-small": 9,
  "x-small": 10,
  small: 13,
  medium: DEFAULT_FONT_SIZE,
  large: 18,
  "x-large": 24,
  "xx-large": 32,
};

/** Each value of `var()` can have others in it, also itself */
const MAX_VARIABLES = 20;
/** Of what has variables in it. With two of them in each, the text can double every time */
const MAX_VALUE = 10_000;

export class Style {
  /** In pixels */
  readonly fontSize: number;
  private readonly rootFontSize: number;

  /** @param unknown What the element itself says that Kradat cannot draw, by the names of properties */
  constructor(
    private readonly declared: ReadonlyMap<string, string>,
    private readonly parent?: Style,
    readonly unknown: ReadonlyMap<string, string> = new Map(),
  ) {
    this.fontSize = this.findFontSize();
    this.rootFontSize = parent?.rootFontSize ?? this.fontSize;
  }

  /** The value of a property, or undefined for the usual one. */
  get(name: string): string | undefined {
    const value = this.resolve(this.declared.get(name));

    if (value === "initial") {
      return undefined;
    }

    // For the color itself, that is the one of the element around it
    if (name === "color" && value?.toLowerCase() === "currentcolor") {
      return this.parent?.get(name);
    }

    return value === "inherit" ||
      ((INHERITED.has(name) || ONLY_IN_STYLES.has(name)) && (!value || value === "unset"))
      ? this.parent?.get(name)
      : value === "unset"
        ? undefined
        : value;
  }

  /** Such a value in small letters, which is one of these. */
  choice<T extends string>(name: string, ...choices: T[]): T | undefined {
    const value = this.get(name)?.toLowerCase();

    return choices.find(choice => choice === value);
  }

  /** What this element and all around it say, for what goes through all that is in them. */
  all(name: string): string[] {
    const value = this.resolve(this.declared.get(name));

    return [...(this.parent?.all(name) ?? []), ...(value ? [value] : [])];
  }

  /** Put in what `var(--name, otherwise)` stands for, and what is for light backgrounds. */
  private resolve(value: string | undefined): string | undefined {
    let resolved = value;

    for (let i = 0; resolved?.includes("var("); i++) {
      if (i === MAX_VARIABLES || resolved.length > MAX_VALUE) {
        return undefined;
      }

      resolved = resolved.replace(
        /var\(\s*(--[^\s,()]+)\s*(?:,([^()]*(?:\([^()]*\)[^()]*)*))?\)/,
        (_, name: string, otherwise: string | undefined) =>
          this.variable(name) ?? otherwise?.trim() ?? "",
      );
    }

    return (resolved && lightOf(resolved)) || undefined;
  }

  private variable(name: string): string | undefined {
    return this.declared.get(name) ?? this.parent?.variable(name);
  }

  private findFontSize(): number {
    const value = this.resolve(this.declared.get("font-size"))?.toLowerCase();
    const above = this.parent?.fontSize ?? DEFAULT_FONT_SIZE;

    if (!value) {
      return above;
    }

    const size =
      FONT_SIZES[value] ??
      { smaller: above / 1.2, larger: above * 1.2, initial: DEFAULT_FONT_SIZE }[value] ??
      lengthOf(value, {
        ...{ width: above, height: above, fontSize: above },
        rootFontSize: this.parent?.rootFontSize ?? DEFAULT_FONT_SIZE,
      });

    return size !== undefined && size >= 0 ? size : above;
  }

  /** With what percentages are parts of. */
  context({ width, height }: { width: number; height: number }): LengthContext {
    return { width, height, fontSize: this.fontSize, rootFontSize: this.rootFontSize };
  }
}

/** Finds the styles of elements. */
export class Styles {
  private readonly declared = new Map<XmlElement, Declared>();
  private readonly inPlace = new Map<XmlElement, Style>();

  constructor(private readonly sheet: StyleSheet) {}

  of(element: XmlElement, parent?: Style): Style {
    let declared = this.declared.get(element);

    if (!declared) {
      declared = this.declarationsOf(element);
      this.declared.set(element, declared);
    }

    return new Style(declared.known, parent, declared.unknown);
  }

  /** With what it has from the elements around it in the file, and not from where it is used. */
  inFile(element: XmlElement): Style {
    let style = this.inPlace.get(element);

    if (!style) {
      style = this.of(element, element.parent && this.inFile(element.parent));
      this.inPlace.set(element, style);
    }

    return style;
  }

  /** From what counts least to what counts most (https://www.w3.org/TR/SVG2/styling.html). */
  private declarationsOf(element: XmlElement): Declared {
    const attributes: Declaration[] = [];
    const unknown = new Map<string, string>();

    for (const [name, value] of element.attributes) {
      if ((INHERITED.has(name) || OWN.has(name)) && name !== "transform") {
        attributes.push({ name, value: value.trim(), isImportant: false });
      } else if (element.parent && UNKNOWN_LENGTH.test(value)) {
        // The file itself has the size of its viewBox then
        unknown.set(name, value);
      }
    }

    const styles = [
      ...this.sheet.declarationsFor(element),
      ...parseDeclarations(element.attributes.get("style") ?? ""),
    ];
    const declared = new Map<string, string>();

    for (const { name, value } of [
      ...attributes,
      ...styles.filter(({ isImportant }) => !isImportant),
      ...styles.filter(({ isImportant }) => isImportant),
    ]) {
      for (const [key, part] of expand(name, value)) {
        if (isUsable(key, part)) {
          declared.set(key, part);
          unknown.delete(key);
        } else if (isUnknownColor(part) && !declared.has(key)) {
          // Many files have another color in front of it, for programs that do not know it
          unknown.set(key, part);
        }
      }
    }

    for (const [name, value] of NOT_DRAWN) {
      const text = declared.get(name);

      if (text !== undefined && value.test(text)) {
        unknown.set(name, text);
      }
    }

    for (const [name, value] of declared) {
      if (LENGTHS.test(name) && UNKNOWN_LENGTH.test(value)) {
        unknown.set(name, value);
      }
    }

    // The size of the file itself is known
    for (const name of element.parent ? (PLACES[element.name]?.split(" ") ?? []) : []) {
      const value = declared.get(name);

      const usual = element.attributes.get(name) ?? "0";

      if (value && value !== "auto" && value.replace(/px$/, "") !== usual) {
        unknown.set(name, value);
      }
    }

    return { known: declared, unknown };
  }
}

interface Declared {
  known: ReadonlyMap<string, string>;
  unknown: ReadonlyMap<string, string>;
}

/** Whether a text that is no color for Kradat can be one for browsers. */
export const isUnknownColor = (text: string): boolean => COLOR_FUNCTION.test(lightOf(text));

/** Whether we know what a value means. Those with mistakes are as if they were not there. */
function isUsable(name: string, value: string): boolean {
  return (
    !/^(?:background-color|fill|stroke|color|stop-color)$/.test(name) ||
    /^(?:none|inherit|initial|unset|currentcolor|context-fill|context-stroke)$|^url\(|var\(/i.test(
      lightOf(value),
    ) ||
    colorOf(value) !== undefined
  );
}

const FONT_SIZE =
  /^(?:[\d.]+(?:%|[a-z]+)|(?:xx?-)?(?:small|large)|medium|smaller|larger)(?:\/.*)?$/i;

/**
 * The color and the picture of a background. Nothing if there is a word in it that has no meaning, or a second color:
 * browsers ignore it then. It can also be a variable with everything in it, so whoever draws it looks for both again.
 */
function backgroundOf(value: string): Array<[string, string]> {
  if (/var\(/i.test(value)) {
    return [
      ["background-color", value],
      ["background-image", "none"],
    ];
  }

  const words = splitAt(value.replace(/\s/g, " "), " ").flatMap(word => splitAt(word, ","));
  const others = words.filter(word => !BACKGROUND_WORD.test(word));
  const image = words.find(word => PICTURE.test(word));

  return others.length > 1 || others.some(word => !isColor(word))
    ? []
    : [
        ["background-color", others[0] ?? "transparent"],
        ["background-image", image ?? "none"],
      ];
}

/** A picture that is made from a file or from colors */
export const PICTURE = /^(?:url|image|image-set|[-a-z]+-gradient)\(/i;

export const isColor = (text: string): boolean =>
  /^currentcolor$/i.test(text) || colorOf(text) !== undefined || isUnknownColor(text);

/** What a background can have besides its color (https://www.w3.org/TR/css-backgrounds-3/#background) */
const BACKGROUND_WORD =
  /^(?:none|inherit|initial|revert|unset|left|right|top|bottom|center|auto|cover|contain|(?:no-)?repeat|repeat-[xy]|space|round|scroll|fixed|local|text|(?:border|content|padding)-box|[-+.\d/].*|(?:calc|url|image|image-set|[-a-z]+-gradient)\(.*)$/is;

/** Divide the properties that stand for several others. */
function expand(name: string, value: string): Array<[string, string]> {
  if (name === "background") {
    return backgroundOf(value);
  }

  if (name === "marker") {
    return ["marker-start", "marker-mid", "marker-end"].map(key => [key, value]);
  }

  if (name !== "font") {
    return [[name, value]];
  }

  // One word after the other: an expression for all of it would try every space of a long text
  const all = splitAt(value.replace(/\s/g, " "), " ");
  const at = all.findIndex(word => FONT_SIZE.test(word));
  const [size = "", height] = all[at]?.split("/") ?? [];
  let end = at + 1;

  // The height of a line can follow, also with spaces around the sign
  if (height === "" || (height === undefined && all[end]?.startsWith("/"))) {
    end += all[end] === "/" ? 2 : 1;
  }

  const words = all.slice(0, Math.max(0, at));
  const family = all.slice(end).join(" ");

  if (at < 0 || !/^\D/.test(family)) {
    return [];
  }

  return [
    ["font-style", words.find(word => /^(?:italic|oblique)$/i.test(word)) ?? "normal"],
    ["font-weight", words.find(word => /^(?:bold|bolder|lighter|\d+)$/i.test(word)) ?? "normal"],
    ["font-size", size],
    ["font-family", family],
  ];
}
