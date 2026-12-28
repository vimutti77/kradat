/**
 * The CMaps for Chinese, Japanese and Korean that PDF files refer to by name
 * (ISO 32000-1, 9.7.5.2).
 *
 * Adobe's tables for them take megabytes. But their codes are characters in well known
 * encodings, which every JavaScript runtime can decode. What is missing without the tables
 * are the numbers of the glyphs, and only the widths need those: all glyphs are as wide as
 * high, except for Latin letters, whose numbers are simple.
 */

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

  return code => {
    try {
      return decoder.decode(code);
    } catch {
      return undefined;
    }
  };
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
