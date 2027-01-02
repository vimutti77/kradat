import { makeCff, makeTrueType, makeType1 } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { crc32 } from "node:zlib";

import { ascii } from "../syntax/bytes";
import { type DictEntries, PdfDict, PdfName, PdfStream, PdfString } from "../syntax/values";
import { predefinedCMap } from "./cjk";
import { parseCMap } from "./read-cmap";
import { readFont } from "./read-font";

const name = (text: string): PdfName => PdfName.of(text);
const stream = (data: Uint8Array | string, entries: DictEntries = {}): PdfStream =>
  new PdfStream(new PdfDict(entries), typeof data === "string" ? ascii(data) : data);
const dict = (entries: DictEntries): PdfDict => new PdfDict(entries);

const textOf = (entries: DictEntries, ...codes: number[]) =>
  readFont(dict(entries))
    .glyphs(Uint8Array.from(codes))
    .map(({ text }) => text);
const advances = (entries: DictEntries, ...codes: number[]) =>
  readFont(dict(entries))
    .glyphs(Uint8Array.from(codes))
    .map(({ advance }) => advance);

describe("CMaps", () => {
  it("divide strings into codes of different sizes", () => {
    const cmap = parseCMap(
      ascii("2 begincodespacerange <00> <80> <8140> <9ffc> endcodespacerange"),
    );
    const codes = cmap.codesOf(Uint8Array.of(0x41, 0x81, 0x41, 0x20, 0x81, 0x10, 0xff, 0x41));

    expect(codes).toEqual([
      { value: 0x41, size: 1 },
      { value: 0x8141, size: 2 },
      { value: 0x20, size: 1 },
      // The first byte fits only the codes of two bytes
      { value: 0x8110, size: 2 },
      { value: 0xff, size: 1 },
      { value: 0x41, size: 1 },
    ]);
  });

  it("go on after a dictionary that is not closed", () => {
    // All codes up to the next bracket got lost
    const cmap = parseCMap(
      ascii(`
        /CIDSystemInfo <</Registry (F1+0) /Ordering (F1) /Supplement 0
        /CMapName /F1+0 def
        1 begincodespacerange <0002> <3a2a> endcodespacerange
        1 beginbfchar <0002> <0041> endbfchar
      `),
    );

    expect(cmap.textOf(2)).toBe("A");
  });

  it("map ranges, single codes and lists", () => {
    const cmap = parseCMap(
      ascii(`
        2 begincidrange <0000> <00ff> 100 <0100> <0100> 7 endcidrange
        1 begincidchar <0005> 9 endcidchar
        3 beginbfrange <0001> <0003> <0041> <0010> <0011> [<00660069> /alpha]
        <0020> <0021> <D83DDE00> endbfrange
        1 beginbfchar <0002> <0E01> endbfchar
      `),
    );

    expect([0, 5, 6, 0x100, 0x101].map(code => cmap.cidOf(code))).toEqual([
      100,
      9,
      106,
      7,
      undefined,
    ]);
    expect([1, 2, 3, 0x10, 0x21, 4].map(code => cmap.textOf(code))).toEqual([
      "A",
      "ก",
      "C",
      "fi",
      "😁",
      undefined,
    ]);
  });

  it("need no white space around the codes", () => {
    const cmap = parseCMap(
      ascii("1 begincodespacerange<00><ff>endcodespacerange 1 beginbfchar<01><0041>endbfchar"),
    );

    expect(cmap.codesOf(Uint8Array.of(1, 2)).length).toBe(2);
    expect(cmap.textOf(1)).toBe("A");
  });

  it("add to another one", () => {
    const cmap = parseCMap(
      ascii("/90ms-RKSJ-H usecmap /WMode 1 def 1 begincidchar <41> 5 endcidchar"),
    );

    expect(cmap.vertical).toBe(true);
    expect(cmap.cidOf(0x41)).toBe(5);
    expect(cmap.cidOf(0x42)).toBe(265);
    expect(cmap.textOf(0x82a0, 2)).toBe("あ");
    expect(cmap.codesOf(Uint8Array.of(0x82, 0xa0, 0x41)).length).toBe(2);
  });

  it("are known by name for the languages of East Asia", () => {
    const read = (cmapName: string, ...bytes: number[]) => {
      const cmap = predefinedCMap(cmapName)!;

      return cmap
        .codesOf(Uint8Array.from(bytes))
        .map(({ value, size }) => cmap.textOf(value, size))
        .join("");
    };

    expect(read("UniJIS-UCS2-H", 0x65, 0xe5, 0, 0x41)).toBe("日A");
    expect(read("UniGB-UTF16-H", 0xd8, 0x40, 0xdc, 0x0b, 0, 0x41)).toBe("𠀋A");
    expect(read("90ms-RKSJ-H", 0x93, 0xfa, 0x41, 0xb1)).toBe("日Aｱ");
    expect(read("EUC-V", 0xc6, 0xfc, 0x8e, 0xb1)).toBe("日ｱ");
    expect(read("H", 0x46, 0x7c)).toBe("日");
    expect(read("GBK-EUC-H", 0xc8, 0xd5, 0x41)).toBe("日A");
    expect(read("GBK2K-H", 0x81, 0x30, 0x81, 0x30, 0x41)).toBe("\u0080A");
    expect(read("ETen-B5-H", 0xa4, 0xe9)).toBe("日");
    expect(read("KSCms-UHC-H", 0xc7, 0xd1)).toBe("한");
    // Node.js does not know these, and had other letters for them, which findText() did not find
    expect(read("KSCms-UHC-H", 0x81, 0x41, 0x8c, 0x63, 0xb9, 0xe6, 0xa0, 0xfe, 0xa1, 0x41)).toBe(
      "갂똠방좤좥",
    );
    expect(read("KSC-EUC-H", 0xc6, 0x52, 0xa2, 0xe6, 0x41)).toBe("힣€A");
    expect(read("HKscs-B5-H", 0x96, 0xf5, 0x9d, 0xf7, 0x87, 0x40, 0xfe, 0xfe)).toBe("埗咗䏰秔");
    expect(read("HKscs-B5-H", 0x88, 0x62, 0x88, 0x63, 0x88, 0x7e, 0x88, 0xa1)).toBe("Ê̄Ếǚǜ");
    expect(read("ETen-B5-H", 0xc6, 0xa1, 0xf9, 0xd6)).toBe("①碁");
    // Private use says nothing, and neither does half of a letter
    expect(read("ETen-B5-H", 0x87, 0x7f)).toBe("");
    expect(read("KSCms-UHC-H", 0xc9, 0x41)).toBe("");
    expect(predefinedCMap("EUC-V")?.vertical).toBe(true);
    expect(predefinedCMap("Nonsense-H")).toBeUndefined();
  });

  it("have the characters of the Encoding Standard on every platform", () => {
    const all = (cmapName: string) => {
      const cmap = predefinedCMap(cmapName)!;
      const codes = Array.from({ length: 0x7f00 }, (_, i) => 0x8100 + i);
      const texts = codes.map(code => cmap.textOf(code, 2) ?? "");

      return [texts.filter(Boolean).length, crc32(texts.join(" "))];
    };

    // The index of Big5 has 18590 of them, and the standard four more
    expect(all("HKscs-B5-H")).toEqual([18_594, 316_231_774]);
    expect(all("KSCms-UHC-H")).toEqual([17_048, 2_998_026_306]);
  });
});

