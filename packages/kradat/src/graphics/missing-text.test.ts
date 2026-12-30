/** Letters that no font has, or whose writing system needs a plugin. */

import { makeTrueType } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { addTextBoxAnnotation } from "../annotations/add-comments";
import { getAnnotations } from "../annotations/annotation";
import { createPdf } from "../document/create";
import type { PdfDocument } from "../document/document";
import { loadPdf } from "../document/load";
import { addPage } from "../document/pages";
import { savePdf } from "../document/save";
import { getStandardFont, loadFont } from "../fonts/font";
import { isDevelopment, type PdfError } from "../syntax/errors";
import { extractText } from "../text/extract-text";
import { drawText, layoutText } from "./draw-text";
import { layOut } from "./text-layout";

const font = loadFont(
  makeTrueType([
    { name: ".notdef", width: 500 },
    ...Array.from("abกน้ํา", chars => ({ chars, width: /\p{M}/u.test(chars) ? 0 : 500 })),
    // Arabic, and a letter and digits of Khmer
    ...Array.from("سلامក១២", chars => ({ chars, width: 600 })),
  ]),
);

const textsOf = (text: string, direction?: "ltr" | "rtl") =>
  layOut(text, { font, direction }, { stopsAtMissing: false }).lines[0].fragments.flatMap(
    ({ glyphs }) => glyphs.map(glyph => [glyph.text, glyph.glyph !== 0]),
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
      expect(layOut(text, { font }, { stopsAtMissing: true }).missing).toEqual([]);
    }
  });

  it("are an error if that is what the caller wants", () => {
    const lay = (text: string) => () => layOut(text, { font }, { stopsAtMissing: true });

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
    drawText(addPage(pdf), { text, x: 0, y: 0 }, { font });
  const contentOf = (pdf: PdfDocument) => extractText(pdf.pages[0]).text;

  it("depends on where it runs, and goes on if nobody says", () => {
    process.env.NODE_ENV = "development";
    expect(isDevelopment()).toBe(true);
    expect(() => draw(createPdf(), "ข")).toThrow("no glyph for ข");

    process.env.NODE_ENV = "production";
    expect(isDevelopment()).toBe(false);
    draw(createPdf(), "ข");

    delete process.env.NODE_ENV;
    expect(isDevelopment()).toBe(false);
    draw(createPdf(), "ข");
    expect(warnings).toHaveLength(2);
  });

  it("writes each letter as itself with a standard font, which many viewers can show then", () => {
    process.env.NODE_ENV = "production";

    const pdf = createPdf();
    const page = addPage(pdf);
    const style = { fontSize: 10, font: getStandardFont("Helvetica") };
    const { width } = drawText(page, { text: "СУд 漢ที่x", x: 20, y: 20 }, style);

    drawText(page, { text: "only Latin", x: 20, y: 50 }, { font: getStandardFont("Courier") });

    // Capital letters, a small one, a space, one as wide as high, one with two marks above it, and x
    expect(width).toBeCloseTo(7.5 + 7.5 + 6 + 2.78 + 10 + 6 + 0 + 0 + 5);

    const again = loadPdf(savePdf(pdf)).pages[0];
    const [line] = extractText(again).lines;
    const fonts = again.dict.dict("Resources")?.dict("Font");
    const [foreign, latin] = fonts?.keys().map(key => fonts.dict(key)) ?? [];

    // All that are missing had the code of the first one, and were over each other
    expect(line.text).toBe("СУд 漢ที่x");
    expect(line.box.width).toBeCloseTo(width, 1);
    expect(foreign?.array("Widths")).toHaveLength(256);
    expect(foreign?.dict("FontDescriptor")?.has("FontFile2")).toBe(false);
    expect(latin?.has("Widths")).toBe(false);
    expect(latin?.has("FontDescriptor")).toBe(false);
  });

  it("tells the console about each letter once", () => {
    process.env.NODE_ENV = "production";

    const pdf = createPdf();

    draw(pdf, "aข");
    draw(pdf, "ขbข");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("has no glyph for ข (U+0E02)");

    draw(pdf, "ขค");
    expect(warnings).toHaveLength(2);
  });

  it("tells the caller each time instead, wherever it runs", () => {
    for (const mode of ["development", "production"]) {
      process.env.NODE_ENV = mode;

      const seen: PdfError[] = [];
      const pdf = createPdf({ onError: error => seen.push(error) });

      draw(pdf, "ab");
      expect(seen).toEqual([]);

      // Only what is drawn counts
      layoutText(pdf, "ข", { font });
      draw(pdf, "ขسข");
      draw(pdf, "ข");
      expect(seen.map(({ code, text }) => [code, text])).toEqual([
        ["unsupported", "س"],
        ["missing-glyph", "ข"],
        ["missing-glyph", "ข"],
      ]);
      expect(warnings).toEqual([]);
    }
  });

  it("stops before anything is drawn if the caller throws", () => {
    process.env.NODE_ENV = "production";

    const pdf = createPdf({
      onError: error => {
        if (error.code === "missing-glyph") {
          throw error;
        }
      },
    });

    draw(pdf, "سa");
    expect(() => drawText(pdf.pages[0], { text: "bข", x: 0, y: 50 }, { font })).toThrow(
      "no glyph for ข",
    );
    expect(contentOf(pdf)).not.toContain("b");

    expect(() => addTextBoxAnnotation(pdf.pages[0], { text: "ข", x: 0, y: 0 }, { font })).toThrow(
      "no glyph for ข",
    );
    expect(getAnnotations(pdf.pages[0])).toHaveLength(0);
  });

  it("tells about a text that is laid out before when it is drawn, and only once", () => {
    const seen: string[] = [];
    const pdf = createPdf({ onError: ({ text }) => seen.push(text!) });
    const layout = layoutText(pdf, "ข", { font });

    expect(seen).toEqual([]);
    drawText(addPage(pdf), { layout, x: 0, y: 0 });
    drawText(addPage(pdf), { layout, x: 0, y: 0 });
    expect(seen).toEqual(["ข"]);
  });
});
