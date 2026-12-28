/** Letters that no font has, or whose writing system needs a plugin. */

import { makeTrueType } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { PdfDocument } from "../document/document";
import { Font } from "../fonts/font";
import { type MissingText, usualChoice } from "./missing-text";
import { layoutText } from "./text-layout";

const font = Font.load(
  makeTrueType([
    { name: ".notdef", width: 500 },
    ...Array.from("abกน้ํา", chars => ({ chars, width: /\p{M}/u.test(chars) ? 0 : 500 })),
    // Arabic, and a letter and digits of Khmer
    ...Array.from("سلامក១២", chars => ({ chars, width: 600 })),
  ]),
);

const textsOf = (text: string, direction?: "ltr" | "rtl") =>
  layoutText(text, { font, missing: "box", direction }).lines[0].fragments.flatMap(({ glyphs }) =>
    glyphs.map(glyph => [glyph.text, glyph.glyph !== 0]),
  );

describe("letters that need a plugin", () => {
  it("stand next to each other in the direction of their writing system", () => {
    expect(textsOf("سلام")).toEqual([
      ["م", true],
      ["ا", true],
      ["ل", true],
      ["س", true],
    ]);
  });

  it("do not take the rules away from the letters around them", () => {
    // The vowel "am" is still in two parts, with the tone mark between them
    expect(textsOf("น้ำក").map(([text]) => text)).toEqual(["น", "้ำ", "", "", "ក"]);
  });

  it("are not digits, which have no rules", () => {
    // They were an error next to other letters, even with a plugin
    for (const text of ["ab១២", "១២"]) {
      expect(layoutText(text, { font, missing: "throw" }).missing).toEqual([]);
    }
  });

  it("are an error if that is what the caller wants", () => {
    const lay = (text: string) => () => layoutText(text, { font, missing: "throw" });

    expect(lay("aس")).toThrow("The writing system of س (U+0633) needs a plugin");
    // The font does not have it, so a plugin alone would not help
    expect(lay("ក្ក")).toThrow("needs a plugin");
    expect(lay("ब")).toThrow("no glyph for ब (U+092C)");
  });
});

describe("what a document does with missing letters", () => {
  const { warn } = console;
  const { NODE_ENV } = process.env;
  let warnings: string[] = [];

  beforeEach(() => {
    warnings = [];
    console.warn = (message: string) => warnings.push(message);
  });

  afterEach(() => {
    console.warn = warn;
    process.env.NODE_ENV = NODE_ENV;
  });

  const draw = (pdf: PdfDocument, text: string) =>
    pdf.addPage().drawText(text, { x: 0, y: 0, font });

  it("depends on where it runs, and goes on if nobody says", () => {
    process.env.NODE_ENV = "development";
    expect(usualChoice()).toBe("throw");
    expect(() => draw(PdfDocument.create(), "ข")).toThrow("no glyph for ข");

    process.env.NODE_ENV = "production";
    expect(usualChoice()).toBe("box");
    draw(PdfDocument.create(), "ข");

    delete process.env.NODE_ENV;
    expect(usualChoice()).toBe("box");
    draw(PdfDocument.create(), "ข");
    expect(warnings).toHaveLength(2);
  });

  it("tells the console about each letter once", () => {
    const pdf = PdfDocument.create({ missing: "box" });

    draw(pdf, "aข");
    draw(pdf, "ขbข");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("has no glyph for ข (U+0E02)");

    draw(pdf, "ขค");
    expect(warnings).toHaveLength(2);
  });

  it("tells the caller each time instead", () => {
    const seen: MissingText[] = [];
    const pdf = PdfDocument.create({ missing: "box", onMissing: item => seen.push(item) });

    draw(pdf, "ab");
    expect(seen).toEqual([]);

    // Only what is drawn counts
    pdf.layoutText("ข", { font });
    draw(pdf, "ขسข");
    draw(pdf, "ข");
    expect(seen.map(({ reason, text }) => [reason, text])).toEqual([
      ["unsupported", "س"],
      ["missing-glyph", "ข"],
      ["missing-glyph", "ข"],
    ]);
    expect(warnings).toEqual([]);
  });

  it("can be another thing for a single text", () => {
    const pdf = PdfDocument.create({ missing: "box" });

    expect(() => pdf.addPage().drawText("ข", { x: 0, y: 0, font, missing: "throw" })).toThrow(
      "no glyph",
    );
  });
});
