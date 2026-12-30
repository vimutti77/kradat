/** What is added to pages and bookmarks that are not in the document anymore. Nobody heard that it was lost. */

import { makePdf, textOf } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { addNote } from "../annotations/add-comments";
import { addLink } from "../annotations/add-link";
import { getAnnotations } from "../annotations/annotation";
import { drawRectangle } from "../graphics/draw-shapes";
import { drawText } from "../graphics/draw-text";
import type { PdfError } from "../syntax/errors";
import { extractText } from "../text/extract-text";
import { addBookmark, getBookmarks, type PdfBookmark, removeBookmark } from "./bookmarks";
import { createPdf, type CreatePdfOptions } from "./create";
import type { PdfDocument } from "./document";
import { drawPage } from "./draw-page";
import { loadPdf } from "./load";
import type { PdfPage } from "./page";
import { addPage, removePage } from "./pages";
import { savePdf } from "./save";

const AREA = { x: 10, y: 10, width: 20, height: 10 };
const PAGE_GONE = "The page is not in the document anymore, so nothing can be on it";
const TARGET_GONE = "The page that it leads to is not in the document anymore";

const { warn } = console;
const { NODE_ENV } = process.env;
let warnings: string[] = [];

beforeEach(() => {
  warnings = [];
  console.warn = (text: string) => warnings.push(text);
});

afterEach(() => {
  console.warn = warn;
  process.env.NODE_ENV = NODE_ENV;
});

/** A document with one page, and one that was removed from it */
function withRemoved(options?: CreatePdfOptions): { pdf: PdfDocument; page: PdfPage } {
  const pdf = createPdf(options);

  addPage(pdf);

  const page = addPage(pdf);

  removePage(pdf, page);

  return { pdf, page };
}

const titlesIn = (bookmarks: readonly PdfBookmark[]): unknown[] =>
  bookmarks.map(({ title, children }) => [title, titlesIn(children)]);

/** An error while somebody develops, and a warning in the console otherwise */
function expectMistake(act: () => void, message: string, outcome: string): void {
  process.env.NODE_ENV = "development";
  expect(act).toThrow(message);
  process.env.NODE_ENV = "production";
  act();
  expect(warnings).toEqual([`kradat: ${message}${outcome}`]);
}

describe("a page that was removed", () => {
  it("gets no comments and links", () => {
    for (const add of [
      (page: PdfPage) => addNote(page, { x: 1, y: 1, contents: "Lost" }),
      (page: PdfPage) => addLink(page, { area: AREA, target: { url: "https://example.com" } }),
    ]) {
      const { page } = withRemoved();

      warnings = [];
      expectMistake(() => add(page), PAGE_GONE, ". It is not added to the page");
      expect(getAnnotations(page)).toEqual([]);
    }
  });

  it("is nothing to lead to", () => {
    const { pdf, page } = withRemoved();
    const [other] = pdf.pages;

    expectMistake(() => addBookmark(pdf, "Gone", { page }), TARGET_GONE, ". It is as without it");
    expect(getBookmarks(pdf).map(({ destination }) => destination)).toEqual([undefined]);
    expect(() => addLink(other, { area: AREA, target: { page } })).not.toThrow();
    expect(getAnnotations(other).map(({ dict }) => dict.has("Dest"))).toEqual([false]);
  });

  it("can still be drawn on, because drawPage() can draw it on others", () => {
    const heard: PdfError[] = [];
    const { pdf, page } = withRemoved({
      onError: error => {
        throw error;
      },
      onWarning: warning => heard.push(warning),
    });

    drawText(page, { text: "Template", x: 10, y: 10 });
    drawRectangle(page, AREA);
    drawRectangle(page.background, AREA);

    // Once for a page, and not for each drawing
    expect(heard.map(({ message }) => message)).toEqual([
      "The page is not in the document anymore, so what is drawn on it is only where drawPage() draws the page",
    ]);

    drawPage(pdf.pages[0], { page, x: 0, y: 0 });
    expect(extractText(loadPdf(savePdf(pdf)).pages[0]).text).toBe("Template");
  });

  it("leaves no tags for what is drawn on it", () => {
    const { pdf, page } = withRemoved({ tagged: true, onWarning: () => {} });

    drawText(pdf.pages[0], { text: "Here", x: 10, y: 10 }, { tag: "P" });
    // The tags are brought up to date here. After that, those of a removed page stayed in the file
    savePdf(pdf);
    drawText(page, { text: "Gone", x: 10, y: 10 }, { tag: "H1" });

    expect(textOf(savePdf(pdf, { objectStreams: false })).match(/\/S ?\/(P|H1)\b/g)).toHaveLength(
      1,
    );
  });

  it("is still there if a damaged file has it twice", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          1: "<</Type/Catalog/Pages 2 0 R>>",
          2: "<</Type/Pages/Kids[3 0 R 3 0 R]/Count 2>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>",
        },
      }),
    );
    const [first, second] = pdf.pages;

    removePage(pdf, first);
    // In both ways, it is the same page of the file
    drawText(first, { text: "One", x: 10, y: 10 });
    expect(warnings).toEqual([]);

    removePage(pdf, second);
    drawText(second, { text: "Two", x: 10, y: 30 });
    expect(warnings).toHaveLength(1);
  });
});

describe("a bookmark that was removed", () => {
  it("gets none below it", () => {
    const { pdf } = withRemoved();
    const [part, other] = [addBookmark(pdf, "Part"), addBookmark(pdf, "Other")];
    const chapter = addBookmark(part, "Chapter");

    removeBookmark(pdf, part);
    expectMistake(
      () => addBookmark(part, "Lost"),
      '"Part" is not in the document anymore, so nothing can be below it',
      ". The new one is not in the document either",
    );
    warnings = [];
    // What was below it is gone, too
    expectMistake(
      () => addBookmark(chapter, "Lost"),
      '"Chapter" is not in the document anymore, so nothing can be below it',
      ". The new one is not in the document either",
    );

    process.env.NODE_ENV = "development";
    addBookmark(other, "Below");
    expect(titlesIn(getBookmarks(pdf))).toEqual([["Other", [["Below", []]]]]);
  });

  it("is there if somebody moved it in the dictionaries", () => {
    const { pdf } = withRemoved();
    const [part, chapter] = [addBookmark(pdf, "Part"), addBookmark(pdf, "Chapter")];
    const top = pdf.catalog.dict("Outlines")!;
    const [partRef, chapterRef] = [part, chapter].map(({ dict }) => pdf.objects.refOf(dict));

    top.set("Last", partRef);
    part.dict.set("Next", undefined);
    part.dict.set("First", chapterRef);
    part.dict.set("Last", chapterRef);
    chapter.dict.set("Prev", undefined);
    chapter.dict.set("Parent", partRef);

    addBookmark(chapter, "Below");
    expect(titlesIn(getBookmarks(pdf))).toEqual([["Part", [["Chapter", [["Below", []]]]]]]);

    // All of them can be taken away like this, too
    pdf.catalog.set("Outlines", undefined);
    expect(() => addBookmark(chapter, "Lost")).toThrow("not in the document anymore");
  });
});