describe("simple fonts", () => {
  it("have widths even if the file lost them together with the font", () => {
    // Letters without a width were all at the same place, and half of double ones got lost
    const entries = { Subtype: name("TrueType"), BaseFont: name("Lost") };

    expect(advances(entries, 65, 105)).toEqual([667, 222]);
    expect(
      advances({ ...entries, FontDescriptor: dict({ AvgWidth: 550, FontFile2: null }) }, 65, 105),
    ).toEqual([550, 550]);
  });

  it("know codes without a glyph from glyphs without a text", () => {
    const entries = {
      Subtype: name("Type1"),
      Encoding: dict({ Differences: [1, name(".notdef"), name("blob")] }),
    };

    expect(textOf(entries, 0, 1, 2)).toEqual(["", "", undefined]);
  });

  it("have only the glyphs they name in Type 3 fonts", () => {
    const entries = {
      Subtype: name("Type3"),
      Encoding: dict({ Differences: [97, name("a")] }),
    };

    expect(textOf(entries, 97, 98)).toEqual(["a", ""]);
  });

  it("of the standard 14 need nothing but a name", () => {
    const font = readFont(dict({ Subtype: name("Type1"), BaseFont: name("Helvetica") }));

    expect(font.name).toBe("Helvetica");
    expect(font.metrics.ascent).toBe(718);
    expect(font.glyphs(ascii("Ai'"))).toEqual([
      { code: 65, size: 1, advance: 667, text: "A" },
      { code: 105, size: 1, advance: 222, text: "i" },
      { code: 39, size: 1, advance: 222, text: "’" },
    ]);
    expect(textOf({ Subtype: name("Type1"), BaseFont: name("Symbol") }, 0x61)).toEqual(["α"]);
    expect(textOf({ Subtype: name("Type1"), BaseFont: name("ZapfDingbats") }, 0x34)).toEqual(["✔"]);
  });

  it("have the widths of the file, not of the standard font", () => {
    const entries = {
      Subtype: name("Type1"),
      BaseFont: name("Helvetica"),
      FirstChar: 65,
      Widths: [100, 200],
      FontDescriptor: dict({ MissingWidth: 55 }),
    };

    expect(advances(entries, 65, 66, 67)).toEqual([100, 200, 55]);
  });

  it("take the text from /ToUnicode first", () => {
    const entries = {
      Subtype: name("Type1"),
      BaseFont: name("Helvetica"),
      ToUnicode: stream("2 beginbfchar <41> <0E01> <42> <0000> endbfchar"),
    };

    // Text that is only U+0000 is no text
    expect(textOf(entries, 0x41, 0x42, 0x43)).toEqual(["ก", "B", "C"]);
  });

  it("use the encoding of an embedded font", () => {
    const type1 = makeType1([
      { name: ".notdef", width: 0 },
      { name: "eacute", width: 444 },
    ]);
    const entries = {
      Subtype: name("Type1"),
      BaseFont: name("ABCDEF+Test"),
      FontDescriptor: dict({ FontFile: stream(type1) }),
    };

    expect(textOf(entries, 65, 66)).toEqual(["é", ""]);
    expect(advances(entries, 65)).toEqual([444]);
    expect(readFont(dict(entries)).name).toBe("Test");
  });

  // It had the number 0, which stands for none, so nobody could write with it
  it("have the first glyph of a Type 1 font", () => {
    const type1 = makeType1([
      { name: "H", width: 722 },
      { name: ".notdef", width: 250 },
      { name: "e", width: 444 },
    ]);
    const font = readFont(
      dict({
        Subtype: name("Type1"),
        BaseFont: name("ABCDEF+Test"),
        Encoding: name("WinAnsiEncoding"),
        FontDescriptor: dict({ FontFile: stream(type1) }),
      }),
    );

    expect([...ascii("Hey")].map(code => font.shows(code, 1))).toEqual([true, true, false]);
    expect(font.glyphs(ascii("He")).map(({ advance }) => advance)).toEqual([722, 444]);
  });

  it("find the glyphs of symbol fonts by their codes", () => {
    const glyphs = [
      { name: ".notdef", width: 0 },
      { name: "alpha", width: 631 },
      { name: "beta", width: 549 },
    ];
    // Format 6: one range, from U+F061 on
    const symbols = [0, 6, 0, 0, 0, 0, 0xf0, 0x61, 0, 2, 0, 1, 0, 2];
    const entries = {
      Subtype: name("TrueType"),
      BaseFont: name("Test"),
      FontDescriptor: dict({
        Flags: 4,
        FontFile2: stream(makeTrueType(glyphs, [[3, 0, symbols]])),
      }),
    };

    expect(textOf(entries, 0x61, 0x62)).toEqual(["α", "β"]);
    expect(advances(entries, 0x61, 0x62)).toEqual([631, 549]);
  });

  it("have the encoding of Mac OS if the font file is made for it", () => {
    const macintosh = [0, 6, 0, 0, 0, 0, 0, 0x8a, 0, 1, 0, 1];
    const entries = {
      Subtype: name("TrueType"),
      BaseFont: name("Test"),
      FontDescriptor: dict({
        FontFile2: stream(makeTrueType([{ width: 0 }, { width: 500 }], [[1, 0, macintosh]])),
      }),
    };

    expect(textOf(entries, 0x8a)).toEqual(["ä"]);
    expect(advances(entries, 0x8a)).toEqual([500]);
  });

  it("find the glyphs of other TrueType fonts by their names", () => {
    const font = makeTrueType([
      { name: ".notdef", width: 0 },
      { name: "eacute", chars: "é", width: 556 },
    ]);
    const entries = {
      Subtype: name("TrueType"),
      BaseFont: name("Test"),
      Encoding: name("WinAnsiEncoding"),
      FontDescriptor: dict({ Flags: 32, FontFile2: stream(font) }),
    };

    expect(textOf(entries, 0xe9)).toEqual(["é"]);
    expect(advances(entries, 0xe9)).toEqual([556]);
  });

  it("draw the glyphs of Type 3 fonts in units of their own", () => {
    const entries = {
      Subtype: name("Type3"),
      FontMatrix: [0.01, 0, 0, 0.01, 0, 0],
      Encoding: dict({ Differences: [97, name("a"), name("square7up")] }),
      FirstChar: 97,
      Widths: [50, 60],
    };

    expect(advances(entries, 97, 98)).toEqual([500, 600]);
    expect(textOf(entries, 97, 98)).toEqual(["a", undefined]);
  });

  it("can have names with the number of the character, or just of the glyph", () => {
    const entries = (...names: string[]) => ({
      Subtype: name("Type1"),
      BaseFont: name("Test"),
      Encoding: dict({ Differences: [1, ...names.map(name)] }),
    });

    expect(textOf(entries("g65", "C0066"), 1, 2)).toEqual(["A", "B"]);
    expect(textOf(entries("G1", "G65"), 1, 2)).toEqual([undefined, undefined]);
  });

  // "C41" was a parenthesis, and "C4C" nothing
  it("can have names with hexadecimal numbers", () => {
    const entries = (first: number, ...names: string[]) => ({
      Subtype: name("Type3"),
      Encoding: dict({ Differences: [first, ...names.map(name)] }),
    });

    expect(textOf(entries(1, "C41", "C4C", "C20"), 1, 2, 3)).toEqual(["A", "L", " "]);
    // Without letters, the codes tell it
    expect(textOf(entries(0x41, "C41", "C42"), 0x41, 0x42)).toEqual(["A", "B"]);
    expect(textOf(entries(41, "C41", "C42"), 41, 42)).toEqual([")", "*"]);
  });

  // They were taken for dingbats, or for numbers of glyphs
  it("are fonts of TeX if the names have the codes in them", () => {
    const entries = (...codes: number[]) => ({
      Subtype: name("Type3"),
      Encoding: dict({ Differences: codes.flatMap(code => [code, name(`a${code}`)]) }),
    });
    const text = [44, 97, 98, 99];

    expect(textOf(entries(12, 92, 123, ...text), 12, 92, 123, 97)).toEqual(["fi", "“", "–", "a"]);
    // The encoding for Europe has the ligatures and quotes elsewhere
    expect(textOf(entries(16, 28, ...text), 16, 28, 97)).toEqual(["“", "fi", "a"]);
    expect(textOf(entries(28, 176, 233), 28, 176, 233)).toEqual(["fi", "ř", "é"]);
    // This can be a formula, where only the letters are sure
    expect(textOf(entries(12, 97, 98), 12, 97, 98)).toEqual([undefined, "a", "b"]);
  });

  it("know the names of TeX", () => {
    const names = [
      "circlecopyrt",
      "parenleftbigg",
      "summationdisplay",
      "unionsqtext",
      "epsilon1",
      "tildewide",
      "notsubseteql",
      "somethingbig",
    ];
    const entries = {
      Subtype: name("Type1"),
      BaseFont: name("Test"),
      Encoding: dict({ Differences: [0, ...names.map(name)] }),
    };

    expect(textOf(entries, ...names.keys())).toEqual([
      "©",
      "(",
      "∑",
      "⊔",
      "ϵ",
      "˜",
      "⊈",
      undefined,
    ]);
  });

  it("know the names of IBM", () => {
    const names = [
      "LA010000",
      "LA020000",
      "LE110000",
      "LO180000",
      "LS610000",
      "ND100000",
      "ND021000",
      "SP010000",
      "SP110000",
      "SC200000",
      "SP990000",
      "XX010000",
    ];
    const entries = {
      Subtype: name("Type3"),
      Encoding: dict({ Differences: [0, ...names.map(name)] }),
    };

    expect(textOf(entries, ...names.keys())).toEqual([
      ...["a", "A", "é", "Ö", "ß", "0", "²", " ", ".", "€"],
      ...[undefined, undefined],
    ]);
  });

  it("go on without a font file that is damaged", () => {
    const entries = {
      Subtype: name("TrueType"),
      BaseFont: name("Test"),
      Encoding: name("WinAnsiEncoding"),
      FirstChar: 65,
      Widths: [600],
      FontDescriptor: dict({ FontFile2: stream("wOF2") }),
    };

    expect(readFont(dict(entries)).file).toBeUndefined();
    expect(textOf(entries, 65)).toEqual(["A"]);
  });
});

