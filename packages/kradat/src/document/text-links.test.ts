import { makeTrueType, textOf } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { addStampAnnotation, addTextBoxAnnotation } from "../annotations/add-comments";
import { getAnnotations, type PdfLink } from "../annotations/annotation";
import { type Font, loadFont } from "../fonts/font";
import { drawGroup } from "../graphics/draw-group";
import { drawStamp } from "../graphics/draw-image";
import { drawText, layoutText } from "../graphics/draw-text";
import type { Box } from "../graphics/matrix";
import { createStamp } from "../graphics/stamp";
import type { TextContent, TextOptions, TextRun } from "../graphics/text-layout";
import { decodeStream } from "../syntax/filters";
import { getTextIn } from "../text/page-text";
import { readText } from "../text/read-text";
import { addPagesFrom } from "./add-pages-from";
import { createPdf, type CreatePdfOptions } from "./create";
import { addLayer, getLayer } from "./layers";
import { loadPdf } from "./load";
import type { PdfPage } from "./page";
import { addPage } from "./pages";
import { savePdf } from "./save";

/** All letters are half as wide as high */
const fontOf = (chars: string): Font =>
  loadFont(makeTrueType([{ width: 500 }, { chars, width: 500 }]));

const link = { url: "https://example.com/" };
const style = { font: fontOf("abcdefghijklmnopqrstuvwxyz "), size: 10, lineHeight: 1 };
const linked = (text: string, more: Partial<TextRun> = {}): TextRun => ({ text, link, ...more });

const newPage = (): PdfPage => addPage(createPdf(), { size: { width: 200, height: 100 } });

const rounded = ({ x, y, width, height }: Box): number[] =>
  [x, y, width, height].map(value => Number(value.toFixed(3)));

const boxesOn = (page: PdfPage): number[][] =>
  getAnnotations(page).map(annotation => rounded(annotation.box));

