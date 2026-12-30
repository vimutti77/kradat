/** Writing with fonts that a document has already. */

import { makePdf, makeTrueType, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { loadPdf } from "../document/load";
import { layOut } from "../graphics/text-layout";
import { PdfRef } from "../syntax/values";
import { existingFont, findMissingLetters, type Font, getStandardFont } from "./font";

const letter = (chars: string) =>
  ({ chars, width: 600, box: [0, 0, 500, 700] }) satisfies Parameters<typeof makeTrueType>[0][0];

/** The font of object 10 in a document */
function fontFrom(objects: Record<number, string>): Font | undefined {
  const pdf = loadPdf(
    makePdf({
      objects: {
        ...ONE_PAGE,
        1: "<</Type/Catalog/Pages 2 0 R/Font 10 0 R>>",
        ...objects,
      },
    }),
  );
  const font = pdf.catalog.raw("Font");

  return font instanceof PdfRef ? existingFont(font) : undefined;
}

describe("a font of a document", () => {
  it("has the letters that its file has, and no others", () => {
    // The file of a part of a font keeps the numbers of the glyphs, but not their outlines
    const file = textOf(
      makeTrueType([{ name: ".notdef", width: 500 }, letter("A"), { chars: "B", width: 600 }]),
    );
    const font = fontFrom({
      10:
        "<</Type/Font/Subtype/TrueType/BaseFont/ABCDEF+Part/FirstChar 65/LastChar 67" +
        "/Widths[600 600 600]/Encoding/WinAnsiEncoding/FontDescriptor 11 0 R>>",
      11: "<</Type/FontDescriptor/FontName/ABCDEF+Part/Flags 32/FontFile2 12 0 R>>",
      12: streamSource(file),
    });

    expect(font?.name).toBe("Part");
    expect(findMissingLetters(font!, "ABC")).toEqual(["B", "C"]);
  });

  it("writes codes of two bytes if the font has them", () => {
    const toUnicode =
      "1 beginbfchar <0003> <0E01> endbfchar 1 beginbfchar <0004> <00660069> endbfchar";
    const font = fontFrom({
      10: "<</Type/Font/Subtype/Type0/BaseFont/Thai/Encoding/Identity-H/DescendantFonts[11 0 R]/ToUnicode 13 0 R>>",
      11: "<</Type/Font/Subtype/CIDFontType2/BaseFont/Thai/DW 500/W[3[650]]/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>>>",
      13: streamSource(`1 begincodespacerange <0000> <FFFF> endcodespacerange ${toUnicode}`),
    });

    expect(findMissingLetters(font!, "ก").length === 0).toBe(true);
    // A code for several letters is none for the first of them
    expect(findMissingLetters(font!, "fi")).toEqual(["f", "i"]);

    const [glyph] = font?.shape("ก", {}) ?? [];

    expect(glyph.advance).toBe(650);
  });

  // They were written next to each other, in their form for a letter that stands alone
  it("does not write letters that need more than their glyph", () => {
    const font = fontFrom({
      10: "<</Type/Font/Subtype/Type0/BaseFont/Arab/Encoding/Identity-H/DescendantFonts[11 0 R]/ToUnicode 13 0 R>>",
      11: "<</Type/Font/Subtype/CIDFontType2/BaseFont/Arab/DW 500/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>>>",
      13: streamSource(
        "1 begincodespacerange <0000> <FFFF> endcodespacerange " +
          "2 beginbfchar <0003> <0633> <0004> <05D0> endbfchar",
      ),
    });

    expect(findMissingLetters(font!, "سא")).toEqual(["س"]);
  });

  it("leaves letters that need a plugin to other fonts, but still has them", () => {
    const font = fontFrom({
      10: "<</Type/Font/Subtype/Type0/BaseFont/Arabic/Encoding/Identity-H/DescendantFonts[11 0 R]/ToUnicode 13 0 R>>",
      11: "<</Type/Font/Subtype/CIDFontType2/BaseFont/Arabic/DW 500/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>>>",
      13: streamSource(
        "1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfchar <0003> <0633> endbfchar",
      ),
    })!;
    const lay = (stopsAtMissing: boolean) => layOut("س", { font }, { stopsAtMissing });

    // A plugin can only use a font with a file
    expect(findMissingLetters(font, "س")).toEqual(["س"]);
    expect(lay(false).lines[0].fragments[0].glyphs[0].glyph).not.toBe(0);
    expect(() => lay(true)).toThrow("The plugin cannot use Arabic, so add a font from a file");
  });

  it("is written anew if every viewer has it, with all of its letters", () => {
    const font = fontFrom({
      10: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding<</Differences[65/B]>>>>",
    });

    expect(font).toBe(getStandardFont("Helvetica"));
  });

  it("writes from right to left", () => {
    const glyphs = getStandardFont("Helvetica").shape("a(b", {}, "rtl");

    expect(glyphs.map(({ text }) => text)).toEqual(["b", "(", "a"]);
    expect(glyphs[1].glyph).toBe(getStandardFont("Helvetica").shape(")", {})[0].glyph);
  });

  it("is not one whose letters are drawings", () => {
    const font = fontFrom({
      10: "<</Type/Font/Subtype/Type3/FontBBox[0 0 1 1]/FontMatrix[1 0 0 1 0 0]/CharProcs<<>>/Encoding<</Differences[65/A]>>/FirstChar 65/LastChar 65/Widths[1]>>",
    });

    expect(font).toBeUndefined();
    expect(fontFrom({ 10: "(not a font)" })).toBeUndefined();
  });
});
