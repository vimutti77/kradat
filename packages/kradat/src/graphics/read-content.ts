/** Reads the operators that draw a page (ISO 32000-1, 7.8.2). */

import { END, Keyword, Reader } from "../syntax/reader";
import { deref, PdfDict, PdfName, PdfStream, type PdfValue } from "../syntax/values";

/** How many operands each operator has (annex A) */
const OPERANDS = new Map<string, number>(
  [
    [
      "b",
      "B",
      "b*",
      "B*",
      "BI",
      "BT",
      "BX",
      "EI",
      "EMC",
      "ET",
      "EX",
      "f",
      "F",
      "f*",
      "h",
      "ID",
      "n",
    ],
    [
      "BMC",
      "cs",
      "CS",
      "Do",
      "g",
      "G",
      "gs",
      "i",
      "j",
      "J",
      "M",
      "MP",
      "ri",
      "sh",
      "Tc",
      "Tj",
      "TJ",
    ],
    ["BDC", "d", "d0", "DP", "l", "m", "Td", "TD", "Tf"],
    ["rg", "RG", '"'],
    ["k", "K", "re", "v", "y"],
    [],
    ["c", "cm", "d1", "Tm"],
  ].flatMap((names, count) => names.map(name => [name, count] as const)),
);

["q", "Q", "s", "S", "T*", "W", "W*"].forEach(name => OPERANDS.set(name, 0));
["TL", "Tr", "Ts", "Tw", "Tz", "w", "'"].forEach(name => OPERANDS.set(name, 1));

/** Those whose number depends on the color space */
const COLORS = new Set(["sc", "SC", "scn", "SCN"]);

/**
 * Give each operator with its operands, and with its place: where the one before it ends, and
 * where it ends itself. An image inside of the content comes as the operator `BI` with a stream.
 *
 * Viewers take the last operands if there are too many, and leave out an operator that has too few. Firefox keeps those
 * that nothing has used for an operator that has too few. This does the same, because nothing that a viewer shows may be
 * missed when an area is redacted.
 *
 * @returns Whether each operator has just its own operands in front of it. If not, its place in the content does not say
 *   everything about it
 */
export function readContent(
  bytes: Uint8Array,
  each: (operator: string, operands: PdfValue[], start: number, end: number) => void,
): boolean {
  const reader = new Reader(bytes);
  /** What no operator has used until now */
  const unused: PdfValue[] = [];
  let operands: PdfValue[] = [];
  let start = 0;
  let isTidy = true;

  for (;;) {
    const token = reader.next();

    if (token === END) {
      return isTidy && operands.length === 0;
    }

    if (!(token instanceof Keyword)) {
      operands.push(token);
      continue;
    }

    const operator = operatorIn(token.text);
    const count = OPERANDS.get(operator);

    // Some programs forget the white space between two operators
    reader.pos -= token.text.length - operator.length;

    if (count === undefined) {
      each(operator, operands, start, reader.pos);
      start = reader.pos;

      if (COLORS.has(operator)) {
        operands = [];
      } else {
        // Nobody knows this one. In Firefox, the next one that has too few gets its operands
        isTidy &&= operands.length === 0;
      }

      continue;
    }

    if (operands.length !== count) {
      isTidy = false;

      for (const operand of operands.splice(0, operands.length - count)) {
        unused.push(operand);
      }

      while (operands.length < count && unused.length > 0) {
        operands.unshift(unused.pop()!);
      }
    }

    if (operator === "BI") {
      if (!isTidy) {
        // What was in front of it is not a part of the image
        start = reader.pos - 2;
      }

      operands = [readInlineImage(reader)];
    }

    // A mark counts also without its operands, because something ends it
    if (operands.length >= count || operator === "BMC" || operator === "BDC") {
      each(operator, operands, start, reader.pos);
      start = reader.pos;
    }

    operands = [];
  }
}