describe("Links in text", () => {
  it("are only on the part that has one", () => {
    const page = newPage();

    drawText(page, { text: ["see ", linked("abc"), " and"], x: 10, y: 20 }, style);

    const [first] = getAnnotations(page);

    expect(boxesOn(page)).toEqual([[30, 20, 15, 10]]);
    expect((first as PdfLink).url).toBe(link.url);
    expect(getTextIn(readText(page), first.box)).toBe("abc");
  });

  it("can be on all of a text, and lead to a page", () => {
    const pdf = createPdf();
    const [page, other] = [addPage(pdf), addPage(pdf)];

    drawText(page, { text: "abc", x: 10, y: 20 }, { ...style, link: { page: other } });

    const [first] = getAnnotations(loadPdf(savePdf(pdf)).pages[0]);

    expect(rounded(first.box)).toEqual([10, 20, 15, 10]);
    expect((first as PdfLink).destination?.page.width).toBe(other.width);
  });

  it("have an area for each line, without what is between them", () => {
    const page = newPage();
    const content = ["aaa ", linked("bbb ccc ddd"), " eee"];

    drawText(page, { text: content, x: 10, y: 20 }, { ...style, width: 35 });

    expect(boxesOn(page)).toEqual([
      [30, 20, 15, 10],
      [10, 30, 35, 10],
    ]);
  });

  it("are one if the text takes several fonts", () => {
    const page = newPage();

    drawText(
      page,
      {
        text: [linked("ab1c", { font: [style.font, fontOf("1")] }), " and ", linked("d")],
        x: 10,
        y: 20,
      },
      style,
    );

    expect(boxesOn(page)).toEqual([
      [10, 20, 20, 10],
      [55, 20, 5, 10],
    ]);
  });

  it("go with the text into groups, and to the background", () => {
    const page = newPage();

    drawGroup(page, { x: 100, y: 10, scale: 2 }, group => {
      drawText(group, { text: [linked("ab")], x: 5, y: 5 }, style);
    });
    drawText(page.background, { text: [linked("ab")], x: 0, y: 0 }, style);

    expect(boxesOn(page)).toEqual([
      [110, 20, 20, 20],
      [0, 0, 10, 10],
    ]);
  });

  it("are turned with the text", () => {
    const page = newPage();

    drawText(page, { text: [linked("ab")], x: 50, y: 50 }, { ...style, rotate: 90 });
    drawText(page, { text: [linked("ab")], x: 50, y: 50 }, { ...style, rotate: 45 });

    const [first, second] = getAnnotations(page);
    // The corners of the text go around the upper right one of the page, which has its y going up
    const corners = second.dict.numbers("QuadPoints")?.map(Math.round);

    expect(rounded(first.box)).toEqual([40, 50, 10, 10]);
    expect(corners).toEqual([50, 50, 57, 43, 43, 43, 50, 36]);
  });

  it("are where people see the text if the page is turned", () => {
    const page = newPage();

    page.rotation = 90;
    drawText(page, { text: [linked("ab")], x: 10, y: 20 }, style);

    expect(boxesOn(page)).toEqual([[10, 20, 10, 10]]);
  });

  it("stay with the text that is left for the next page", () => {
    const pages = [newPage(), newPage()];
    const options = { ...style, x: 10, y: 20, width: 20 };
    const { rest = [] } = drawText(
      pages[0],
      { text: [linked("aaa bbb")], x: options.x, y: options.y },
      {
        width: options.width,
        font: options.font,
        size: options.size,
        lineHeight: options.lineHeight,
        height: 10,
      },
    );

    drawText(
      pages[1],
      { text: rest, x: options.x, y: options.y },
      {
        width: options.width,
        font: options.font,
        size: options.size,
        lineHeight: options.lineHeight,
      },
    );

    expect(pages.map(boxesOn)).toEqual([[[10, 20, 15, 10]], [[10, 20, 15, 10]]]);
  });

  it("are not there if they lead to another document, and neither is the text", () => {
    const page = newPage();
    const foreign = { text: "abc", link: { page: newPage() } };

    expect(() => drawText(page, { text: ["see ", foreign], x: 0, y: 0 })).toThrow(
      "another document",
    );
    expect(readText(page).text).toBe("");
  });

  // Three links were hard to go through with the keyboard, and to hear
  it("are one if some of the words look different", () => {
    const page = newPage();
    const bold = { font: fontOf("bold") };

    drawText(
      page,
      {
        text: [linked("see "), linked("bold", { ...bold, link: { ...link } }), linked(" end")],
        x: 10,
        y: 20,
      },
      style,
    );
    drawText(
      page,
      {
        text: [linked("aa"), linked("bb", { link: { url: "https://example.org/" } })],
        x: 10,
        y: 40,
      },
      style,
    );

    expect(boxesOn(page)).toEqual([
      [10, 20, 60, 10],
      [10, 40, 10, 10],
      [20, 40, 10, 10],
    ]);
  });

  // People could click on what they did not see
  it("are only there if their layers are", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const [hidden, other] = [addLayer(pdf, "Hidden", { visible: false }), addLayer(pdf, "Other")];

    drawGroup(page, { layer: hidden }, group => {
      drawText(group, { text: "ab", x: 0, y: 0 }, { ...style, link });
      drawGroup(group, { layer: other }, () =>
        drawText(group, { text: "ab", x: 0, y: 0 }, { ...style, link }),
      );
      drawGroup(group, { layer: hidden }, () =>
        drawText(group, { text: "ab", x: 0, y: 0 }, { ...style, link }),
      );
    });
    drawText(page, { text: "ab", x: 0, y: 0 }, { ...style, link });

    const [first, both, same, last] = getAnnotations(page).map(({ dict }) => dict);

    expect([first.raw("OC"), same.raw("OC"), last.raw("OC")]).toEqual([
      hidden.ref,
      hidden.ref,
      undefined,
    ]);
    expect(both.dict("OC")?.name("P")).toBe("AllOn");
    expect(both.dict("OC")?.get("OCGs")).toEqual([hidden.ref, other.ref]);

    // Also in another document
    const copy = createPdf();

    addPagesFrom(copy, pdf);

    const [copied] = getAnnotations(copy.pages[0]);

    expect(copied.dict.raw("OC")).toBe(getLayer(copy, "Hidden")?.ref);
  });

  it("are not left on the page if a group is not drawn after all", () => {
    const page = newPage();
    const draw = (fails: boolean) =>
      drawGroup(page, { opacity: 0.5 }, group => {
        drawGroup(group, { x: 10 }, () =>
          drawText(group, { text: "ab", x: 0, y: 20 }, { ...style, link }),
        );
        drawGroup(group, { blend: "Multiply" }, () =>
          drawText(group, { text: "ab", x: 10, y: 40 }, { ...style, link }),
        );
        expect(getAnnotations(page).length).toBe(0);

        if (fails) {
          throw new Error("No data");
        }
      });

    expect(() => draw(true)).toThrow("No data");
    expect(boxesOn(page)).toEqual([]);

    draw(false);
    expect(boxesOn(page)).toEqual([
      [10, 20, 10, 10],
      [10, 40, 10, 10],
    ]);
  });
});

