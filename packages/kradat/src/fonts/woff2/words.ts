/** The dictionary of Brotli (RFC 7932, 8): words of web pages in many languages. */

import { decodeStream } from "../../syntax/filters";
import { PdfDict, PdfName, PdfStream } from "../../syntax/values";
import { damaged } from "./errors";
import { CHANGES, WORDS } from "./words.generated";

/** How many bits the number of a word has, for each length */
const BITS = [0, 0, 0, 0, 10, 10, 11, 11, 10, 10, 10, 10, 10, 9, 9, 8, 7, 7, 8, 7, 7, 6, 6, 5, 5];
const SHORTEST = 4;

let words: Uint8Array | undefined;

/** Fonts are packed without most of it, so that it is only unpacked if there is a word */
function loadWords(): Uint8Array {
  const packed = Uint8Array.from(atob(WORDS), char => char.charCodeAt(0));

  return decodeStream(new PdfStream(new PdfDict({ Filter: PdfName.of("FlateDecode") }), packed))
    .data;
}

/** Where the words of each length start */
const STARTS = /* @__PURE__ */ (() =>
  BITS.reduce<number[]>(
    (starts, bits, length) => [
      ...starts,
      starts[length] + (length < SHORTEST ? 0 : length << bits),
    ],
    [0],
  ))();

/** Kinds of changes. The next ones leave out up to 9 bytes, first at the start, and then at the end */
const FIRST_CAPITAL = 1;
const CAPITALS = 2;
const OMITTED = 9;

/** Get a word. Its number also says what is changed in it. */
export function wordOf(length: number, number: number): Uint8Array {
  const change = CHANGES[number >> BITS[length]];

  if (length < SHORTEST || length >= BITS.length || !change) {
    throw damaged();
  }

  words ??= loadWords();

  const [before, kind, after] = change;
  const start = STARTS[length] + (number & ((1 << BITS[length]) - 1)) * length;
  const word = words.slice(start, start + length);
  const fromStart = kind > CAPITALS && kind <= CAPITALS + OMITTED ? kind - CAPITALS : 0;
  const fromEnd = kind > CAPITALS + OMITTED ? kind - CAPITALS - OMITTED : 0;

  if (kind === FIRST_CAPITAL) {
    capitalize(word, 0);
  } else if (kind === CAPITALS) {
    for (let at = 0; at < length;) {
      at += capitalize(word, at);
    }
  }

  return Uint8Array.of(
    ...bytesOf(before),
    ...word.subarray(fromStart, Math.max(length - fromEnd, 0)),
    ...bytesOf(after),
  );
}

const bytesOf = (text: string): number[] => Array.from(text, char => char.charCodeAt(0));

/** Change a letter in UTF-8 as if it had capitals. Gives how many bytes it has. */
function capitalize(word: Uint8Array, at: number): number {
  const byte = word[at];

  if (byte < 0xc0) {
    // "a" to "z"
    word[at] ^= byte >= 0x61 && byte <= 0x7a ? 0x20 : 0;

    return 1;
  }

  if (byte < 0xe0) {
    // Bytes behind the end stay away
    word[at + 1] ^= 0x20;

    return 2;
  }

  word[at + 2] ^= 5;

  return 3;
}
