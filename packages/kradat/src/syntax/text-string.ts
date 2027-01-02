/**
 * Text strings: titles, field values, bookmarks (ISO 32000-1, 7.9.2.2).
 *
 * They are UTF-16 or UTF-8 with a byte order mark, or else PDFDocEncoding.
 */

/** Code points of the PDFDocEncoding bytes that differ from Latin-1 (Annex D.3) */
const PDF_DOC_SPECIAL: ReadonlyArray<readonly [firstByte: number, chars: string]> = [
  [0x18, "\u02d8\u02c7\u02c6\u02d9\u02dd\u02db\u02da\u02dc"],
  [0x80, "\u2022\u2020\u2021\u2026\u2014\u2013\u0192\u2044\u2039\u203a\u2212\u2030\u201e\u201c"],
  [0x8e, "\u201d\u2018\u2019\u201a\u2122\ufb01\ufb02\u0141\u0152\u0160\u0178\u017d\u0131\u0142"],
  [0x9c, "\u0153\u0161\u017e"],
  [0xa0, "\u20ac"],
];

const charOfByte = Array.from({ length: 256 }, (_, byte) => String.fromCharCode(byte));

for (const [firstByte, chars] of PDF_DOC_SPECIAL) {
  for (let i = 0; i < chars.length; i++) {
    charOfByte[firstByte + i] = chars[i];
  }
}

const byteOfChar = new Map(charOfByte.map((char, byte) => [char, byte]));

const startsWith = (bytes: Uint8Array, ...mark: number[]): boolean =>
  mark.every((byte, i) => bytes[i] === byte);

/** Decode a text string. Bytes that make no sense are replaced, never refused. */
export function decodeText(bytes: Uint8Array): string {
  if (startsWith(bytes, 0xfe, 0xff)) {
    return withoutLanguage(new TextDecoder("utf-16be").decode(bytes));
  }

  if (startsWith(bytes, 0xff, 0xfe)) {
    return withoutLanguage(new TextDecoder("utf-16le").decode(bytes));
  }

  if (startsWith(bytes, 0xef, 0xbb, 0xbf)) {
    return withoutLanguage(new TextDecoder().decode(bytes));
  }

  let text = "";

  for (const byte of bytes) {
    text += charOfByte[byte];
  }

  return text;
}

/** Remove language codes, which stand between two escape characters */
function withoutLanguage(text: string): string {
  const parts = text.split("\u001b");

  // Every second part is a language, if the escapes come in pairs
  return parts.length % 2 === 1 ? parts.filter((_, i) => i % 2 === 0).join("") : text;
}

/** Encode a text string: one byte for each character if possible, else UTF-16. */
export function encodeText(text: string): Uint8Array {
  const bytes = encodePdfDoc(text);

  return bytes && !hasMark(bytes) ? bytes : encodeUtf16(text);
}

/** Encode a text in PDFDocEncoding. Undefined if it has a character that is not there. */
export function encodePdfDoc(text: string): Uint8Array | undefined {
  const bytes = new Uint8Array(text.length);

  for (let i = 0; i < text.length; i++) {
    const byte = byteOfChar.get(text[i]);

    if (byte === undefined) {
      return undefined;
    }

    bytes[i] = byte;
  }

  return bytes;
}

/** Whether the first bytes would be read as a byte order mark */
const hasMark = (bytes: Uint8Array): boolean =>
  startsWith(bytes, 0xfe, 0xff) ||
  startsWith(bytes, 0xff, 0xfe) ||
  startsWith(bytes, 0xef, 0xbb, 0xbf);

function encodeUtf16(text: string): Uint8Array {
  const bytes = new Uint8Array(2 + text.length * 2);

  bytes.set([0xfe, 0xff]);

  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);

    bytes[2 + i * 2] = unit >> 8;
    bytes[3 + i * 2] = unit & 0xff;
  }

  return bytes;
}
