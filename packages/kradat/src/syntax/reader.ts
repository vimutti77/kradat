/**
 * Reads values from bytes: the inside of a file, an object stream or page content.
 *
 * It never throws on bad input. What cannot be read is skipped, as other viewers do.
 */

import { CHAR_CLASS, DELIMITER, HEX_VALUE, isDigit, REGULAR, SPACE } from "./chars";
import { type PdfArray, PdfDict, PdfName, type PdfRef, PdfString, type PdfValue } from "./values";

/** A bare word: an operator, or a keyword such as `endobj`. */
export class Keyword {
  constructor(readonly text: string) {}
}

/** What `next()` gives after the last value. */
export const END = Symbol("end of data");

/** Makes a reference of its number and its generation */
export type MakeRef = (num: number, gen: number) => PdfRef;

export interface ReaderOptions {
  /** Makes `12 0 R` a reference. Page content has none, so leave it out there. */
  ref?: MakeRef;
}

/** Arrays and dictionaries nested deeper than this are an attack, not a document */
const MAX_DEPTH = 500;

/** Keywords that end an object, also when a closing bracket is missing. CMaps have the last one */
const ENDS_OBJECT = new Set(["endobj", "stream", "endstream", "obj", "xref", "trailer", "def"]);

/**
 * Names that were read a moment ago, by a number that their bytes give. A file has few different ones,
 * but each of them thousands of times, and to make a text of the bytes takes most of the time.
 */
const RECENT_NAMES: Array<PdfName | undefined> = Array.from({ length: 1024 });

/** These names stay in memory, so longer ones are not among them. Names of the standard are shorter */
const MAX_RECENT_LENGTH = 32;

const CLOSE_ARRAY = new Keyword("]");
const CLOSE_DICT = new Keyword(">>");

const ESCAPES: Record<string, number> = { n: 0x0a, r: 0x0d, t: 0x09, b: 0x08, f: 0x0c };

export class Reader {
  /** Whether the data ended before a value did, such as a text without its closing bracket */
  isCut = false;
  /** Whether something was wrong, so that other programs can read another value than this one */
  isUnclear = false;
  private depth = 0;

  constructor(
    readonly bytes: Uint8Array,
    public pos = 0,
    private readonly options: ReaderOptions = {},
  ) {}

  /**
   * Skip white space and comments.
   *
   * @param limit Where to stop, also inside of them
   */
  skipSpace(limit = this.bytes.length): void {
    const { bytes } = this;
    const end = Math.min(limit, bytes.length);

    while (this.pos < end) {
      const byte = bytes[this.pos];

      if (byte === 0x25) {
        while (this.pos < end && bytes[this.pos] !== 0x0a && bytes[this.pos] !== 0x0d) {
          this.pos++;
        }
      } else if (CHAR_CLASS[byte] === SPACE) {
        this.pos++;
      } else {
        return;
      }
    }
  }

  /** Read a value. A keyword or the end of the data gives null. */
  value(): PdfValue {
    const value = this.next();

    return value instanceof Keyword || value === END ? null : value;
  }

  /** Read a value or a keyword. */
  next(): PdfValue | Keyword | typeof END {
    this.skipSpace();

    const { bytes } = this;

    if (this.pos >= bytes.length) {
      this.isCut = true;
      this.isUnclear = true;

      return END;
    }

    const byte = bytes[this.pos];

    switch (byte) {
      case 0x2f: // /
        this.pos++;

        return this.name();
      case 0x28: // (
        this.pos++;

        return this.literalString();
      case 0x5b: // [
        this.pos++;

        return this.array();
      case 0x3c: // <
        if (bytes[this.pos + 1] === 0x3c) {
          this.pos += 2;

          return this.dict();
        }

        this.pos++;

        return this.hexString();
      case 0x5d: // ]
        this.pos++;

        return CLOSE_ARRAY;
      case 0x3e: // >
        this.pos += bytes[this.pos + 1] === 0x3e ? 2 : 1;

        return CLOSE_DICT;
      default:
    }

    if (isDigit(byte)) {
      return this.numberOrRef();
    }

    if (byte === 0x2b || byte === 0x2d || byte === 0x2e) {
      return this.number();
    }

    if (CHAR_CLASS[byte] === DELIMITER) {
      // A stray ) or a brace
      this.pos++;

      return new Keyword(String.fromCharCode(byte));
    }

    return this.keyword();
  }

  /**
   * Read digits at the current position, or give undefined and stay there.
   *
   * @param limit Where to stop, also inside of them
   */
  integer(limit = this.bytes.length): number | undefined {
    const start = this.pos;
    let value = 0;

    while (this.pos < limit && isDigit(this.bytes[this.pos])) {
      value = value * 10 + this.bytes[this.pos++] - 0x30;
    }

    return this.pos > start ? value : undefined;
  }

  /** Whether the ASCII text is at the current position. Moves behind it if so. */
  take(text: string): boolean {
    for (let i = 0; i < text.length; i++) {
      if (this.bytes[this.pos + i] !== text.charCodeAt(i)) {
        return false;
      }
    }

    this.pos += text.length;

    return true;
  }

