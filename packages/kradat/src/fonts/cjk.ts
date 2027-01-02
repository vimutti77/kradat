/**
 * The CMaps for Chinese, Japanese and Korean that PDF files refer to by name
 * (ISO 32000-1, 9.7.5.2).
 *
 * Adobe's tables for them take megabytes. But their codes are characters in well known
 * encodings, which every JavaScript runtime can decode, except for what came later
 * to two of them, see `laterBig5()` and `laterKorean()`. What is missing without the tables
 * are the numbers of the glyphs, and only the widths need those: all glyphs are as wide as
 * high, except for Latin letters, whose numbers are simple.
 */

// With its extension, because it stays a file of its own in the published package, which bundlers for browsers replace
import { BIG5_LATER } from "./big5.generated.js";
import { CMap, type CodeSpace } from "./cmap";

/** Codes of one byte with the number of the glyph for the first of them */
type Narrow = [first: number, last: number, cid: number];

/** Latin letters that take as much space as they need, or half of the height */
const latin = (cid: number): Narrow[] => [[0x20, 0x7e, cid]];

const JAPANESE = latin(231);
const TRADITIONAL = latin(13648);
const KOREAN = latin(8094);
/** Only here the space is apart from the others */
const SIMPLIFIED: Narrow[] = [
  [0x20, 0x20, 7716],
  [0x21, 0x7e, 814],
];
const KATAKANA: Narrow = [0xa0, 0xdf, 326];

const UTF16 = "0000-d7ff d800dc00-dbffdfff e000-ffff";
const UTF8 = "00-7f c080-dfbf e08080-efbfbf f0808080-f7bfbfbf";
const SHIFT_JIS = "00-80 8140-9ffc a0-df e040-fcfc";
const EUC_JP = "00-80 8ea0-8edf a1a1-fefe";
const GBK = "00-80 8140-fefe";
const GB18030 = "00-7f 8140-fefe 81308130-fe39fe39";
const BIG5 = "00-80 8740-fefe";
const EUC_KR = "00-80 8141-fefe";

const FAMILIES: Array<[pattern: RegExp, encoding: string, spaces: string, narrow: Narrow[]]> = [
  [/^UniJIS.*-UCS2-HW-/, "utf-16be", "0000-ffff", JAPANESE],
  [/^Uni.*-UCS2-/, "utf-16be", "0000-ffff", latin(1)],
  [/^Uni.*-UTF16-/, "utf-16be", UTF16, latin(1)],
  [/^Uni.*-UTF8-/, "utf-8", UTF8, latin(1)],
  [/^(?:90msp|90pv|83pv)-RKSJ-/, "shift_jis", SHIFT_JIS, [...latin(1), KATAKANA]],
  [/-RKSJ-/, "shift_jis", SHIFT_JIS, [...JAPANESE, KATAKANA]],
  [/^EUC-/, "euc-jp", EUC_JP, JAPANESE],
  [/^GBK2K-/, "gb18030", GB18030, latin(1)],
  [/^GBK?-EUC-/, "gbk", GBK, SIMPLIFIED],
  [/^GB(?:Kp|pc)-EUC-/, "gbk", GBK, latin(1)],
  [/^ETen-B5-/, "big5", BIG5, TRADITIONAL],
  [/^(?:ETenms-B5|HKscs-B5|B5pc)-/, "big5", BIG5, latin(1)],
  [/^(?:KSC-EUC|KSCms-UHC-HW)-/, "euc-kr", EUC_KR, KOREAN],
  [/^(?:KSCms-UHC|KSCpc-EUC)-/, "euc-kr", EUC_KR, latin(1)],
];

/** A CMap that finds texts by decoding the codes */
class EncodingCMap extends CMap {
  constructor(private readonly decode: (code: Uint8Array) => string | undefined) {
    super();
  }

  override textOf(code: number, size = 2): string | undefined {
    const bytes = new Uint8Array(size);

    for (let i = size - 1, rest = code; i >= 0; i--) {
      bytes[i] = rest % 256;
      rest = Math.floor(rest / 256);
    }

    return this.decode(bytes);
  }
}

const readSpaces = (spaces: string): CodeSpace[] =>
  spaces.split(" ").map(space => {
    const [low, high] = space
      .split("-")
      .map(limit => Uint8Array.from(limit.match(/../g)!, digits => Number.parseInt(digits, 16)));

    return { low, high };
  });