/** The operator at the start of a word: `Q` in `Qq`. All of the word if there is none. */
function operatorIn(word: string): string {
  // The reader does not give all of a longer one, which can only be damaged data
  for (let { length } = word; length > 0 && word.length < 32; length--) {
    const start = word.slice(0, length);

    if (isOperator(start)) {
      return start;
    }
  }

  return word;
}

export const isOperator = (word: string): boolean => OPERANDS.has(word) || COLORS.has(word);

/** Short names for entries of images inside of content (8.9.7, tables 93 and 94) */
const KEYS: Record<string, string> = {
  BPC: "BitsPerComponent",
  CS: "ColorSpace",
  D: "Decode",
  DP: "DecodeParms",
  F: "Filter",
  H: "Height",
  IM: "ImageMask",
  I: "Interpolate",
  L: "Length",
  W: "Width",
};
const COLOR_SPACES: Record<string, string> = {
  G: "DeviceGray",
  RGB: "DeviceRGB",
  CMYK: "DeviceCMYK",
  I: "Indexed",
};
const FILTERS: Record<string, string> = {
  AHx: "ASCIIHexDecode",
  A85: "ASCII85Decode",
  LZW: "LZWDecode",
  Fl: "FlateDecode",
  RL: "RunLengthDecode",
  CCF: "CCITTFaxDecode",
  DCT: "DCTDecode",
};

function readInlineImage(reader: Reader): PdfStream {
  const dict = new PdfDict();

  for (;;) {
    const key = reader.next();

    if (key === END || (key instanceof Keyword && key.text === "ID")) {
      break;
    }

    if (key instanceof PdfName) {
      const name = KEYS[key.text] ?? key.text;
      const names = name === "ColorSpace" ? COLOR_SPACES : name === "Filter" ? FILTERS : {};

      const value = longNames(reader.value(), names);

      // Some have both the short and the long name. Viewers take what the short one says
      if (name !== key.text || !dict.has(name)) {
        dict.set(name, value);
      }
    }
  }

  // One white space separates the data
  const start = reader.pos + 1;
  const end = findImageEnd(reader.bytes, start, dict);

  reader.pos = Math.min(end.next, reader.bytes.length);

  return new PdfStream(dict, reader.bytes.subarray(start, end.data));
}

/**
 * Overwrite the hint to make an image inside of content softer, if it has one. Spaces take its
 * place, so that everything else stays where it is.
 *
 * @param start Where the operator before the image ends
 * @returns Whether there was one
 */
export function clearInterpolate(content: Uint8Array, start: number): boolean {
  const reader = new Reader(content, start);
  let isInside = false;
  let isCleared = false;

  for (;;) {
    const { pos } = reader;
    const token = reader.next();

    if (token === END || (token instanceof Keyword && token.text === "ID")) {
      return isCleared;
    }

    if (token instanceof Keyword) {
      isInside ||= token.text === "BI";
    } else if (isInside && token instanceof PdfName) {
      const value = reader.value();

      if ((KEYS[token.text] ?? token.text) === "Interpolate" && value === true) {
        content.fill(0x20, pos, reader.pos);
        isCleared = true;
      }
    }
  }
}

function longNames(value: PdfValue, names: Record<string, string>): PdfValue {
  if (Array.isArray(value)) {
    return value.map(item => longNames(item, names));
  }

  return value instanceof PdfName ? PdfName.of(names[value.text] ?? value.text) : value;
}

const isSpace = (byte: number | undefined): boolean =>
  byte === undefined || byte === 0x20 || (byte >= 0x09 && byte <= 0x0d) || byte === 0;