describe("Links on stamps", () => {
  it("are on each page that the stamp is on, as large as it is there", () => {
    const pdf = createPdf();
    const pages = [addPage(pdf), addPage(pdf)];
    const stamp = createStamp(pdf, { width: 100, height: 50 });

    drawText(stamp, { text: ["see ", linked("ab")], x: 10, y: 20 }, style);
    drawStamp(pages[0], { stamp, x: 100, y: 200 });
    drawStamp(pages[1], { stamp, x: 100, y: 200 }, { width: 200 });
    drawGroup(pages[1], { x: 10, y: 10 }, group =>
      drawStamp(group, { stamp, x: 0, y: 0 }, { rotate: 90 }),
    );

    expect(pages.map(boxesOn)).toEqual([
      [[130, 220, 10, 10]],
      [
        [160, 240, 20, 20],
        [-20, 40, 10, 10],
      ],
    ]);
    // Where the text is
    expect(getTextIn(readText(pages[1]), { x: 160, y: 240, width: 20, height: 20 })).toBe("ab");
  });

  it("are there also if they were drawn after the stamp, as its other text is", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const [inner, outer] = [1, 2].map(size =>
      createStamp(pdf, { width: 100 * size, height: 50 * size }),
    );

    drawStamp(outer, { stamp: inner, x: 100, y: 50 });
    drawStamp(page, { stamp: outer, x: 10, y: 10 });
    drawText(inner, { text: "ab", x: 0, y: 0 }, { ...style, link });

    expect(boxesOn(page)).toEqual([[110, 60, 10, 10]]);
  });

  it("are not there for a stamp in a group that was left out", () => {
    // The links that the stamp got after that were in the corner of the page
    const pdf = createPdf({ onError: () => {} });
    const page = addPage(pdf);
    const stamp = createStamp(pdf, { width: 100, height: 50 });

    drawGroup(page, { x: Number.NaN }, group => drawStamp(group, { stamp, x: 0, y: 0 }));
    drawText(stamp, { text: "ab", x: 0, y: 0 }, { ...style, link });

    expect(boxesOn(page)).toEqual([]);
  });

  it("know the layers of the stamp and of the page", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const [first, second] = [addLayer(pdf, "First"), addLayer(pdf, "Second")];
    const stamp = createStamp(pdf, { width: 100, height: 50 });

    drawGroup(stamp, { layer: second }, () =>
      drawText(stamp, { text: "ab", x: 0, y: 0 }, { link }),
    );
    drawGroup(page, { layer: first }, () => drawStamp(page, { stamp, x: 0, y: 0 }));

    const [annotation] = getAnnotations(page);

    expect(annotation.dict.dict("OC")?.get("OCGs")).toEqual([first.ref, second.ref]);
  });
});

