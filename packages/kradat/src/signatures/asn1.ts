/** Reads and writes ASN.1, the format of certificates, keys and signatures (ITU-T X.690). */

import { PdfError } from "../syntax/errors";

/** The first byte of a value */
export const Tag = {
  integer: 0x02,
  bitString: 0x03,
  octetString: 0x04,
  null: 0x05,
  oid: 0x06,
  enumerated: 0x0a,
  utf8String: 0x0c,
  bmpString: 0x1e,
  utcTime: 0x17,
  generalizedTime: 0x18,
  sequence: 0x30,
  set: 0x31,
} as const;

/** Set if a value consists of others */
const CONSTRUCTED = 0x20;
/** The kind of `[0]`, `[1]` and so on, whose meaning depends on where they are */
const CONTEXT = 0x80;

const MAX_DEPTH = 32;

const damaged = (): PdfError =>
  new PdfError(
    "invalid-file",
    "This is not in the format of certificates and signatures (ASN.1), or it is damaged",
  );

export class Asn1 {
  private known: Asn1[] | undefined;

  private constructor(
    readonly tag: number,
    /** All of it, with the tag and the length */
    readonly bytes: Uint8Array,
    readonly content: Uint8Array,
  ) {}

  /** Read one value. What comes after it does not matter. */
  static read(bytes: Uint8Array): Asn1 {
    return Asn1.readAt(bytes, 0, 0);
  }

  private static readAt(bytes: Uint8Array, start: number, depth: number): Asn1 {
    const tag = bytes[start];
    let pos = start + 1;

    // Tags above 30 take several bytes. Nothing that is read here has one, but it can be passed over
    if ((tag & 0x1f) === 0x1f) {
      while (bytes[pos++] & 0x80) {
        // The last byte is the one without this bit
      }
    }

    const first = bytes[pos++];

    if (first === undefined || depth > MAX_DEPTH) {
      throw damaged();
    }

    if (first === 0x80) {
      return Asn1.readOpen(bytes, start, pos, depth);
    }

    let length = first;

    if (first > 0x80) {
      length = 0;

      for (const end = pos + (first & 0x7f); pos < end; pos++) {
        length = length * 256 + bytes[pos];
      }
    }

    // Also if the length itself was cut off, and is not a number
    if (!(pos + length <= bytes.length)) {
      throw damaged();
    }

    return new Asn1(tag, bytes.subarray(start, pos + length), bytes.subarray(pos, pos + length));
  }

  /** A value that does not say its length, but ends with two zeros. Some old programs write them. */
  private static readOpen(bytes: Uint8Array, start: number, from: number, depth: number): Asn1 {
    let pos = from;

    while (bytes[pos] !== 0 || bytes[pos + 1] !== 0) {
      pos += Asn1.readAt(bytes, pos, depth + 1).bytes.length;
    }

    return new Asn1(bytes[start], bytes.subarray(start, pos + 2), bytes.subarray(from, pos));
  }

  /** The values that it consists of. */
  get items(): readonly Asn1[] {
    if (!this.known) {
      this.known = [];

      for (let pos = 0; pos < this.content.length;) {
        const item = Asn1.readAt(this.content, pos, 0);

        this.known.push(item);
        pos += item.bytes.length;
      }
    }

    return this.known;
  }

  /** One of the values that it consists of, which has to be there. */
  at(index: number): Asn1 {
    const item = this.items[index];

    if (!item) {
      throw damaged();
    }

    return item;
  }

  /** The value `[number]`, if there is one. */
  tagged(number: number): Asn1 | undefined {
    return this.items.find(({ tag }) => (tag & ~CONSTRUCTED) === (CONTEXT | number));
  }

  /** The bytes of an octet string, which can be in several parts, and these again. Damaged files have any number of them */
  get octets(): Uint8Array {
    const parts: Uint8Array[] = [];
    const waiting: Asn1[] = [this];

    for (let part = waiting.pop(); part; part = waiting.pop()) {
      if (part.tag & CONSTRUCTED) {
        for (let i = part.items.length - 1; i >= 0; i--) {
          waiting.push(part.items[i]);
        }
      } else {
        parts.push(part.content);
      }
    }

    return concat(parts);
  }