  private numberOrRef(): PdfValue {
    const num = this.number();
    const { ref } = this.options;

    if (!ref || !Number.isInteger(num)) {
      return num;
    }

    // Look for "0 R" behind the number
    const end = this.pos;

    this.skipSpace();

    const gen = this.pos > end ? this.integer() : undefined;

    if (gen !== undefined) {
      this.skipSpace();

      if (
        this.bytes[this.pos] === 0x52 &&
        CHAR_CLASS[this.bytes[this.pos + 1] ?? 0x20] !== REGULAR
      ) {
        this.pos++;

        return ref(num, gen);
      }
    }

    this.pos = end;

    return num;
  }

  private number(): number {
    const { bytes } = this;
    let negative = false;
    let value = 0;
    let scale = 0;

    const signs = this.pos;

    // Some writers put two signs
    while (bytes[this.pos] === 0x2d || bytes[this.pos] === 0x2b) {
      negative ||= bytes[this.pos] === 0x2d;
      this.pos++;
    }

    const start = this.pos;

    this.isUnclear ||= start > signs + 1;
    let digits = 0;

    for (; this.pos < bytes.length; this.pos++) {
      const byte = bytes[this.pos];

      if (isDigit(byte)) {
        digits++;
        value = value * 10 + byte - 0x30;
        scale *= 10;
      } else if (byte === 0x2e && scale === 0) {
        scale = 1;
      } else if (byte === 0x2d) {
        // It has no meaning inside of a number, and is ignored
        this.isUnclear = true;
      } else {
        break;
      }
    }

    // Such as `1.2.3` or `12pt`
    this.isUnclear ||= digits === 0 || CHAR_CLASS[bytes[this.pos] ?? 0x20] === REGULAR;

    if (digits > 15) {
      // Too many digits to add up without rounding
      const text = String.fromCharCode(...bytes.subarray(start, Math.min(this.pos, start + 400)));

      value = Number(text.replaceAll("-", ""));
      scale = 1;
    }

    if (scale > 1) {
      value /= scale;
    }

    return negative && value !== 0 ? -value : value || 0;
  }

  private name(): PdfName {
    const { bytes } = this;
    const start = this.pos;
    let plain = true;
    let hash = 0;

    while (this.pos < bytes.length && CHAR_CLASS[bytes[this.pos]] === REGULAR) {
      const byte = bytes[this.pos++];

      hash = (Math.imul(hash, 31) + byte) | 0;
      plain &&= byte !== 0x23 && byte < 0x80;
    }

    if (plain) {
      const place = (hash ^ (hash >>> 10)) & (RECENT_NAMES.length - 1);
      const recent = RECENT_NAMES[place];

      if (recent && isText(recent.text, bytes, start, this.pos)) {
        return recent;
      }

      const name = PdfName.of(String.fromCharCode(...bytes.subarray(start, this.pos)));

      if (this.pos - start <= MAX_RECENT_LENGTH) {
        RECENT_NAMES[place] = name;
      }

      return name;
    }

    const decoded: number[] = [];

    for (let i = start; i < this.pos; i++) {
      const high = HEX_VALUE[bytes[i + 1] ?? 0];
      const low = HEX_VALUE[bytes[i + 2] ?? 0];

      if (bytes[i] === 0x23 && i + 2 < this.pos && high >= 0 && low >= 0) {
        decoded.push(high * 16 + low);
        i += 2;
      } else {
        decoded.push(bytes[i]);
      }
    }

    return PdfName.of(decodeName(Uint8Array.from(decoded)));
  }

  private literalString(): PdfString {
    const { bytes } = this;
    const out: number[] = [];
    let open = 1;

    for (;;) {
      if (this.pos >= bytes.length) {
        this.isCut = true;
        this.isUnclear = true;
        break;
      }

      let byte = bytes[this.pos++];

      if (byte === 0x28) {
        open++;
      } else if (byte === 0x29 && --open === 0) {
        break;
      } else if (byte === 0x0d) {
        // Every kind of line end counts as a line feed
        byte = 0x0a;
        this.pos += bytes[this.pos] === 0x0a ? 1 : 0;
      } else if (byte === 0x5c) {
        const escaped = this.escape();

        if (escaped === undefined) {
          continue;
        }

        byte = escaped;
      }

      out.push(byte);
    }

    return new PdfString(Uint8Array.from(out));
  }

  /** The byte an escape sequence stands for, or undefined if for none. */
  private escape(): number | undefined {
    const { bytes } = this;
    const byte = bytes[this.pos++];

    if (byte >= 0x30 && byte <= 0x37) {
      let code = byte - 0x30;

      for (let i = 0; i < 2 && bytes[this.pos] >= 0x30 && bytes[this.pos] <= 0x37; i++) {
        code = code * 8 + bytes[this.pos++] - 0x30;
      }

      return code & 0xff;
    }

    if (byte === 0x0a) {
      return undefined;
    }

    if (byte === 0x0d) {
      this.pos += bytes[this.pos] === 0x0a ? 1 : 0;

      return undefined;
    }

    return ESCAPES[String.fromCharCode(byte)] ?? byte;
  }

