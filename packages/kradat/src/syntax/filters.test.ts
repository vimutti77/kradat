import { describe, expect, it } from "bun:test";

import { ascii } from "./bytes";
import { decodeStream, filtersOf } from "./filters";
import { deflate } from "./flate";
import { type DictEntries, PdfDict, PdfName, PdfRef, PdfStream } from "./values";

const name = (text: string): PdfName => PdfName.of(text);
const hex = (text: string): Uint8Array =>
  Uint8Array.from(text.match(/[0-9a-f]{2}/gi) ?? [], pair => parseInt(pair, 16));

const decode = (data: Uint8Array | string, entries: DictEntries, limit?: number): Uint8Array =>
  decodeStream(new PdfStream(new PdfDict(entries), typeof data === "string" ? ascii(data) : data), {
    maxSize: limit,
  }).data;

const asText = (bytes: Uint8Array): string => String.fromCharCode(...bytes);

describe("filters", () => {
  it("leave data alone if there are none", () => {
    expect(asText(decode("abc", {}))).toBe("abc");
  });

  it("are undone in their order", () => {
    const flate = deflate(ascii("Hello"));
    const encoded = [...flate].map(byte => byte.toString(16).padStart(2, "0")).join("");

    expect(
      asText(decode(`${encoded}>`, { Filter: [name("ASCIIHexDecode"), name("FlateDecode")] })),
    ).toBe("Hello");
  });

  it("can be references, or have short names", () => {
    const target = { get: (num: number) => (num === 1 ? name("AHx") : null) };

    expect(asText(decode("4869>", { Filter: PdfRef.to(target, 1) }))).toBe("Hi");
    expect(asText(decode("4869>", { Filter: [PdfRef.to(target, 1)] }))).toBe("Hi");
  });

  it("find their parameters as a dictionary, in an array, or missing", () => {
    const params = new PdfDict({ Columns: 5 });

    expect(filtersOf(new PdfDict({ Filter: name("Fl"), DecodeParms: params }))).toEqual([
      { name: "FlateDecode", params },
    ]);
    expect(
      filtersOf(
        new PdfDict({ Filter: [name("A85"), name("LZWDecode")], DecodeParms: [null, params] }),
      ).map(filter => filter.params),
    ).toEqual([undefined, params]);
  });

  it("stop at one of an image format", () => {
    const stream = new PdfStream(
      new PdfDict({ Filter: [name("ASCIIHexDecode"), name("DCTDecode")] }),
      ascii("FFD8>"),
    );

    expect(decodeStream(stream)).toEqual({
      data: Uint8Array.of(0xff, 0xd8),
      imageFilter: { name: "DCTDecode", params: undefined },
    });
  });

  it("obey a limit", () => {
    const zeros = deflate(new Uint8Array(100_000));

    expect(() => decode(zeros, { Filter: name("FlateDecode") }, 50_000)).toThrow("50000");
    expect(() => decode(Uint8Array.of(129, 0, 129, 0), { Filter: name("RL") }, 200)).toThrow("200");
  });
});

describe("ASCIIHexDecode", () => {
  const decodeHex = (data: string): Uint8Array => decode(data, { Filter: name("ASCIIHexDecode") });

  it("ignores white space, and fills up the last digit", () => {
    expect(asText(decodeHex("48 65\n6C6c 6F7>ignored"))).toBe("Hellop");
    expect(asText(decodeHex("4869"))).toBe("Hi");
  });
});

describe("ASCII85Decode", () => {
  const decode85 = (data: string): string =>
    asText(decode(data, { Filter: name("ASCII85Decode") }));

  it("decodes groups, zeros and an incomplete last group", () => {
    expect(decode85('87cURD]i,"Ebo80~>')).toBe("Hello World!");
    expect(decode85('87cURD]i,"Ebo7~>')).toBe("Hello World");
    expect(decode85("z87cUR~>")).toBe("\0\0\0\0Hell");
    expect(decode85("<~87c\nUR~>")).toBe("Hell");
    expect(decode85("87cUR")).toBe("Hell");
    expect(decode85("87cUR8~>")).toBe("Hell");
    expect(decode85("")).toBe("");
  });
});

describe("RunLengthDecode", () => {
  it("copies and repeats", () => {
    const data = Uint8Array.of(2, 0x61, 0x62, 0x63, 254, 0x78, 128, 0x79);

    expect(asText(decode(data, { Filter: name("RunLengthDecode") }))).toBe("abcxxx");
  });

  it("keeps what is there of truncated data", () => {
    expect(asText(decode(Uint8Array.of(5, 0x61), { Filter: name("RL") }))).toBe("a");
  });
});

