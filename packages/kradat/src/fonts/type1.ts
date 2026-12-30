/**
 * Type 1 fonts, as far as reading text needs them: names, encoding and widths of the glyphs
 * ("Adobe Type 1 Font Format", 1990).
 */

import { find } from "../syntax/bytes";
import { HEX_VALUE } from "../syntax/chars";
import { Binary } from "./binary";
import { type Encoding, namedEncoding } from "./encodings";
import type { FontFile } from "./font-file";
import { GlyphIndex } from "./glyph-index";
import type { FileMetrics } from "./metrics";

/** Keys for the encrypted part of the file, and for the outlines in it (chapter 7) */
const FILE_KEY = 55665;
const OUTLINE_KEY = 4330;

const EEXEC = Uint8Array.from("eexec", char => char.charCodeAt(0));

export class Type1Font implements FontFile {
  readonly name: string;
  readonly encoding: Encoding;
  readonly metrics: FileMetrics;

  /** The outlines by the names of their glyphs */
  private readonly outlines: Map<string, Uint8Array>;
  /** The number of a glyph is its place here */
  private readonly glyphs: GlyphIndex;
  private readonly scale: number;

  constructor(file: Uint8Array) {
    const bytes = joinSegments(file);
    const marker = find(bytes, EEXEC);
    const clear = latin1(marker < 0 ? bytes : bytes.subarray(0, marker));
    const secret = marker < 0 ? new Uint8Array(0) : decryptPrivate(bytes, marker + EEXEC.length);
    const numbers = (key: string) =>
      (new RegExp(`/${key}\\s*[[{]?([-+\\d.eE\\s]+)`).exec(clear)?.[1] ?? "")
        .trim()
        .split(/\s+/)
        .map(Number);
    const [left = 0, bottom = 0, right = 0, top = 0] = numbers("FontBBox");

    this.name = /\/FontName\s*\/([^\s/]+)/.exec(clear)?.[1] ?? "";
    this.scale = (numbers("FontMatrix")[0] || 0.001) * 1000;
    this.encoding = readEncoding(clear);
    this.outlines = readOutlines(secret);
    // Files can have them in any order, but the number 0 stands for a glyph that is missing
    this.glyphs = new GlyphIndex([...new Set([".notdef", ...this.outlines.keys()])]);
    this.metrics = {
      ascent: top * this.scale,
      descent: bottom * this.scale,
      lineGap: 0,
      capHeight: top * this.scale * 0.75,
      xHeight: top * this.scale * 0.5,
      bbox: [left * this.scale, bottom * this.scale, right * this.scale, top * this.scale],
      italicAngle: numbers("ItalicAngle")[0] || 0,
      stemV: 80,
      fixedPitch: /\/isFixedPitch\s+true/.test(clear),
    };
  }

  get glyphCount(): number {
    return this.glyphs.names.length;
  }

  glyphNamed(name: string): number {
    return this.glyphs.named(name);
  }

  glyphOf(codePoint: number): number {
    return this.glyphs.of(codePoint);
  }

  textOf(glyph: number): string | undefined {
    return this.glyphs.textOf(glyph);
  }

  width(glyph: number): number {
    const outline = this.outlines.get(this.glyphs.names[glyph] ?? "");

    return outline ? readWidth(outline) * this.scale : 0;
  }
}

/** Files for Windows (.pfb) are cut into segments with a header of six bytes */
function joinSegments(file: Uint8Array): Uint8Array {
  if (file[0] !== 0x80) {
    return file;
  }

  const parts: number[] = [];

  for (let at = 0; file[at] === 0x80 && (file[at + 1] === 1 || file[at + 1] === 2);) {
    const size = file[at + 2] | (file[at + 3] << 8) | (file[at + 4] << 16) | (file[at + 5] << 24);

    for (const byte of file.subarray(at + 6, at + 6 + size)) {
      parts.push(byte);
    }

    at += 6 + size;
  }

  return Uint8Array.from(parts);
}

function decryptPrivate(bytes: Uint8Array, from: number): Uint8Array {
  let start = from;

  while (
    bytes[start] === 0x20 ||
    bytes[start] === 0x09 ||
    bytes[start] === 0x0a ||
    bytes[start] === 0x0d
  ) {
    start++;
  }

  const data = bytes.subarray(start);

  // It can be written in hex digits
  if (data.subarray(0, 4).every(byte => HEX_VALUE[byte] >= 0)) {
    const digits = data.filter(byte => HEX_VALUE[byte] >= 0);
    const binary = new Uint8Array(digits.length >> 1);

    for (let i = 0; i < binary.length; i++) {
      binary[i] = (HEX_VALUE[digits[i * 2]] << 4) | HEX_VALUE[digits[i * 2 + 1]];
    }

    return decrypt(binary, FILE_KEY, 4);
  }

  return decrypt(data, FILE_KEY, 4);
}

