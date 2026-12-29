/** Reads CMaps from the streams of a PDF file. */

import { decodeStream } from "../syntax/filters";
import { END, Keyword, Reader } from "../syntax/reader";
import { PdfName, PdfStream, PdfString, type PdfValue } from "../syntax/values";
import { predefinedCMap } from "./cjk";
import { CMap, toNumber } from "./cmap";

/** The CMap of an `/Encoding` or `/ToUnicode` entry. */
export function readCMap(value: PdfValue | undefined, depth = 0): CMap | undefined {
  if (value instanceof PdfName) {
    return predefinedCMap(value.text);
  }

  if (!(value instanceof PdfStream)) {
    return undefined;
  }

  const cmap = parseCMap(decodeStream(value).data);
  const base = value.dict.get("UseCMap");

  cmap.vertical ||= value.dict.number("WMode") === 1;

  if (base && !cmap.base && depth < 8) {
    cmap.base = readCMap(base, depth + 1);
  }

  return cmap;
}

/** Larger ranges of glyphs than the format has codes for are damage */
const MAX_LISTED = 0x10000;

export function parseCMap(data: Uint8Array): CMap {
  const cmap = new CMap();
  const reader = new Reader(data);
  let values: PdfValue[] = [];

  for (let token = reader.next(); token !== END; token = reader.next()) {
    if (!(token instanceof Keyword)) {
      values.push(token);
      continue;
    }

    switch (token.text) {
      case "endcodespacerange":
        for (const [low, high] of groups(values, 2)) {
          if (low instanceof PdfString && high instanceof PdfString && low.bytes.length) {
            cmap.spaces.push({ low: low.bytes, high: high.bytes });
          }
        }
        break;
      case "endcidchar":
        for (const [code, cid] of groups(values, 2)) {
          if (code instanceof PdfString && typeof cid === "number") {
            cmap.cids.set(toNumber(code.bytes), toNumber(code.bytes), cid);
          }
        }
        break;
      case "endcidrange":
        for (const [first, last, cid] of groups(values, 3)) {
          if (first instanceof PdfString && last instanceof PdfString && typeof cid === "number") {
            cmap.cids.set(toNumber(first.bytes), toNumber(last.bytes), cid);
          }
        }
        break;
      case "endbfchar":
        for (const [code, text] of groups(values, 2)) {
          if (code instanceof PdfString) {
            setText(cmap, toNumber(code.bytes), toNumber(code.bytes), text);
          }
        }
        break;
      case "endbfrange":
        for (const [first, last, text] of groups(values, 3)) {
          if (first instanceof PdfString && last instanceof PdfString) {
            const [from, to] = [toNumber(first.bytes), toNumber(last.bytes)];

            setText(cmap, from, to, text);
            // Only the last byte of a text counts up (9.10.3)
            cmap.hasLongRanges ||=
              text instanceof PdfString && (text.bytes.at(-1) ?? 0) + to - from > 0xff;
          }
        }
        break;
      case "usecmap": {
        const name = values.at(-1);

        if (name instanceof PdfName) {
          cmap.base = predefinedCMap(name.text);
        }
        break;
      }
      case "def": {
        const [key, value] = values.slice(-2);

        if (key instanceof PdfName && key.text === "WMode") {
          cmap.vertical = value === 1;
        }
        break;
      }
    }

    values = [];
  }

  return cmap;
}

function* groups(values: readonly PdfValue[], size: number): Generator<PdfValue[]> {
  for (let i = 0; i + size <= values.length; i += size) {
    yield values.slice(i, i + size);
  }
}

function setText(cmap: CMap, first: number, last: number, value: PdfValue): void {
  if (Array.isArray(value)) {
    const count = Math.min(value.length, last - first + 1, MAX_LISTED);

    for (let i = 0; i < count; i++) {
      setText(cmap, first + i, first + i, value[i]);
    }
  } else if (value instanceof PdfString && value.bytes.length) {
    cmap.texts.set(first, last, utf16(value.bytes));
  } else if (value instanceof PdfName) {
    // Allowed instead of the text, but hardly ever used
    cmap.texts.set(first, first, value.text);
  }
}

/** Single bytes are against the rules, and mean what they say */
function utf16(bytes: Uint8Array): string {
  if (bytes.length === 1) {
    return String.fromCharCode(bytes[0]);
  }

  let text = "";

  for (let i = 0; i + 1 < bytes.length; i += 2) {
    text += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
  }

  return text;
}
