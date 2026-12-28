import { describe, expect, it } from "bun:test";

import { PdfDict, PdfName } from "../syntax/values";
import { macGlyphOrder, namedEncoding, readEncoding } from "./encodings";
import { nameOfChar, textOfName } from "./glyph-names";
import { standardFont, type StandardFontName, standardFontName } from "./standard-14";

const name = (text: string): PdfName => PdfName.of(text);

describe("glyph names", () => {
  it("stand for the characters of the Adobe Glyph List", () => {
    expect(textOfName("A")).toBe("A");
    expect(textOfName("space")).toBe(" ");
    expect(textOfName("Euro")).toBe("€");
    expect(textOfName("kokaithai")).toBe("ก");
    expect(textOfName("daletqamats")).toBe("\u05d3\u05b8");
  });

  it("can have a suffix, or be made of parts", () => {
    expect(textOfName("a.sc")).toBe("a");
    expect(textOfName("f_f_i")).toBe("ffi");
    expect(textOfName("f_nonsense")).toBeUndefined();
    expect(textOfName(".notdef")).toBeUndefined();
  });

  it("can have the code of the character", () => {
    expect(textOfName("uni0E01")).toBe("ก");
    expect(textOfName("uni0E400E01")).toBe("เก");
    expect(textOfName("u1F600")).toBe("😀");
    expect(textOfName("uniD800")).toBeUndefined();
    expect(textOfName("u110000")).toBeUndefined();
  });

  it("mean something else in ZapfDingbats", () => {
    expect(textOfName("a20", true)).toBe("✔");
    expect(textOfName("a20")).toBeUndefined();
  });

  it("are found for characters, the usual one first", () => {
    expect(nameOfChar(0x20)).toBe("space");
    expect(nameOfChar(0xb5)).toBe("mu");
    expect(nameOfChar(0xad)).toBe("sfthyphen");
    expect(nameOfChar(0x1f600)).toBe("u1F600");
    expect(nameOfChar(0x0a7f)).toBe("uni0A7F");
  });
});

describe("encodings", () => {
  it("have the characters of the specification", () => {
    const win = namedEncoding("WinAnsiEncoding");
    const mac = namedEncoding("MacRomanEncoding");
    const standard = namedEncoding("StandardEncoding");

    expect([0x27, 0x80, 0x92, 0x9f, 0xe9].map(code => win[code])).toEqual([
      "quotesingle",
      "Euro",
      "quoteright",
      "Ydieresis",
      "eacute",
    ]);
    expect([0x80, 0xa5, 0xca, 0xdb, 0xff].map(code => mac[code])).toEqual([
      "Adieresis",
      "bullet",
      "space",
      "currency",
      "caron",
    ]);
    expect([0x27, 0x60, 0xae, 0xfb].map(code => standard[code])).toEqual([
      "quoteright",
      "quoteleft",
      "fi",
      "germandbls",
    ]);
    expect(standard.filter(Boolean).length).toBe(149);
  });

  it("show a bullet for unused codes of WinAnsiEncoding only", () => {
    expect(namedEncoding("WinAnsiEncoding")[0x81]).toBe("bullet");
    expect(namedEncoding("WinAnsiEncoding")[0x10]).toBeUndefined();
    expect(namedEncoding("StandardEncoding")[0x81]).toBeUndefined();
  });

  it("are changed by differences", () => {
    const { encoding, named } = readEncoding(
      new PdfDict({
        BaseEncoding: name("WinAnsiEncoding"),
        Differences: [65, name("alpha"), name("beta"), 200, name("one")],
      }),
      [],
    );

    expect(named).toBe("WinAnsiEncoding");
    expect([64, 65, 66, 67, 200].map(code => encoding[code])).toEqual([
      "at",
      "alpha",
      "beta",
      "C",
      "one",
    ]);
  });

  it("start from the one of the font if they name none", () => {
    const builtIn = ["x", "y"];

    expect(readEncoding(undefined, builtIn).encoding).toBe(builtIn);
    expect(readEncoding(name("Nonsense"), builtIn).encoding).toBe(builtIn);
    expect(readEncoding(new PdfDict({ Differences: [1, name("z")] }), builtIn).encoding[0]).toBe(
      "x",
    );
  });

  it("give the order of glyphs that TrueType fonts share", () => {
    const order = macGlyphOrder();

    expect(order.length).toBe(258);
    expect([3, 36, 97, 98, 172, 210, 225, 226, 257].map(glyph => order[glyph])).toEqual([
      "space",
      "A",
      "asciitilde",
      "Adieresis",
      "nonbreakingspace",
      "apple",
      "caron",
      "Lslash",
      "dcroat",
    ]);
  });
});

describe("standard fonts", () => {
  it("have the widths of Adobe's metrics files", () => {
    const width = (name: StandardFontName, glyph: string) => {
      const font = standardFont(name);

      return font.width(font.glyphNamed(glyph));
    };

    expect(width("Helvetica", "A")).toBe(667);
    expect(width("Helvetica-BoldOblique", "A")).toBe(722);
    expect(width("Times-Italic", "ampersand")).toBe(778);
    expect(width("Courier-Bold", "i")).toBe(600);
    expect(width("Symbol", "alpha")).toBe(631);
    expect(width("Symbol", "apple")).toBe(790);
    expect(width("ZapfDingbats", "a20")).toBe(846);
    expect(width("Helvetica", "alpha")).toBe(0);
  });

  it("are found by the names of other programs", () => {
    expect(standardFontName("Helvetica-Oblique")).toBe("Helvetica-Oblique");
    expect(standardFontName("ABCDEF+Helvetica")).toBe("Helvetica");
    expect(standardFontName("ArialMT")).toBe("Helvetica");
    expect(standardFontName("Arial,BoldItalic")).toBe("Helvetica-BoldOblique");
    expect(standardFontName("Arial-BoldMT")).toBe("Helvetica-Bold");
    expect(standardFontName("Times New Roman")).toBe("Times-Roman");
    expect(standardFontName("TimesNewRomanPS-BoldItalicMT")).toBe("Times-BoldItalic");
    expect(standardFontName("CourierNew")).toBe("Courier");
    expect(standardFontName("ArialNarrow")).toBeUndefined();
    expect(standardFontName("Verdana")).toBeUndefined();
    expect(standardFontName("constructor")).toBeUndefined();
  });
});
