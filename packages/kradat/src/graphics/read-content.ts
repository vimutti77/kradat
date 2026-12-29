/** Reads the operators that draw a page (ISO 32000-1, 7.8.2). */

import { END, Keyword, Reader } from "../syntax/reader";
import { deref, PdfDict, PdfName, PdfStream, type PdfValue } from "../syntax/values";

/**
 * Give each operator with its operands, and with its place: where the one before it ends, and
 * where it ends itself. An image inside of the content comes as the operator `BI` with a stream.
 */
export function readContent(
  bytes: Uint8Array,
  each: (operator: string, operands: PdfValue[], start: number, end: number) => void,
): void {
  const reader = new Reader(bytes);
  let operands: PdfValue[] = [];
  let start = 0;

  for (;;) {
    const token = reader.next();

    if (token === END) {
      return;
    }

    if (!(token instanceof Keyword)) {
      operands.push(token);
      continue;
    }

    if (token.text === "BI") {
      each("BI", [readInlineImage(reader)], start, reader.pos);
    } else {
      each(token.text, operands, start, reader.pos);
    }

    operands = [];
    start = reader.pos;
  }
}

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
  const size = dict.number("Length") ?? rawSize(dict);

  if (size !== undefined) {
    let at = start + size;

    while (at < bytes.length && isSpace(bytes[at])) {
      at++;
    }

    if (isEnd(bytes, at)) {
      return { data: start + size, next: at + 2 };
    }
  }

  let first: number | undefined;

  for (let at = bytes.indexOf(0x45, start); at >= 0; at = bytes.indexOf(0x45, at + 1)) {
    if (isEnd(bytes, at) && (at === start || isSpace(bytes[at - 1]))) {
      first ??= at;

      // The same letters can be in the data. Then there is more of it behind them
      if (bytes.subarray(at + 2, at + 22).every(byte => isSpace(byte) || isPrintable(byte))) {
        first = at;
        break;
      }
    }
  }

  return first === undefined
    ? { data: bytes.length, next: bytes.length }
    : { data: Math.max(start, first - 1), next: first + 2 };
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