  private hexString(): PdfString {
    const { bytes } = this;
    const out: number[] = [];
    let high = -1;

    for (;;) {
      if (this.pos >= bytes.length) {
        this.isCut = true;
        this.isUnclear = true;
        break;
      }

      const byte = bytes[this.pos++];

      if (byte === 0x3e) {
        break;
      }

      const digit = HEX_VALUE[byte];

      if (digit < 0) {
        continue;
      }

      if (high < 0) {
        high = digit;
      } else {
        out.push(high * 16 + digit);
        high = -1;
      }
    }

    if (high >= 0) {
      out.push(high * 16);
    }

    return new PdfString(Uint8Array.from(out), true);
  }

  private array(): PdfArray {
    const items: PdfArray = [];

    if (++this.depth > MAX_DEPTH) {
      this.pos = this.bytes.length;
    }

    for (;;) {
      const start = this.pos;
      const item = this.next();

      if (item === END || item === CLOSE_ARRAY) {
        break;
      }

      if (item instanceof Keyword) {
        this.isUnclear = true;

        if (item === CLOSE_DICT || ENDS_OBJECT.has(item.text)) {
          this.pos = start;
          break;
        }

        continue;
      }

      items.push(item);
    }

    this.depth--;

    return items;
  }

  private dict(): PdfDict {
    const dict = new PdfDict();
    /** The keys with nothing, which are not in the dictionary */
    let empty: Set<string> | undefined;
    let hasTwoTypes = false;

    if (++this.depth > MAX_DEPTH) {
      this.pos = this.bytes.length;
    }

    for (;;) {
      const start = this.pos;
      const key = this.next();

      if (key === END || key === CLOSE_DICT) {
        break;
      }

      if (key instanceof Keyword && ENDS_OBJECT.has(key.text)) {
        this.isUnclear = true;
        this.pos = start;
        break;
      }

      if (!(key instanceof PdfName)) {
        this.isUnclear = true;
        continue;
      }

      const valueStart = this.pos;
      const value = this.next();

      if (value === END) {
        break;
      }

      if (value instanceof Keyword) {
        // The value is missing: let the next round see what is there instead
        this.isUnclear = true;
        this.pos = valueStart;

        if (value !== CLOSE_DICT && !ENDS_OBJECT.has(value.text)) {
          this.next();
        }
      } else {
        const { text } = key;

        if (dict.has(text) || empty?.has(text)) {
          // Some programs take the first value, and others the last one
          hasTwoTypes ||= text === "Type";
          this.isUnclear ||= text !== "Type";
        }

        if (value === null) {
          (empty ??= new Set()).add(text);
        }

        dict.set(text, value);
      }
    }

    // For signatures, the type means nothing, and some timestamps have two
    this.isUnclear ||= hasTwoTypes && !dict.has("ByteRange");
    this.depth--;

    return dict;
  }

  private keyword(): PdfValue | Keyword {
    const { bytes } = this;
    const start = this.pos;

    while (this.pos < bytes.length && CHAR_CLASS[bytes[this.pos]] === REGULAR) {
      this.pos++;
    }

    // Nothing in a PDF is longer, so do not build huge strings from binary data
    const text = String.fromCharCode(...bytes.subarray(start, Math.min(this.pos, start + 128)));

    switch (text) {
      case "true":
        return true;
      case "false":
        return false;
      case "null":
        return null;
      default:
        return new Keyword(text);
    }
  }
}

/** Whether these bytes, which are all ASCII, say this text. */
function isText(text: string, bytes: Uint8Array, start: number, end: number): boolean {
  if (text.length !== end - start) {
    return false;
  }

  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) !== bytes[start + i]) {
      return false;
    }
  }

  return true;
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Names should be UTF-8. In others, each byte that is not ASCII becomes a lone
 * surrogate, U+DC80 to U+DCFF, so that {@link encodeName} can write the same bytes.
 */
export function decodeName(bytes: Uint8Array): string {
  try {
    return utf8.decode(bytes);
  } catch {
    return Array.from(bytes, byte => String.fromCharCode(byte < 0x80 ? byte : 0xdc00 + byte)).join(
      "",
    );
  }
}

const encoder = new TextEncoder();
/** With the flag, it does not find the second half of a character such as an emoji */
const LONE_SURROGATE = /[\udc80-\udcff]/u;

export function encodeName(text: string): Uint8Array {
  // Files have thousands of names, and nearly all of them are UTF-8
  if (!LONE_SURROGATE.test(text)) {
    return encoder.encode(text);
  }

  return Uint8Array.from(
    Array.from(text).flatMap(char =>
      LONE_SURROGATE.test(char) ? char.charCodeAt(0) & 0xff : [...encoder.encode(char)],
    ),
  );
}