/** Compress in the simplest way: codes for the bytes only, but the table grows all the same */
function lzw(data: Uint8Array, earlyChange: number): Uint8Array {
  const out: number[] = [];
  let bits = 0;
  let count = 0;
  let next = 258;
  let width = 9;

  const put = (code: number): void => {
    for (let i = width - 1; i >= 0; i--) {
      bits = (bits << 1) | ((code >> i) & 1);

      if (++count === 8) {
        out.push(bits);
        bits = 0;
        count = 0;
      }
    }
  };

  put(256);

  for (let i = 0; i < data.length; i++) {
    put(data[i]);

    // The decoder adds an entry with every code but the first
    if (i > 0) {
      next++;
    }

    if (next + earlyChange >= 1 << width) {
      if (width === 12) {
        put(256);
        next = 257;
        width = 9;
        i++;

        if (i < data.length) {
          put(data[i]);
          next++;
        }
      } else {
        width++;
      }
    }
  }

  put(257);
  out.push((bits << (8 - count)) & 0xff);

  return Uint8Array.from(out);
}

describe("LZWDecode", () => {
  it("decodes the example of the specification", () => {
    // ISO 32000-1, 7.4.4.2
    const data = Uint8Array.of(0x80, 0x0b, 0x60, 0x50, 0x22, 0x0c, 0x0c, 0x85, 0x01);

    expect([...decode(data, { Filter: name("LZWDecode") })]).toEqual([
      45, 45, 45, 45, 45, 65, 45, 45, 45, 66,
    ]);
  });

  it("changes the length of codes early or not", () => {
    const data = Uint8Array.from({ length: 3000 }, (_, i) => (i * 7) & 0xff);

    expect(decode(lzw(data, 1), { Filter: name("LZWDecode") })).toEqual(data);
    expect(
      decode(lzw(data, 0), {
        Filter: name("LZWDecode"),
        DecodeParms: new PdfDict({ EarlyChange: 0 }),
      }),
    ).toEqual(data);
  });
});

describe("predictors", () => {
  const png = (data: string, params: DictEntries): Uint8Array =>
    decode(deflate(hex(data)), {
      Filter: name("FlateDecode"),
      DecodeParms: new PdfDict({ Predictor: 15, ...params }),
    });

  it("of PNG", () => {
    const rows = "00 010203 01 010101 02 010101 03 040404 04 010101";

    // None, Sub, Up, Average, Paeth
    expect(png(rows, { Columns: 3 })).toEqual(
      hex("010203 010203 020304 05080a 06090b".replaceAll(" ", "")),
    );
  });

  it("of PNG, with pixels of more than one byte", () => {
    expect(png("01 010203 010101 02 010101 010101", { Columns: 2, Colors: 3 })).toEqual(
      hex("010203020304020304030405"),
    );
  });

  it("of PNG, with pixels that end in the middle of a byte", () => {
    // The pixel to the left is as many bytes away as it needs, and that was one less
    const params = { Columns: 2, Colors: 3, BitsPerComponent: 4 };

    expect(png("01 010203", params)).toEqual(hex("010204"));
    expect(png("01 0102030405", { ...params, Columns: 2, Colors: 5 })).toEqual(hex("0102030507"));
  });

  it("of PNG and TIFF, with rows that are longer than the memory", () => {
    const params = { Columns: 1 << 26, Colors: 256, BitsPerComponent: 16 };

    // It was a RangeError, also in production
    expect(png("00 0102", params)).toEqual(hex("0102"));
    expect(png("00 0102", { ...params, Predictor: 2 })).toEqual(hex("000102"));
  });

  it("of PNG, with a last row that is too short", () => {
    expect(png("00 010203 02 01", { Columns: 3 })).toEqual(hex("01020302"));
  });

  it("of TIFF", () => {
    const tiff = (data: string, params: DictEntries): Uint8Array =>
      decode(deflate(hex(data)), {
        Filter: name("FlateDecode"),
        DecodeParms: new PdfDict({ Predictor: 2, ...params }),
      });

    expect(tiff("010101 010101", { Columns: 3 })).toEqual(hex("010203010203"));
    expect(tiff("0102 0101", { Columns: 2, Colors: 2 })).toEqual(hex("01020203"));
    expect(tiff("00ff 0001", { Columns: 2, BitsPerComponent: 16 })).toEqual(hex("00ff0100"));
    expect(tiff("11 11", { Columns: 4, BitsPerComponent: 4 })).toEqual(hex("1234"));
    expect(tiff("ff", { Columns: 8, BitsPerComponent: 1 })).toEqual(hex("aa"));
  });

  it("are ignored if their parameters make no sense", () => {
    expect(png("00 01", { Columns: -4 })).toEqual(hex("01"));
  });
});