describe("Links in comments", () => {
  const { NODE_ENV } = process.env;
  const { warn } = console;
  let warnings: string[] = [];

  beforeEach(() => {
    warnings = [];
    console.warn = (text: string) => warnings.push(text);
  });

  afterEach(() => {
    console.warn = warn;
    process.env.NODE_ENV = NODE_ENV;
  });

  const addTextBox = (page: PdfPage) =>
    addTextBoxAnnotation(page, { text: ["see ", linked("ab")], x: 10, y: 20 }, style);

  it("are an error during development, because viewers do not have them", () => {
    process.env.NODE_ENV = "development";

    const page = newPage();

    expect(() => addTextBox(page)).toThrow("cannot have links");
    expect(getAnnotations(page).length).toBe(0);
  });

  it("are left out in production, and the text looks like the rest", () => {
    process.env.NODE_ENV = "production";

    const pdf = createPdf();
    const page = addPage(pdf);
    const stamp = createStamp(pdf, { width: 100, height: 50 });

    addTextBox(page);
    drawText(stamp, { text: "ab", x: 0, y: 0 }, { link });
    addStampAnnotation(page, { stamp, x: 0, y: 0 });

    expect(getAnnotations(page).map(({ type }) => type)).toEqual(["FreeText", "Stamp"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("cannot have links");

    savePdf(pdf);

    const look = textOf(decodeStream(getAnnotations(page)[0].dict.dict("AP")!.stream("N")!).data);

    // One color, and no lines
    expect(look.match(/.* rg|.* re/g)).toEqual(["0 0 0 rg"]);
  });

  it("go to the caller instead, wherever it runs", () => {
    for (const mode of ["development", "production"]) {
      process.env.NODE_ENV = mode;

      const seen: string[] = [];
      const page = addPage(createPdf({ onError: ({ code }) => seen.push(code) }));

      addTextBox(page);
      expect([seen, getAnnotations(page).length, warnings]).toEqual([["invalid-use"], 1, []]);
    }
  });
});

describe("The look of links", () => {
  /** The color of each part of a text, with a line for those that are underlined */
  const looksOf = (content: TextContent, options?: TextOptions, document?: CreatePdfOptions) =>
    layoutText(createPdf(document), content, options).lines[0].fragments.map(
      ({ style: { color, underline } }) => `${color as string}${underline ? " _" : ""}`,
    );

  it("is that of the web, if nobody says something else", () => {
    expect(looksOf(["see ", linked("ab")])).toEqual(["#000", "#06c _"]);
    expect(looksOf("ab", { link })).toEqual(["#06c _"]);
    // The color of the text around it is not that of the link
    expect(looksOf(["see ", linked("ab")], { color: "#333" })).toEqual(["#333", "#06c _"]);
  });

  it("is what the text itself says", () => {
    const own = linked("ab", { color: "#080", underline: false });

    expect(looksOf(["see ", own])).toEqual(["#000", "#080"]);
    expect(looksOf(["see ", linked("ab", { color: "#080" })])).toEqual(["#000", "#080 _"]);
    expect(looksOf("ab", { link, color: "#080", underline: false })).toEqual(["#080"]);
    expect(looksOf(["a", { text: "b", color: "#c00" }], { link })).toEqual(["#06c _", "#c00 _"]);
  });

  it("can be the same for a document, or for a text", () => {
    const content = ["see ", linked("ab")];
    const linkStyle = { color: "#c00" } as const;

    expect(looksOf(content, {}, { linkStyle: false })).toEqual(["#000", "#000"]);
    expect(looksOf(content, {}, { linkStyle })).toEqual(["#000", "#c00"]);
    expect(looksOf(content, { linkStyle: false })).toEqual(["#000", "#000"]);
    expect(looksOf(content, { linkStyle: "auto" }, { linkStyle })).toEqual(["#000", "#06c _"]);

    const file = createPdf();

    addPage(file);

    const loaded = loadPdf(savePdf(file), { linkStyle });

    expect(layoutText(loaded, "ab", { link }).lines[0].fragments[0].style.color).toBe("#c00");
  });

  it("is not under the space where the text goes on in the next line", () => {
    const { lines } = layoutText(createPdf(), [linked("aa bb")], { ...style, width: 15 });

    expect(lines.map(({ fragments }) => fragments.map(part => part.style.underline))).toEqual([
      [true, false],
      [true],
    ]);
  });
});