function decoderFor(encoding: string): (code: Uint8Array) => string | undefined {
  let decoder: TextDecoder;

  try {
    decoder = new TextDecoder(encoding, { fatal: true, ignoreBOM: true });
  } catch {
    // Runtimes without the tables of all languages: reading goes on without the text
    return () => undefined;
  }

  const decode = (code: Uint8Array): string | undefined => {
    try {
      return decoder.decode(code);
    } catch {
      return undefined;
    }
  };
  let missing: ReadonlyMap<number, string> | undefined;

  return code => {
    if (code.length === 1 || !(encoding === "big5" || encoding === "euc-kr")) {
      return decode(code);
    }

    missing ??= encoding === "big5" ? laterBig5() : laterKorean(decode);

    const text = missing.get((code[0] << 8) | code[1]) ?? decode(code);

    // One character of two bytes. Node.js has private use for what is no character, or an error and a Latin letter
    return text !== undefined && /^(?:[\ue000-\uf8ff]|[\0-\x9f].)/s.test(text) ? undefined : text;
  };
}

/**
 * What Node.js does not know of Big5, by the code. For all others, there is nothing here, because they have what the
 * Encoding Standard asks for.
 */
function laterBig5(): ReadonlyMap<number, string> {
  const texts = new Map<number, string>();

  for (const [, start, characters] of BIG5_LATER.matchAll(/([0-9a-f]{4})([^ ]+)/g)) {
    let code = Number.parseInt(start, 16);

    // A few letters have a mark that is a character of its own
    for (const [text] of characters.matchAll(/.[\u0300-\u036f]?/gsu)) {
      texts.set(code, text);
      code += (code & 0xff) === 0x7e ? 0xa1 - 0x7e : (code & 0xff) === 0xfe ? 0x42 : 1;
    }
  }

  return texts;
}

/** The syllables of Korean in Unicode, which has all that there can be */
const SYLLABLES = { first: 0xac00, last: 0xd7a3 };

/**
 * What came to the encoding for Korean later, by the code. Node.js does not know it. Windows put all syllables that were
 * not there into the codes that were free, in the order of Unicode.
 */
function laterKorean(
  decode: (code: Uint8Array) => string | undefined,
): ReadonlyMap<number, string> {
  const texts = new Map([
    [0xa2e6, "€"],
    [0xa2e7, "®"],
  ]);
  const older = new Set<string | undefined>();

  for (let row = 0xb0; row <= 0xc8; row++) {
    for (let column = 0xa1; column <= 0xfe; column++) {
      older.add(decode(Uint8Array.of(row, column)));
    }
  }

  let [row, column] = [0x81, 0x41];

  for (let syllable = SYLLABLES.first; syllable <= SYLLABLES.last; syllable++) {
    const text = String.fromCharCode(syllable);

    if (older.has(text)) {
      continue;
    }

    texts.set((row << 8) | column, text);
    column = column === 0x5a ? 0x61 : column === 0x7a ? 0x81 : column + 1;

    // From here on, the older ones have the rest of each row
    if (column > (row <= 0xa0 ? 0xfe : 0xa0)) {
      row++;
      column = 0x41;
    }
  }

  return texts;
}

/**
 * The glyphs of Adobe's collections, which fonts can use without saying what they mean. They
 * are in the order of an old encoding, with gaps: the place there, the number of the glyph,
 * and how many follow like that. Rare ones that are on their own are left out.
 */
interface Collection {
  encoding: string;
  /** How many characters a row of the encoding has */
  row: number;
  narrow: Narrow[];
  runs: string;
}

