import { describe, expect, it } from "bun:test";
import { brotliCompressSync, constants, crc32 } from "node:zlib";

import { PdfError } from "../../syntax/errors";
import { CONTEXTS, unpackBrotli } from "./brotli";
import { wordOf } from "./words";
import { CHANGES } from "./words.generated";

const {
  BROTLI_PARAM_LGWIN: WINDOW,
  BROTLI_PARAM_MODE: MODE,
  BROTLI_PARAM_NDIRECT: DIRECT,
  BROTLI_PARAM_NPOSTFIX: POSTFIX,
  BROTLI_PARAM_QUALITY: QUALITY,
} = constants;

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Numbers that look like any, but are the same each time */
function randomBytes(count: number, range: number, seed = 1): Uint8Array {
  return Uint8Array.from({ length: count }, () => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;

    return (seed >>> 16) % range;
  });
}

/** Rows that are the same, but for the first bytes */
function rows(count: number, length: number, changed: number): Uint8Array {
  const random = randomBytes(count * length, 256, length);

  return random.map((byte, i) => (i % length < changed ? byte : (i % length) * 7));
}

const TEXTS = [
  "The first information about the development of the International University, and more. ",
  "Все права защищены. Информация для пользователей ",
  "ข้อมูลของประเทศไทย ",
  "简体中文 信息 服务 ",
];

const SAMPLES: Record<string, Uint8Array> = {
  nothing: new Uint8Array(0),
  "one byte": Uint8Array.of(7),
  "one byte many times": new Uint8Array(100_000).fill(7),
  text: encode(TEXTS.join("").repeat(40)),
  "a short text": encode(TEXTS[0]),
  "bytes without any order": randomBytes(70_000, 256),
  "some values more often": randomBytes(70_000, 256).map((byte, i) => byte % ((i % 200) + 1)),
  // Several kinds of data have codes of their own
  "one after another": Uint8Array.from([
    ...encode(TEXTS.join("").repeat(30)),
    ...randomBytes(20_000, 20),
    ...Array.from({ length: 20_000 }, (_, i) => (i >> 3) & 0xff),
    ...encode(TEXTS[0].toUpperCase().repeat(30)),
  ]),
  // The same for how much is copied, and from where
  "rows of several lengths": Uint8Array.from([
    ...[...rows(1500, 12, 3), ...randomBytes(3000, 250), ...rows(900, 40, 2)],
    ...[...encode(TEXTS[0].repeat(50)), ...rows(300, 200, 9), ...rows(4000, 6, 1)],
  ]),
};

/** Numbers with how many bits they take: "3/16" is a 3 in 16 bits */
function bytesOf(...numbers: string[]): Uint8Array {
  const bits = numbers
    .join(" ")
    .split(" ")
    .flatMap(number => {
      const [value, count] = number.split("/").map(Number);

      return Array.from({ length: count }, (_, i) => (value >> i) & 1);
    });
  const bytes = new Uint8Array(Math.ceil(bits.length / 8));

  bits.forEach((bit, i) => (bytes[i >> 3] |= bit << (i & 7)));

  return bytes;
}

const bytesAsTheyAre = (text: string): string =>
  Array.from(encode(text), byte => `${byte}/8`).join(" ");

/** A code for up to four symbols that take this many bits */
const codeFor = (bits: number, ...symbols: number[]): string =>
  ["1/2", `${symbols.length - 1}/2`, ...symbols.map(symbol => `${symbol}/${bits}`)].join(" ");

/** Data with a single block, one code for each kind of data, and what comes after them */
const blockOf = (size: number, ...codes: string[]): Uint8Array =>
  bytesOf("0/1 1/1 0/1 0/2", `${size - 1}/16`, "0/3 0/6 0/2 0/1 0/1", ...codes);

const problem = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    return error instanceof PdfError ? error.code : String(error);
  }

  return "";
};

