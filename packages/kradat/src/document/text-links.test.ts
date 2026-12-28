import { makeTrueType } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import type { PdfLink } from "../annotations/annotation";
import { Font } from "../fonts/font";
import type { Box } from "../graphics/matrix";
import type { TextRun } from "../graphics/text-layout";
import { PdfDocument } from "./document";
import type { PdfPage } from "./page";

/** All letters are half as wide as high */
const fontOf = (chars: string): Font =>
  Font.load(makeTrueType([{ width: 500 }, { chars, width: 500 }]));

const link = { url: "https://example.com/" };
const style = { font: fontOf("abcdefghijklmnopqrstuvwxyz "), size: 10, lineHeight: 1 };
const linked = (text: string, more: Partial<TextRun> = {}): TextRun => ({ text, link, ...more });

const newPage = (): PdfPage => PdfDocument.create().addPage({ size: { width: 200, height: 100 } });

const rounded = ({ x, y, width, height }: Box): number[] =>
  [x, y, width, height].map(value => Number(value.toFixed(3)));

const boxesOn = (page: PdfPage): number[][] =>
  Array.from(page.annotations, annotation => rounded(annotation.box));

describe("Links in text", () => {
  it("are only on the part that has one", () => {
    const page = newPage();

    page.drawText(["see ", linked("abc"), " and"], { ...style, x: 10, y: 20 });

    const [first] = page.annotations;

    expect(boxesOn(page)).toEqual([[30, 20, 15, 10]]);
    expect((first as PdfLink).url).toBe(link.url);
    expect(page.readText().textIn(first.box)).toBe("abc");
  });

  it("can be on all of a text, and lead to a page", () => {
    const pdf = PdfDocument.create();
    const [page, other] = [pdf.addPage(), pdf.addPage()];

    page.drawText("abc", { ...style, x: 10, y: 20, link: { page: other } });

    const [first] = PdfDocument.load(pdf.save()).pages[0].annotations;

    expect(rounded(first.box)).toEqual([10, 20, 15, 10]);
    expect((first as PdfLink).destination?.page.width).toBe(other.width);
  });

  it("have an area for each line, without what is between them", () => {
    const page = newPage();
    const content = ["aaa ", linked("bbb ccc ddd"), " eee"];

    page.drawText(content, { ...style, x: 10, y: 20, width: 35 });

    expect(boxesOn(page)).toEqual([
      [30, 20, 15, 10],
      [10, 30, 35, 10],
    ]);
  });

  it("are one if the text takes several fonts", () => {
    const page = newPage();

    page.drawText([linked("ab1c", { font: [style.font, fontOf("1")] }), " and ", linked("d")], {
      ...style,
      x: 10,
      y: 20,
    });

    expect(boxesOn(page)).toEqual([
      [10, 20, 20, 10],
      [55, 20, 5, 10],
    ]);
  });

  it("go with the text into groups, and to the background", () => {
    const page = newPage();

    page.drawGroup({ x: 100, y: 10, scale: 2 }, group => {
      group.drawText([linked("ab")], { ...style, x: 5, y: 5 });
    });
    page.background.drawText([linked("ab")], { ...style, x: 0, y: 0 });

    expect(boxesOn(page)).toEqual([
      [110, 20, 20, 20],
      [0, 0, 10, 10],
    ]);
  });

  it("are turned with the text", () => {
    const page = newPage();

    page.drawText([linked("ab")], { ...style, x: 50, y: 50, rotate: 90 });
    page.drawText([linked("ab")], { ...style, x: 50, y: 50, rotate: 45 });

    const [first, second] = page.annotations;
    // The corners of the text go around the upper right one of the page, which has its y going up
    const corners = second.dict.numbers("QuadPoints")?.map(Math.round);

    expect(rounded(first.box)).toEqual([40, 50, 10, 10]);
    expect(corners).toEqual([50, 50, 57, 43, 43, 43, 50, 36]);
  });

  it("are where people see the text if the page is turned", () => {
    const page = newPage();

    page.rotation = 90;
    page.drawText([linked("ab")], { ...style, x: 10, y: 20 });

    expect(boxesOn(page)).toEqual([[10, 20, 10, 10]]);
  });

  it("stay with the text that is left for the next page", () => {
    const pages = [newPage(), newPage()];
    const options = { ...style, x: 10, y: 20, width: 20 };
    const { rest = [] } = pages[0].drawText([linked("aaa bbb")], { ...options, height: 10 });

    pages[1].drawText(rest, options);

    expect(pages.map(boxesOn)).toEqual([[[10, 20, 15, 10]], [[10, 20, 15, 10]]]);
  });

  it("are not possible on stamps, which can be on many pages", () => {
    const pdf = PdfDocument.create();
    const stamp = pdf.createStamp({ width: 100, height: 100 });
    const foreign = { text: "abc", link: { page: newPage() } };
    const page = pdf.addPage();

    expect(() => stamp.drawText([linked("abc")], { x: 0, y: 0 })).toThrow("on a page");
    // Nothing of a text is left if its link is wrong
    expect(() => page.drawText(["see ", foreign], { x: 0, y: 0 })).toThrow("another document");
    expect(page.readText().text).toBe("");
  });
});