/** @param skip How many random bytes there are at the start */
function decrypt(data: Uint8Array, key: number, skip: number): Uint8Array {
  const result = new Uint8Array(data.length);
  let state = key;

  for (let i = 0; i < data.length; i++) {
    result[i] = data[i] ^ (state >> 8);
    state = ((data[i] + state) * 52845 + 22719) & 0xffff;
  }

  return result.subarray(skip);
}

function readEncoding(text: string): Encoding {
  const start = text.indexOf("/Encoding");

  if (start < 0 || /^\/Encoding\s+StandardEncoding/.test(text.slice(start, start + 60))) {
    return namedEncoding("StandardEncoding");
  }

  const encoding: Array<string | undefined> = Array.from({ length: 256 });
  const end = /\b(?:readonly\s+)?def\b/.exec(text.slice(start))?.index ?? Infinity;
  const table = text.slice(start);

  // dup 65 /A put
  for (const match of table.matchAll(/dup\s+(\d+(?:#[\da-zA-Z]+)?)\s*\/([^\s/]+)\s+put/g)) {
    const [base, digits] = match[1].split("#");
    const code = digits ? Number.parseInt(digits, Number(base)) : Number(base);

    if (code < 256 && match[2] !== ".notdef") {
      encoding[code] = match[2];
    }
  }

  // Or all names in one array
  if (!encoding.some(Boolean)) {
    const names = [...table.slice(0, end).matchAll(/\/([^\s/\]]+)/g)].slice(1);

    for (const [code, [, name]] of names.slice(0, 256).entries()) {
      encoding[code] = name === ".notdef" ? undefined : name;
    }
  }

  return encoding;
}

/** Entries look like `/A 123 RD <123 bytes> ND`, where RD can have another name. */
function readOutlines(secret: Uint8Array): Map<string, Uint8Array> {
  const outlines = new Map<string, Uint8Array>();
  const text = latin1(secret);
  const randomBytes = Number(/\/lenIV\s+(\d+)/.exec(text)?.[1] ?? 4);
  const entry = /\/([^\s/]+)\s+(\d+)\s+\S+ /y;
  let at = text.indexOf("/CharStrings");

  if (at < 0) {
    return outlines;
  }

  for (at = text.indexOf("/", at + 1); at > 0; at = text.indexOf("/", at)) {
    entry.lastIndex = at;

    const match = entry.exec(text);

    if (!match) {
      at++;
      continue;
    }

    const start = entry.lastIndex;

    at = start + Number(match[2]);
    outlines.set(match[1], decrypt(secret.subarray(start, at), OUTLINE_KEY, randomBytes));
  }

  return outlines;
}

/** Every outline starts with its width: `sbx wx hsbw`, or `sbx sby wx wy sbw` (6.4) */
function readWidth(outline: Uint8Array): number {
  const data = new Binary(outline);
  const stack: number[] = [];

  for (let at = 0; at < data.length;) {
    const byte = data.u8(at++);

    if (byte >= 32 && byte <= 246) {
      stack.push(byte - 139);
    } else if (byte >= 247 && byte <= 250) {
      stack.push((byte - 247) * 256 + data.u8(at++) + 108);
    } else if (byte >= 251 && byte <= 254) {
      stack.push(-(byte - 251) * 256 - data.u8(at++) - 108);
    } else if (byte === 255) {
      stack.push(data.i32(at));
      at += 4;
    } else if (byte === 13) {
      return stack[1] ?? 0;
    } else if (byte === 12 && data.u8(at) === 7) {
      return stack[2] ?? 0;
    } else if (byte === 12 && data.u8(at) === 12) {
      const divisor = stack.pop() ?? 1;

      stack.push((stack.pop() ?? 0) / divisor);
      at++;
    } else {
      return 0;
    }
  }

  return 0;
}

function latin1(bytes: Uint8Array): string {
  const parts: string[] = [];

  for (let at = 0; at < bytes.length; at += 8192) {
    parts.push(String.fromCharCode(...bytes.subarray(at, at + 8192)));
  }

  return parts.join("");
}