describe("unpackBrotli", () => {
  for (const [name, data] of Object.entries(SAMPLES)) {
    it(`unpacks ${name}`, () => {
      for (const quality of [0, 2, 5, 9, 11]) {
        for (const window of [10, 17, 22]) {
          for (const mode of quality < 9 ? [0] : [0, 1, 2]) {
            const params = {
              ...{ [QUALITY]: quality, [WINDOW]: window, [MODE]: mode },
              ...(window === 17 ? { [POSTFIX]: 2, [DIRECT]: 12 } : {}),
            };
            const packed = brotliCompressSync(data, { params });

            expect(crc32(unpackBrotli(packed, data.length))).toBe(crc32(data));
          }
        }
      }
    });
  }

  it("knows what the bytes before one mean", () => {
    const sums = [1024, 1280, 1536 + 256].map(at => crc32(CONTEXTS.subarray(at, at + 256)));

    // Those that the standard has for its tables (RFC 7932, 7.1)
    expect(sums).toEqual([0x8e91efb7, 0xd01a32f4, 0x0dd7a0d6]);
    expect([...CONTEXTS.subarray(0x41, 0x43)]).toEqual([1, 2]);
    expect([...CONTEXTS.subarray(512 + 0x43, 512 + 0x45)]).toEqual([16, 17]);
    expect([...CONTEXTS.subarray(1536 + 14, 1536 + 17)]).toEqual([8, 8, 16]);
  });

  it("skips what is not data, and copies what is not packed", () => {
    const packed = bytesOf(
      // 16 bits for the window, and nothing to skip, up to the next whole byte
      "0/1 0/1 3/2 0/1 0/2 0/1",
      // 3 bytes to skip
      "0/1 3/2 0/1 1/2 2/8 0/2 9/8 9/8 9/8",
      // 4 bytes as they are, and the end
      ...["0/1 0/2 3/16 1/1 0/4", bytesAsTheyAre("Font"), "3/2"],
    );

    expect([...unpackBrotli(packed, 4)]).toEqual([...encode("Font")]);
  });

  // Google's program always has a sign for many zeros in the list of codes
  it("reads which codes are for what, one by one", () => {
    const packed = bytesOf(
      // 16 bits for the window, and 2 bytes as they are
      ...["0/1 0/1 0/2 1/16 1/1 0/3", bytesAsTheyAre("A\0")],
      // The last block with 4 bytes, one type each, distances, and a mode that looks at two bytes
      "1/1 0/1 0/2 3/16 0/3 0/6 3/2",
      // Two codes, where the second one is only for what is after a letter and a zero
      ...["1/1 0/3 0/1", codeFor(1, 0, 1)],
      ...Array.from({ length: 64 }, (_, i) => (i === 3 ? "1/1" : "0/1")),
      ...["0/1 0/1", codeFor(8, 0x41), codeFor(8, 0x42)],
      // 4 bytes that are not a copy, and a distance
      ...[codeFor(10, 128 + 4 * 8), codeFor(6, 0)],
    );

    expect(new TextDecoder().decode(unpackBrotli(packed, 6))).toBe("A\0BAAA");
  });

  it("copies only what is there", () => {
    const read = (size: number, ...codes: string[]) => unpackBrotli(blockOf(size, ...codes), size);
    /** "A", then one byte and two that are copied, from the last distance less 1 or 3 */
    const [letter, command, distances] = [codeFor(8, 0x41), codeFor(10, 136), codeFor(6, 4, 8)];

    expect([...read(3, letter, command, distances, "1/1")]).toEqual([0x41, 0x41, 0x41]);
    // More than there should be, and from a distance of 0
    expect(problem(() => read(2, letter, command, distances, "1/1"))).toBe("invalid-file");
    expect(problem(() => read(6, letter, command, distances, "1/1 0/1"))).toBe("invalid-file");

    // The first word with 4 letters, up to the end and beyond it
    const word = [letter, codeFor(10, 130), codeFor(6, 8)];

    expect(new TextDecoder().decode(read(4, ...word))).toBe("time");
    expect(problem(() => read(3, ...word))).toBe("invalid-file");
  });

  it("needs codes that make sense", () => {
    const read = (command: string) => () =>
      unpackBrotli(blockOf(4, codeFor(8, 0x41), command, codeFor(6, 0), "0/1"), 4);

    expect(problem(read(codeFor(10, 160)))).toBe("");
    // One that there is not, and the same twice
    expect(problem(read(codeFor(10, 704)))).toBe("invalid-file");
    expect(problem(read(codeFor(10, 160, 160)))).toBe("invalid-file");
  });

  it("needs the right size", () => {
    const packed = brotliCompressSync(SAMPLES.text);
    const { length } = SAMPLES.text;

    expect(problem(() => unpackBrotli(packed, length))).toBe("");
    expect(problem(() => unpackBrotli(packed, length + 1))).toBe("invalid-file");
    expect(problem(() => unpackBrotli(packed, length - 1))).toBe("invalid-file");
  });

  it("does not go on for ever with damaged data", () => {
    const { length } = SAMPLES.text;
    const packed = new Uint8Array(brotliCompressSync(SAMPLES.text));
    const all = Array.from({ length: packed.length }, (_, i) => [
      problem(() => unpackBrotli(packed.subarray(0, i), length)),
      problem(() => unpackBrotli(packed.with(i, packed[i] ^ 0x55), length)),
    ]);

    // Some damage only changes the text
    expect([...new Set(all.map(([short]) => short))]).toEqual(["invalid-file"]);
    expect(all.every(([, changed]) => ["", "invalid-file"].includes(changed))).toBe(true);
  });
});