const COLLECTIONS: Record<string, Collection> = {
  // Adobe Technical Note 5078
  Japan1: {
    encoding: "euc-jp",
    row: 94,
    narrow: [...latin(1), ...JAPANESE],
    runs:
      "0 633 108, 119 741 8, 135 749 7, 153 756 15, 175 771 8, 203 780 10, 220 790 26, 252 816 26, " +
      "282 842 83, 376 925 86, 470 1011 24, 502 1035 24, 564 1059 33, 612 1092 33, 1410 1125 2965, " +
      "4418 4090 3388",
  },
  // 5079
  GB1: {
    encoding: "gbk",
    row: 94,
    narrow: [...latin(1), ...SIMPLIFIED],
    runs:
      "0 96 94, 110 190 50, 162 240 10, 174 250 12, 188 262 177, 376 439 86, 470 525 24, 502 549 53, " +
      "564 602 33, 612 635 33, 658 668 32, 694 700 38, 755 738 76, 846 814 126, 1410 940 3755, " +
      "5170 4695 3008",
  },
  // 5080
  CNS1: {
    encoding: "big5",
    row: 157,
    narrow: [...latin(1), ...TRADITIONAL],
    runs:
      "0 99 25, 29 128 119, 150 249 254, 405 503 3, 471 595 1412, 1884 2007 424, 2308 2432 1876, " +
      "4184 4309 387, 4572 4696 525, 5097 5222 189, 5287 5411 84, 5371 5496 54, 5427 5552 90, " +
      "5518 5642 354, 6280 5996 10, 6291 6006 33, 6324 6040 48, 6373 6088 46, 6419 6135 167, " +
      "6587 6302 1840, 8428 8143 108, 8537 8251 537, 9075 8789 100, 9175 8890 399, 9575 9289 1637, " +
      "11212 10927 146, 11358 11074 287, 11645 11362 116, 11762 11478 137, 11900 11615 104, " +
      "12004 11720 222, 12227 11942 198, 12426 12140 82, 12509 12222 86, 12595 12309 8, " +
      "12604 12317 153, 12758 12470 56, 12814 12527 113, 12927 12641 142, 13069 12784 45, " +
      "13115 12829 71, 13186 12901 194, 13381 13095 490, 13871 13586 43, 13917 13630 11",
  },
  // 5093
  Korea1: {
    encoding: "euc-kr",
    row: 94,
    narrow: [...latin(1), ...KOREAN],
    runs:
      "0 101 163, 188 264 145, 334 409 52, 470 519 68, 564 587 79, 674 679 255, 940 934 86, " +
      "1410 1086 2350, 3854 3436 141, 4019 3598 163, 4243 3819 171, 4479 4050 84, 4694 4186 169, " +
      "4902 4389 103, 5027 4512 91, 5144 4627 344, 5551 5031 93, 5645 5124 47, 5724 5201 101, " +
      "5847 5321 45, 5900 5372 102, 6029 5499 63, 6093 5562 195, 6307 5773 98, 6667 6063 77, " +
      "6812 6197 42, 7012 6373 43, 7147 6479 74, 7222 6553 74, 7297 6627 345, 7643 6972 60, " +
      "7725 7052 83, 7809 7135 70, 7880 7205 193, 8135 7455 101, 8258 7576 108, 8368 7684 67, " +
      "8436 7751 126, 8563 7877 179",
  },
};

const collections = new Map<string, (cid: number) => string | undefined>();

/** The text for the glyphs of a collection, by the name that `/Ordering` gives it. */
export function textsOfCollection(
  ordering: string,
): ((cid: number) => string | undefined) | undefined {
  const collection = Object.hasOwn(COLLECTIONS, ordering) ? COLLECTIONS[ordering] : undefined;

  if (collection && !collections.has(ordering)) {
    const { encoding, row, narrow } = collection;
    const decode = decoderFor(encoding);
    const runs = collection.runs.split(", ").map(run => run.split(" ").map(Number));

    collections.set(ordering, cid => {
      const letters = narrow.find(
        ([first, last, start]) => cid - start >= 0 && cid - start <= last - first,
      );

      if (letters) {
        return String.fromCharCode(letters[0] + cid - letters[2]);
      }

      const run = runs.find(([, first, count]) => cid >= first && cid < first + count);

      if (!run) {
        return undefined;
      }

      const place = run[0] + cid - run[1];
      const column = place % row;

      return decode(
        Uint8Array.of(
          0xa1 + Math.floor(place / row),
          // The rows of Big5 have a part below and one above
          row === 157 && column < 63 ? 0x40 + column : 0xa1 + column - (row === 157 ? 63 : 0),
        ),
      );
    });
  }

  return collections.get(ordering);
}

const known = new Map<string, CMap | undefined>();

export function predefinedCMap(name: string): CMap | undefined {
  if (!known.has(name)) {
    known.set(name, makeCMap(name));
  }

  return known.get(name);
}

function makeCMap(name: string): CMap | undefined {
  const vertical = name === "V" || name.endsWith("-V");

  if (name === "Identity-H" || name === "Identity-V") {
    const cmap = new CMap();

    cmap.spaces.push(...readSpaces("0000-ffff"));
    cmap.cids.set(0, 0xffff, 0);
    cmap.vertical = vertical;

    return cmap;
  }

  // The oldest Japanese encoding: like EUC, without the high bits
  if (name === "H" || name === "V") {
    const decode = decoderFor("euc-jp");
    const cmap = new EncodingCMap(code => decode(code.map(byte => byte | 0x80)));

    cmap.spaces.push(...readSpaces("2121-7e7e"));
    cmap.vertical = vertical;

    return cmap;
  }

  const family = FAMILIES.find(([pattern]) => pattern.test(name));

  if (!family) {
    return undefined;
  }

  const [, encoding, spaces, narrow] = family;
  const cmap = new EncodingCMap(decoderFor(encoding));

  cmap.spaces.push(...readSpaces(spaces));
  cmap.vertical = vertical;

  for (const [first, last, cid] of narrow) {
    cmap.cids.set(first, last, cid);
  }

  return cmap;
}
