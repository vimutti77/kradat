/** Writes values the way they are in a file (ISO 32000-1, 7.3). */

import type { ByteBuffer } from "./bytes";
import { CHAR_CLASS, REGULAR } from "./chars";
import { PdfError } from "./errors";
import { encodeName } from "./reader";
import { PdfDict, PdfName, PdfRef, PdfStream, PdfString, type PdfValue } from "./values";

/** Values nested deeper than this contain themselves */
const MAX_DEPTH = 1000;

/** Write a number without an exponent, which PDF does not have. */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new PdfError("invalid-use", `${value} is not a number that a PDF can have`);
  }

  if (Number.isInteger(value)) {
    return Math.abs(value) < 1e21 ? String(value || 0) : BigInt(value).toString();
  }

  const text = String(value);

  // Tiny numbers. More digits than this make no difference to anyone
  return text.includes("e")
    ? value
        .toFixed(20)
        .replace(/\.?0+$/, "")
        .replace(/^-0$/, "0")
    : text;
}

/**
 * Write a value.
 *
 * @param refText How to write a reference
 */
export function serialize(
  out: ByteBuffer,
  value: PdfValue,
  refText: (ref: PdfRef) => string,
  depth = 0,
): void {
  if (depth > MAX_DEPTH) {
    throw new PdfError("invalid-use", "A dictionary or array contains itself");
  }

  if (value instanceof PdfName) {
    writeName(out, value.text);
  } else if (value instanceof PdfString) {
    (value.hex ? writeHex : writeLiteral)(out, value.bytes);
  } else if (Array.isArray(value)) {
    out.push(0x5b);

    for (const item of value) {
      serialize(out, item, refText, depth + 1);
    }

    out.push(0x5d);
  } else if (value instanceof PdfDict) {
    out.text("<<");

    for (const [key, item] of value.entries()) {
      writeName(out, key);
      serialize(out, item, refText, depth + 1);
    }

    out.text(">>");
  } else if (value instanceof PdfStream) {
    throw new PdfError("invalid-use", "A stream has to be an object of its own");
  } else {
    writeWord(
      out,
      typeof value === "number"
        ? formatNumber(value)
        : value instanceof PdfRef
          ? refText(value)
          : String(value),
    );
  }
}

/** Write something that must not touch a word before it. */
function writeWord(out: ByteBuffer, word: string): void {
  const before = out.length > 0 ? out.reserve(0)[out.length - 1] : 0x20;

  // Damaged files can have names without any letter, and only the slash of them is there
  if (CHAR_CLASS[before] === REGULAR || before === 0x2f) {
    out.push(0x20);
  }

  out.text(word);
}

const HEX_DIGITS = "0123456789abcdef";

function writeName(out: ByteBuffer, name: string): void {
  out.push(0x2f);

  // Nearly all names, in which every character stands for itself
  if (/^[\w+.-]*$/.test(name)) {
    out.text(name);

    return;
  }

  for (const byte of encodeName(name)) {
    if (byte > 0x20 && byte < 0x7f && byte !== 0x23 && CHAR_CLASS[byte] === REGULAR) {
      out.push(byte);
    } else {
      out.text(`#${HEX_DIGITS[byte >> 4]}${HEX_DIGITS[byte & 15]}`);
    }
  }
}

function writeHex(out: ByteBuffer, bytes: Uint8Array): void {
  const buffer = out.reserve(bytes.length * 2 + 2);

  buffer[out.length++] = 0x3c;

  for (const byte of bytes) {
    buffer[out.length++] = HEX_DIGITS.charCodeAt(byte >> 4);
    buffer[out.length++] = HEX_DIGITS.charCodeAt(byte & 15);
  }

  buffer[out.length++] = 0x3e;
}

function writeLiteral(out: ByteBuffer, bytes: Uint8Array): void {
  out.push(0x28);

  for (const byte of bytes) {
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) {
      out.push(0x5c);
      out.push(byte);
    } else if (byte === 0x0d) {
      // A reader would turn it into a line feed
      out.text("\\r");
    } else {
      out.push(byte);
    }
  }

  out.push(0x29);
}