describe("wordOf", () => {
  const text = (length: number, number: number, change = 0): string =>
    new TextDecoder().decode(wordOf(length, number + (change << 10)));
  const changeWith = (...wanted: [string, number, string]): number =>
    CHANGES.findIndex(change => change.join("|") === wanted.join("|"));

  it("changes words", () => {
    expect(text(4, 0)).toBe("time");
    expect(text(4, 1)).toBe("down");
    expect(text(4, 0, changeWith("", 1, ""))).toBe("Time");
    expect(text(4, 0, changeWith("", 2, ""))).toBe("TIME");
    expect(text(4, 64, changeWith("", 2, ""))).toBe("SIZE");
    expect(text(4, 0, changeWith(" the ", 0, " of the "))).toBe(" the time of the ");
    // Without the first and the last ones, also if there are not as many
    expect(text(4, 0, changeWith("", 3, ""))).toBe("ime");
    expect(text(4, 0, changeWith("", 12, ""))).toBe("tim");
    expect(text(4, 0, changeWith("", 12, "ing "))).toBe("timing ");
    expect(text(4, 0, changeWith("", 11, ""))).toBe("");
    expect(text(4, 0, changeWith("", 20, ""))).toBe("");
  });

  it("changes letters of other languages", () => {
    const first = (length: number, isWanted: (word: Uint8Array) => boolean): number =>
      Array.from({ length: 1024 }, (_, i) => i).find(i => isWanted(wordOf(length, i))) ?? -1;
    // Russian from "а" to "п", and any letter that takes three bytes
    const russian = first(10, word => word.every((byte, i) => i % 2 || byte === 0xd0));
    const other = first(9, word => word[0] >= 0xe0 && word[3] >= 0xe0 && word[6] >= 0xe0);
    const [word, capital, capitals] = [0, 1, 2].map(kind =>
      wordOf(10, russian + (changeWith("", kind, "") << 10)),
    );

    expect([...capital]).toEqual([...word].map((byte, i) => (i === 1 ? byte ^ 0x20 : byte)));
    expect([...capitals]).toEqual([...word].map((byte, i) => (i % 2 ? byte ^ 0x20 : byte)));
    // It makes no sense there, but that is how it is
    expect([...wordOf(9, other + (changeWith("", 2, "") << 10))]).toEqual(
      [...wordOf(9, other)].map((byte, i) => (i % 3 === 2 ? byte ^ 5 : byte)),
    );
  });

  it("knows no others", () => {
    expect(problem(() => wordOf(3, 0))).toBe("invalid-file");
    expect(problem(() => wordOf(25, 0))).toBe("invalid-file");
    expect(problem(() => wordOf(4, 121 << 10))).toBe("invalid-file");
  });
});
