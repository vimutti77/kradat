import { makeTrueType } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { ObjectStore } from "../syntax/store";
import { PdfDict, type PdfRef } from "../syntax/values";
import { DocumentFonts } from "./document-font";
import { findMissingLetters, type Font, getStandardFont, loadFont } from "./font";
import { readFont } from "./read-font";
import { shapeSimply } from "./shaping";

const file = makeTrueType([
  { name: ".notdef", width: 500 },
  { name: "space", chars: " \u00a0", width: 250 },
  { name: "A", chars: "AΑ", width: 600, box: [10, 0, 590, 700] },
  { name: "B", chars: "B", width: 700, box: [10, 0, 690, 700] },
  { name: "ho", chars: "ห", width: 650, box: [10, 0, 600, 500] },
  { name: "tone", chars: "\u0e49", width: 0, box: [-200, 600, -100, 700] },
]);

/** Write text with a font, and read it as another program would. */
function roundTrip(font: Font, text: string) {
  const fonts = new DocumentFonts(ObjectStore.create());
  const target = fonts.get(font);
  const codes = shapeSimply(font.file, text).map(({ glyph, text }) => target.encode(glyph, text));

  fonts.write();

  const shown = codes.map(({ ref, code }) => {
    const bytes = target.codeSize === 1 ? [code] : [code >> 8, code & 0xff];
    const [glyph] = readFont(dictOf(ref)).glyphs(Uint8Array.from(bytes));

    return glyph;
  });

  return {
    codes: codes.map(({ code }) => code),
    refs: new Set(codes.map(({ ref }) => ref)),
    text: shown.map(glyph => glyph.text).join(""),
    widths: shown.map(glyph => glyph.advance),
  };
}

const dictOf = (ref: PdfRef): PdfDict => (ref.value instanceof PdfDict ? ref.value : new PdfDict());

describe("Font", () => {
  const font = loadFont(file);

  it("knows its characters", () => {
    expect(font.name).toBe("TestFont");
    expect(findMissingLetters(font, "AB ห้").length === 0).toBe(true);
    expect(findMissingLetters(font, "ABCCD")).toEqual(["C", "D"]);
    // They have no look, so nothing is missing without them
    expect(findMissingLetters(font, "A\u200bB\u00ad\n").length === 0).toBe(true);
  });

  it("uses characters that look the same", () => {
    // Spaces of all kinds, such as a thin one
    expect(
      findMissingLetters(font, "\u00a0\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007"),
    ).toEqual([]);
    expect(findMissingLetters(font, "\u2008\u2009\u200a\u202f\u205f\u3000")).toEqual([]);
    expect(findMissingLetters(getStandardFont("Helvetica"), "Ș").length === 0).toBe(true);
  });

  it("refuses what is not a font", () => {
    expect(() => loadFont(new Uint8Array(10))).toThrow("This is not a font file");
  });

  it("is the same one for each standard name", () => {
    expect(getStandardFont("Courier")).toBe(getStandardFont("Courier"));
  });
});

