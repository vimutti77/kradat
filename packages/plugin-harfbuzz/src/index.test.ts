import {
  type GlyphSource,
  joinTables,
  type LookupSource,
  makeFvar,
  makeGvar,
  makeLayoutTable,
  subtable,
  trueTypeTables,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import {
  Font,
  PdfDocument,
  type TextContent,
  type TextOptions,
  type TextRun,
  type TextShaper,
} from "kradat";

import { HarfBuzz } from "./engine";
import { harfbuzz } from "./index";

const plugin = await harfbuzz();

const u16 = (value: number): number[] => [(value >> 8) & 0xff, value & 0xff];
const coverage = (...glyphs: number[]): number[] => [1, glyphs.length, ...glyphs].flatMap(u16);

/** A font with a glyph for each letter, and forms of them that GSUB asks for by their names */
function makeFont(glyphs: readonly GlyphSource[], tables: Record<string, number[]> = {}): Font {
  return Font.load(
    joinTables({ ...trueTypeTables([{ name: ".notdef", width: 500 }, ...glyphs]), ...tables }),
  );
}

const ARABIC: GlyphSource[] = [
  { name: "seen", chars: "س", width: 800 },
  { name: "seen.first", width: 600 },
  { name: "seen.middle", width: 500 },
  { name: "seen.last", width: 700 },
  { name: "lam", chars: "ل", width: 400 },
  { name: "lam.first", width: 300 },
  { name: "alef", chars: "ا", width: 200 },
  { name: "lam_alef", width: 450 },
  { name: "space", chars: " ", width: 250 },
  { name: "fatha", chars: "\u064e", width: 0 },
  { name: "open", chars: "(", width: 300 },
  { name: "close", chars: ")", width: 300 },
  { name: "a", chars: "a", width: 500 },
];
const replace = (from: number[], to: number[]): LookupSource => ({
  type: 1,
  subtables: [subtable(2, coverage(...from), to.length, ...to)],
});
const arabic = makeFont(ARABIC, {
  GSUB: makeLayoutTable("arab", { fina: [0], init: [1], medi: [2], rlig: [3] }, [
    replace([1], [4]),
    replace([1, 5], [2, 6]),
    replace([1], [3]),
    // Lam at the start with alef
    {
      type: 4,
      subtables: [subtable(1, coverage(6), 1, subtable(1, [8, 2, 7].flatMap(u16)))],
    },
  ]),
});

const lay = (content: TextContent, options: TextOptions = {}) =>
  PdfDocument.create({ plugins: [plugin] }).layoutText(content, {
    font: arabic,
    size: 10,
    ...options,
  });
const nameOf = (glyph: number): string => ARABIC[glyph - 1].name!;
/** The glyphs of the first line, from left to right */
const seen = (content: TextContent, options?: TextOptions): string[] =>
  lay(content, options).lines[0].fragments.flatMap(({ glyphs }) =>
    glyphs.map(({ glyph }) => nameOf(glyph)),
  );
const textsOf = (content: TextContent, options?: TextOptions): string[] =>
  lay(content, options).lines[0].fragments.flatMap(({ glyphs }) => glyphs.map(({ text }) => text));

describe("Variable fonts", () => {
  it("have the letters and the widths of the look that was chosen", () => {
    const file = joinTables({
      ...trueTypeTables([{ name: ".notdef", width: 500 }, ...ARABIC]),
      GSUB: makeLayoutTable("arab", { init: [0] }, [replace([1], [2])]),
      fvar: makeFvar([{ tag: "wght", min: 100, usual: 400, max: 900 }]),
      // Without outlines, a glyph has only its start and its end, and those above and below
      gvar: makeGvar(1, [
        [],
        [{ peak: [1], x: [0, 100, 0, 0], y: [0, 0, 0, 0] }],
        [{ peak: [1], x: [0, 60, 0, 0], y: [0, 0, 0, 0] }],
        ...ARABIC.slice(2).map(() => []),
      ]),
    });
    const widthsAt = (wght: number) =>
      lay("سس", { font: Font.load(file, { axes: { wght } }) }).lines[0].fragments.flatMap(
        ({ glyphs }) => glyphs.map(({ glyph, advance }) => [nameOf(glyph), advance]),
      );

    expect(widthsAt(400)).toEqual([
      ["seen", 800],
      ["seen.first", 600],
    ]);
    expect(widthsAt(900)).toEqual([
      ["seen", 900],
      ["seen.first", 660],
    ]);
  });
});

describe("Arabic", () => {
  it("has letters that are joined", () => {
    expect(seen("سسس")).toEqual(["seen.last", "seen.middle", "seen.first"]);
    expect(seen("س س")).toEqual(["seen", "space", "seen"]);
    expect(lay("سسس").width).toBe(18);
  });

  it("has pictures of several letters", () => {
    expect(seen("الا")).toEqual(["lam_alef", "alef"]);
    expect(textsOf("الا")).toEqual(["لا", "ا"]);
  });

  it("stays joined where the look changes", () => {
    const red: TextRun = { text: "س", color: "#f00" };

    expect(seen([red, "سس"])).toEqual(["seen.last", "seen.middle", "seen.first"]);
    expect(seen(["سس", red])).toEqual(["seen.last", "seen.middle", "seen.first"]);
    expect(seen(["س ", red])).toEqual(["seen", "space", "seen"]);
  });

  it("has signs that know what they stand for", () => {
    expect(textsOf("س\u064eس")).toEqual(["س", "\u064e", "س"]);
  });

  it("has brackets that open to the other side", () => {
    expect(seen("س(س)")).toEqual(["open", "seen", "close", "seen"]);
  });

  it("is spelled with signs that nobody sees", () => {
    // They keep letters apart, and take no space
    const [first, sign, last] = lay("س\u200cس").lines[0].fragments[0].glyphs;

    expect([first, last].map(({ glyph }) => nameOf(glyph))).toEqual(["seen", "seen"]);
    expect([sign.text, sign.advance]).toEqual(["\u200c", 0]);
    // This one only has a direction
    expect(textsOf("س\u200f")).toEqual(["س"]);
  });

  it("can have features of the font on and off", () => {
    expect(seen("لا", { features: { rlig: false } })).toEqual(["alef", "lam.first"]);
  });

  it("is found again in the document", () => {
    const pdf = PdfDocument.create({ plugins: [plugin] });
    const text = "الا (سس) a س\u064eل س\u200cس";

    pdf.addPage().drawText(text, { x: 40, y: 40, font: arabic });

    const page = PdfDocument.load(pdf.save()).pages[0].readText();

    expect(page.text).toBe(text);
    expect(page.find("الا")).toHaveLength(1);
  });

  it("has the text of a letter at the first of its glyphs that is read", () => {
    const font = makeFont(ARABIC, {
      GSUB: makeLayoutTable("arab", { ccmp: [0] }, [
        // Alef is made of two glyphs
        { type: 2, subtables: [subtable(1, coverage(7), 1, subtable(2, 10, 7))] },
      ]),
    });

    expect(textsOf("اس", { font })).toEqual(["س", "", "ا"]);
  });

  it("needs a font with its letters", () => {
    expect(() => lay("سب")).toThrow("TestFont has no glyph for ب (U+0628)");
  });
});

describe("Other writing systems", () => {
  /** A font with one glyph for each character of a text */
  const fontFor = (text: string): Font =>
    makeFont([...new Set(text)].map(chars => ({ chars, width: /\p{Mn}/u.test(chars) ? 0 : 500 })));

  it("are drawn in their own order, and are found again", () => {
    for (const [text, first] of [
      // The vowel e is spoken behind the letter, and drawn before it
      ["កេ", "ក"],
      ["ဘေ", "ဘ"],
      ["கெ", "க"],
      ["हिन्दी", "ह"],
      ["বাংলা কোথায়", "ব"],
    ]) {
      const font = fontFor(text);
      const pdf = PdfDocument.create({ plugins: [plugin] });
      const [glyph] = pdf.layoutText(text, { font }).lines[0].fragments[0].glyphs;

      pdf.addPage().drawText(text, { x: 40, y: 40, font });

      // The first glyph is another letter, but stands for the text of both
      expect(glyph.text.startsWith(first)).toBe(true);
      expect(PdfDocument.load(pdf.save()).pages[0].readText().text).toBe(text.normalize("NFC"));
    }
  });

  it("have the signs of a letter at the letter", () => {
    // The letter ka of Khmer with the vowel u and a dot
    const text = "\u1780\u17bb\u17c6";
    const { lines } = PdfDocument.create({ plugins: [plugin] }).layoutText(text, {
      font: fontFor(text),
    });

    // Some programs read signs of their own before the letter
    expect(lines[0].fragments[0].glyphs.map(({ text }) => text)).toEqual([text, "", ""]);
  });

  it("have their own rules, also beside others", () => {
    const text = "க កេ";
    const font = fontFor(text);
    const pdf = PdfDocument.create({ plugins: [plugin] });
    const glyphsOf = (text: string) =>
      pdf.layoutText(text, { font }).lines[0].fragments[0].glyphs.map(({ glyph }) => glyph);

    expect(glyphsOf(text)).toEqual([...glyphsOf("க "), ...glyphsOf("កេ")]);

    // Syriac goes from right to left as well
    const both = fontFor("سܐ");
    const { lines } = pdf.layoutText("سܐ", { font: both });

    expect(lines[0].fragments[0].glyphs.map(({ text }) => text)).toEqual(["ܐ", "س"]);
  });

  it("can follow each other in a text", () => {
    const text = "कि កេ س க";
    const font = fontFor(text);
    const pdf = PdfDocument.create({ plugins: [plugin] });

    pdf.addPage().drawText(text, { x: 40, y: 40, font });
    expect(PdfDocument.load(pdf.save()).pages[0].readText().text).toBe(text);
  });

  it("are left to Kradat if it knows them", () => {
    for (const letter of "aяαעกລ中あア한ԱაᎠአ1 .\u0301") {
      expect(plugin.script?.test(letter)).toBe(false);
    }

    for (const letter of "سކߊހក្មहবતతကབᠠ𞤀") {
      expect(plugin.script?.test(letter)).toBe(true);
    }
  });
});

describe("HarfBuzz", () => {
  it("is started once", async () => {
    const [a, b] = await Promise.all([harfbuzz(), harfbuzz()]);
    const file = joinTables(trueTypeTables([{ name: ".notdef", width: 500 }, ...ARABIC]));

    expect(a.name).toBe("harfbuzz");
    expect(a.createShaper!(file).shape("س", {}, "rtl", { before: "", after: "" })).toEqual(
      b.createShaper!(file).shape("س", {}, "rtl", { before: "", after: "" }),
    );
  });

  it("can have fonts that need more memory than there is at the start", () => {
    const file = joinTables(trueTypeTables([{ name: ".notdef", width: 500 }, ...ARABIC]));
    const large = new Uint8Array(40_000_000);

    large.set(file);

    const [before, after] = [file, large].map(file => plugin.createShaper!(file));
    const shape = (shaper: TextShaper) =>
      shaper.shape("س", {}, "rtl", { before: "", after: "" }).map(({ advance }) => advance);

    expect([before, after, before].map(shape)).toEqual([[800], [800], [800]]);
  });

  it("gives the memory of fonts back that were not used for a while", async () => {
    const engine = await HarfBuzz.start();
    const file = joinTables(trueTypeTables([{ name: ".notdef", width: 500 }]));

    for (let i = 0; i < 100; i++) {
      const font = new Uint8Array(1_000_000);

      font.set(file);
      expect(engine.unitsPerEm(font)).toBe(1000);
    }

    expect(engine.memorySize).toBeLessThan(50_000_000);
  });

  it("can have more fonts than it keeps in its memory", () => {
    const shapers = Array.from({ length: 40 }, (_, i) =>
      plugin.createShaper!(
        joinTables(
          trueTypeTables([
            { name: ".notdef", width: 0 },
            { chars: "س", width: 100 + i },
          ]),
        ),
      ),
    );
    const widths = () =>
      shapers.map(shaper => shaper.shape("س", {}, "rtl", { before: "", after: "" })[0].advance);
    const expected = shapers.map((_, i) => 100 + i);

    expect(widths()).toEqual(expected);
    expect(widths()).toEqual(expected);
  });
});