/** Where the data ends, and where the content goes on. */
function findImageEnd(
  bytes: Uint8Array,
  start: number,
  dict: PdfDict,
): { data: number; next: number } {
  for (const data of [
    start + (dict.number("Length") ?? NaN),
    start + (rawSize(dict) ?? NaN),
    filterEnd(bytes, start, dict),
  ]) {
    let at = data;

    while (at < bytes.length && isSpace(bytes[at])) {
      at++;
    }

    if (isEnd(bytes, at)) {
      return { data, next: at + 2 };
    }
  }

  // Only somebody who unpacks the data knows where it ends, and the same letters can be in it. Then there is more of
  // it behind them, and not the next operator. Most programs write white space in front of the letters, but not all
  let [first, next]: Array<number | undefined> = [];

  for (let at = bytes.indexOf(0x45, start); at >= 0; at = bytes.indexOf(0x45, at + 1)) {
    if (isEnd(bytes, at)) {
      const hasSpace = at === start || isSpace(bytes[at - 1]);

      if (isContent(bytes.subarray(at + 2, at + 100))) {
        return { data: Math.max(start, at - Number(hasSpace)), next: at + 2 };
      }

      first ??= hasSpace ? at : undefined;
      next ??= at;
    }
  }

  const end = first ?? next;

  return end === undefined
    ? { data: bytes.length, next: bytes.length }
    : { data: Math.max(start, end - Number(end === first)), next: end + 2 };
}

/** Whether these bytes can be the start of content, and not more data of an image. */
function isContent(bytes: Uint8Array): boolean {
  const reader = new Reader(bytes);
  const isText = (end: number): boolean =>
    bytes.subarray(0, end).every(byte => isSpace(byte) || isPrintable(byte));

  for (;;) {
    const token = reader.next();

    if (token === END) {
      return isText(bytes.length);
    }

    // The data of another image can come very soon
    if (token instanceof Keyword && token.text !== "BI") {
      return isOperator(operatorIn(token.text)) && isText(token.text === "ID" ? reader.pos : 20);
    }
  }
}

/** Where the data of a filter ends that says so itself. */
function filterEnd(bytes: Uint8Array, start: number, dict: PdfDict): number {
  const filter = deref(dict.array("Filter")?.[0] ?? dict.get("Filter"));

  switch (filter instanceof PdfName ? filter.text : "") {
    case "ASCIIHexDecode":
      return bytes.indexOf(0x3e, start) + 1 || NaN;
    case "ASCII85Decode": {
      // The first of the two signs of the end can be at the start as well, and white space can be between them
      for (let at = bytes.indexOf(0x7e, start); at >= 0; at = bytes.indexOf(0x7e, at)) {
        do {
          at++;
        } while (at < bytes.length && isSpace(bytes[at]));

        if (bytes[at] === 0x3e) {
          return at + 1;
        }
      }

      return NaN;
    }
    case "RunLengthDecode": {
      let at = start;

      while (at < bytes.length && bytes[at] !== 128) {
        at += bytes[at] < 128 ? bytes[at] + 2 : 2;
      }

      return at + 1;
    }
    default:
      return NaN;
  }
}

const isPrintable = (byte: number): boolean => byte > 0x20 && byte < 0x7f;

const isEnd = (bytes: Uint8Array, at: number): boolean =>
  bytes[at] === 0x45 && bytes[at + 1] === 0x49 && isSpace(bytes[at + 2]);

/** The size of an image that is not compressed. */
function rawSize(dict: PdfDict): number | undefined {
  const [width, height] = [dict.number("Width"), dict.number("Height")];
  const space = deref(dict.array("ColorSpace")?.[0] ?? dict.get("ColorSpace"));
  const isMask = dict.bool("ImageMask") === true;
  const components = isMask
    ? 1
    : { DeviceGray: 1, DeviceRGB: 3, DeviceCMYK: 4, Indexed: 1 }[
        space instanceof PdfName ? space.text : ""
      ];
  const bits = isMask ? 1 : (dict.number("BitsPerComponent") ?? 8);

  return dict.has("Filter") ||
    width === undefined ||
    height === undefined ||
    components === undefined
    ? undefined
    : Math.ceil((width * components * bits) / 8) * height;
}