  /** The bytes of a bit string. All that is read here has whole bytes. */
  get bits(): Uint8Array {
    return this.content.subarray(1);
  }

  get integer(): number {
    if (this.tag !== Tag.integer || this.content.length > 6) {
      throw damaged();
    }

    return this.content.reduce((value, byte) => value * 256 + byte, 0);
  }

  /** An object identifier such as `1.2.840.113549`. */
  get oid(): string {
    if (this.tag !== Tag.oid) {
      throw damaged();
    }

    const parts: number[] = [];
    let part = 0;

    for (const byte of this.content) {
      part = part * 128 + (byte & 0x7f);

      if (byte < 0x80) {
        parts.push(part);
        part = 0;
      }
    }

    // The first two are in one number
    const [both = 0, ...others] = parts;
    const first = Math.min(2, Math.floor(both / 40));

    return [first, both - first * 40, ...others].join(".");
  }

  get text(): string {
    // In the others, everything beyond ASCII is rare, and in practice Latin
    const encoding =
      this.tag === Tag.utf8String
        ? "utf-8"
        : this.tag === Tag.bmpString
          ? "utf-16be"
          : "windows-1252";

    return new TextDecoder(encoding).decode(this.content);
  }

  get date(): Date {
    const text = new TextDecoder().decode(this.content);
    // Two digits are the years from 1950 to 2049 (RFC 5280, 4.1.2.5.1)
    const full = this.tag === Tag.utcTime ? `${text < "50" ? "20" : "19"}${text}` : text;
    const date = new Date(
      full.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\.\d+)?Z$/, "$1-$2-$3T$4:$5:$6$7Z"),
    );

    if (Number.isNaN(date.getTime())) {
      throw damaged();
    }

    return date;
  }
}

export function concat(parts: readonly Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let pos = 0;

  for (const part of parts) {
    all.set(part, pos);
    pos += part.length;
  }

  return all;
}

export const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

/** Write a value with the shortest length, as signatures need it. */
export function encode(tag: number, ...parts: readonly Uint8Array[]): Uint8Array {
  const { length } = concat(parts);
  const size: number[] = [];

  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) {
    size.unshift(rest % 256);
  }

  const start = length < 0x80 ? [tag, length] : [tag, 0x80 | size.length, ...size];

  return concat([Uint8Array.from(start), ...parts]);
}

export const sequence = (...items: readonly Uint8Array[]): Uint8Array =>
  encode(Tag.sequence, ...items);

/** A set has to be in the order of its bytes (11.6). */
export const setOf = (...items: readonly Uint8Array[]): Uint8Array =>
  encode(Tag.set, ...items.toSorted(compare));

function compare(a: Uint8Array, b: Uint8Array): number {
  const i = a.findIndex((byte, index) => byte !== b[index]);

  return i < 0 ? a.length - b.length : a[i] - (b[i] ?? -1);
}

/** The value `[number]` that consists of others. */
export const tagged = (number: number, ...items: readonly Uint8Array[]): Uint8Array =>
  encode(CONTEXT | CONSTRUCTED | number, ...items);

export const octetString = (bytes: Uint8Array): Uint8Array => encode(Tag.octetString, bytes);

export const NULL = /* @__PURE__ */ (() => encode(Tag.null))();

/** A number that is not negative, given with its highest byte first. */
export function integer(value: number | Uint8Array): Uint8Array {
  if (typeof value === "number") {
    return integer(Uint8Array.of(value >>> 24, value >>> 16, value >>> 8, value));
  }

  const start = value.findIndex(byte => byte !== 0);
  const bytes = start < 0 ? new Uint8Array(1) : value.subarray(start);

  // The highest bit is the sign
  return encode(Tag.integer, new Uint8Array(bytes[0] > 0x7f ? 1 : 0), bytes);
}

export function oid(text: string): Uint8Array {
  const [first, second, ...others] = text.split(".").map(Number);
  const bytes = [first * 40 + second, ...others].flatMap(part => {
    const digits = [part % 128];

    for (let rest = Math.floor(part / 128); rest > 0; rest = Math.floor(rest / 128)) {
      digits.unshift((rest % 128) | 0x80);
    }

    return digits;
  });

  return encode(Tag.oid, Uint8Array.from(bytes));
}