describe("Fonts in documents", () => {
  it("can be read again", () => {
    const { text, codes, widths } = roundTrip(loadFont(file), "BA ห้A");

    expect(text).toBe("BA ห้A");
    // In the order of use, so that the numbers stay small
    expect(codes).toEqual([1, 2, 3, 4, 5, 2]);
    expect(widths).toEqual([700, 600, 250, 650, 0, 600]);
  });

  it("keep texts apart that look the same", () => {
    // Latin and Greek
    expect(roundTrip(loadFont(file), "AΑ").text).toBe("AΑ");
  });

  it("can have all glyphs", () => {
    const { text, codes } = roundTrip(loadFont(file, { subset: false }), "BA");

    expect(text).toBe("BA");
    expect(codes).toEqual([3, 2]);
  });

  // Each glyph had only one text, so Arabic fonts wrote "ی" for "ي", and nobody found the words
  it("keep texts apart that look the same, also with all glyphs", () => {
    const { text, codes } = roundTrip(loadFont(file, { subset: false }), "AΑA \u00a0Α");

    expect(text).toBe("AΑA \u00a0Α");
    // The others are behind those of the font, whose codes stay the same
    expect(codes).toEqual([2, 6, 2, 1, 7, 6]);
  });

  it("go on in another font if there are no codes left", () => {
    const many = makeTrueType([
      { name: ".notdef", width: 500 },
      { name: "A", chars: "AΑ𝐀", width: 600, box: [10, 0, 590, 700] },
      ...Array.from({ length: 0xffff - 3 }, () => ({ name: "", width: 1 })),
    ]);
    const { text, refs, widths } = roundTrip(loadFont(many, { subset: false }), "AΑ𝐀A");

    expect(text).toBe("AΑ𝐀A");
    expect(widths).toEqual([600, 600, 600, 600]);
    expect(refs.size).toBe(2);
  });

  it("have a name that tells subsets apart", () => {
    const nameOf = (text: string): string | undefined => {
      const fonts = new DocumentFonts(ObjectStore.create());
      const font = loadFont(file);

      for (const { glyph, text: part } of shapeSimply(font.file, text)) {
        fonts.get(font).encode(glyph, part);
      }

      fonts.write();

      return dictOf(fonts.get(font).encode(2, "A").ref).name("BaseFont");
    };

    expect(nameOf("A")).toMatch(/^[A-Z]{6}\+TestFont$/);
    expect(nameOf("A")).toBe(nameOf("A"));
    expect(nameOf("A") === nameOf("AB")).toBe(false);
  });

  // Its slice() does not copy, so the numbers of the parts were changed in the font itself
  it("do not change a font that is a Buffer", () => {
    const bytes = makeTrueType([
      { name: ".notdef", width: 0 },
      { name: "a", chars: "a", width: 500, box: [0, 0, 100, 100] },
      { name: "acute", width: 0, box: [0, 0, 50, 50] },
      { name: "aacute", chars: "á", width: 500, parts: [1, 2] },
    ]);
    const file = Buffer.from(bytes);
    const fonts = new DocumentFonts(ObjectStore.create());

    fonts.get(loadFont(file)).encode(3, "á");
    fonts.write();
    expect([...file]).toEqual([...bytes]);
  });

  it("get more glyphs after they were written", () => {
    const fonts = new DocumentFonts(ObjectStore.create());
    const target = fonts.get(loadFont(file));
    const { ref } = target.encode(2, "A");

    fonts.write();

    const { code } = target.encode(3, "B");

    fonts.write();
    expect(readFont(dictOf(ref)).glyphs(Uint8Array.of(0, code))[0].text).toBe("B");
  });

  it("write standard fonts with the codes of Windows", () => {
    const { text, codes } = roundTrip(getStandardFont("Helvetica"), "Aé€ •");

    expect(text).toBe("Aé€ •");
    expect(codes).toEqual([0x41, 0xe9, 0x80, 0x20, 0x95]);
  });

  it("give codes to other glyphs of standard fonts", () => {
    expect(roundTrip(getStandardFont("Times-Roman"), "Łódź ≤ ąčę").text).toBe("Łódź ≤ ąčę");
    expect(roundTrip(getStandardFont("Symbol"), "αβ∑").text).toBe("αβ∑");
    expect(roundTrip(getStandardFont("ZapfDingbats"), "✓✈").text).toBe("✓✈");
  });

  // They are the same for all documents, so whoever changed one made the lines of all others higher
  it("let nobody change the metrics of a font", () => {
    for (const font of [getStandardFont("Helvetica"), loadFont(file)]) {
      const { ascent } = font.metrics;

      expect(() => {
        (font.metrics as { ascent: number }).ascent = 5000;
      }).toThrow(TypeError);
      expect(font.metrics.ascent).toBe(ascent);
      // The others are only for the file
      expect(Object.keys(font.metrics)).toEqual([
        "ascent",
        "descent",
        "lineGap",
        "capHeight",
        "xHeight",
      ]);
    }
  });

  // Letters without a code became bullets
  it("write a standard font twice if it has more glyphs than codes", () => {
    const text = "ĀĂĄĆČĎĐĒĖĘĚĞĢĪĮİĶĹĻĽŃŅŇŌŐŔŖŘŚŞŢŤŪŮŰŲŹŻāăąćčďđēėęěğģīįķĺļľńņňōőŕŗřśşţťūůűųźż";
    const result = roundTrip(getStandardFont("Helvetica"), text);

    expect(result.text).toBe(text);
    expect(result.refs.size).toBeGreaterThan(1);
  });
});