describe("composite fonts", () => {
  const composite = (descendant: DictEntries, entries: DictEntries = {}): DictEntries => ({
    Subtype: name("Type0"),
    BaseFont: name("Test"),
    Encoding: name("Identity-H"),
    DescendantFonts: [dict(descendant)],
    ...entries,
  });

  it("have widths by the number of the glyph", () => {
    const entries = composite({ DW: 750, W: [1, [500, 600], 10, 12, 250] });

    expect(advances(entries, 0, 1, 0, 2, 0, 3, 0, 10, 0, 12)).toEqual([500, 600, 750, 250, 250]);
    expect(advances(composite({}), 0, 1)).toEqual([1000]);
  });

  it("find the text in the font file if /ToUnicode is missing", () => {
    const font = makeTrueType([
      { width: 0 },
      { chars: "ก", width: 600 },
      { chars: "ข", width: 620 },
    ]);
    const FontDescriptor = dict({ FontFile2: stream(font) });

    expect(textOf(composite({ FontDescriptor }), 0, 1, 0, 2, 0, 3)).toEqual(["ก", "ข", undefined]);

    // The numbers of the glyphs in the file can be others
    const CIDToGIDMap = stream(Uint8Array.of(0, 0, 0, 2));

    expect(textOf(composite({ FontDescriptor, CIDToGIDMap }), 0, 1)).toEqual(["ข"]);
  });

  it("know the glyphs of fonts of Windows that are not in the file", () => {
    const text = (font: string, ...glyphs: number[]) =>
      textOf(
        composite({ Subtype: name("CIDFontType2"), BaseFont: name(font) }),
        ...glyphs.flatMap(glyph => [glyph >> 8, glyph & 0xff]),
      );

    expect(text("ArialMT", 3, 36, 179, 570, 602, 672)).toEqual([" ", "A", "“", "А", "а", "א"]);
    expect(text("TimesNewRomanPS-BoldItalicMT", 36, 570)).toEqual(["A", "А"]);
    // A name in a damaged file took minutes
    expect(text(`${"Bold".repeat(100_000)}X`, 36, 570)).toEqual([undefined, undefined]);
    expect(text("Verdana,Bold", 36, 179, 570)).toEqual(["A", "“", undefined]);
    // This one is older
    expect(text("Impact", 36, 179, 189)).toEqual(["A", "—", "€"]);
    expect(text("Calibri-Bold", 3, 17, 258, 415, 1005)).toEqual([" ", "B", "a", "ti", "1"]);
    expect(text("Test", 36)).toEqual([undefined]);
  });

  it("find the glyphs of CFF fonts by their numbers", () => {
    const font = makeCff({
      glyphs: [
        { name: ".notdef", width: 500, outline: [14] },
        { name: "kokaithai", width: 500, outline: [14] },
      ],
    });
    const FontDescriptor = dict({ FontFile3: stream(font, { Subtype: name("CIDFontType0C") }) });

    expect(textOf(composite({ FontDescriptor }), 0, 1)).toEqual(["ก"]);
  });

  it("take the widths of the font file if the list of them is lost", () => {
    const font = makeTrueType([{ width: 0 }, { chars: "ก", width: 600 }]);
    const descendant = dict({ FontDescriptor: dict({ FontFile2: stream(font) }) });

    descendant.set("W", descendant);

    expect(advances(composite({}, { DescendantFonts: [descendant] }), 0, 1)).toEqual([1000]);
  });

  it("know where the glyphs of vertical text are", () => {
    const entries = composite(
      { W: [1, [600]], DW2: [800, -900], W2: [2, [-500, 250, 700]] },
      { Encoding: name("Identity-V") },
    );
    const font = readFont(dict(entries));

    expect(font.vertical).toBe(true);
    expect(font.glyphs(Uint8Array.of(0, 1, 0, 2))).toEqual([
      { code: 1, size: 2, text: undefined, advance: -900, origin: [300, 800] },
      { code: 2, size: 2, text: undefined, advance: -500, origin: [250, 700] },
    ]);
  });

  it("know the glyphs of East Asian collections", () => {
    const read = (ordering: string, ...cids: number[]) =>
      textOf(
        composite({ CIDSystemInfo: dict({ Ordering: PdfString.ofText(ordering) }) }),
        ...cids.flatMap(cid => [cid >> 8, cid & 0xff]),
      ).join("");

    expect(read("Japan1", 34, 66, 843, 926, 1125, 3284, 264)).toBe("Aaあア亜日A");
    expect(read("GB1", 34, 940, 4559, 847)).toBe("A啊中B");
    expect(read("CNS1", 34, 595, 1000)).toBe("A一汗");
    expect(read("Korea1", 34, 1086, 3435)).toBe("A가힝");
    expect(textOf(composite({ CIDSystemInfo: dict({ Ordering: name("Japan1") }) }), 0, 0)).toEqual([
      "",
    ]);
    // Behind the last glyph with a place in the old encoding, and names of something else
    expect(textOf(composite({}), 0, 34)).toEqual([undefined]);
    expect(read("constructor", 34)).toBe("");
  });

  it("read East Asian text that is not embedded", () => {
    const entries = composite({ W: [231, 632, 500] }, { Encoding: name("90ms-RKSJ-H") });

    expect(textOf(entries, 0x93, 0xfa, 0x41)).toEqual(["日", "A"]);
    expect(advances(entries, 0x93, 0xfa, 0x41)).toEqual([1000, 500]);
  });

  it("take the codes for characters only if nothing else tells the text", () => {
    const entries = composite({}, { ToUnicode: name("Identity-H") });

    expect(textOf(entries, 0x0e, 0x01, 0, 1)).toEqual(["ก", undefined]);
  });

  it("can have a string instead of names where one is expected", () => {
    expect(textOf(composite({}, { Encoding: new PdfString(ascii("x")) }), 0, 1)).toEqual([
      undefined,
    ]);
  });
});
