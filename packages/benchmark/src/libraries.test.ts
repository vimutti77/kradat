/** Checks that all libraries really do what is measured. PDF.js reads the files that they make. */

import { beforeAll, describe, expect, it } from "bun:test";
import { OPS, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";

import { codeSizeOf } from "./code-size";
import { makeSharedFiles } from "./files";
import { LIBRARIES, openFiles } from "./libraries";
import { openWithPdfjs, textOf } from "./libraries/pdfjs";
import { type Files, LINE, PAGES, type Tasks, THAI, TITLE, WORD } from "./libraries/tasks";

let files: Files;

beforeAll(async () => {
  const made = await makeSharedFiles();

  files = await openFiles(name => Promise.resolve(new Uint8Array(made[name]).buffer));
});

/** Lines end at other places in each library */
const words = (text: string): string => text.split(/\s+/).filter(Boolean).join(" ");

const pageTexts = (pdf: PDFDocumentProxy): Promise<string[]> =>
  Promise.all(
    Array.from({ length: pdf.numPages }, async (_, i) => words(await textOf(pdf, i + 1))),
  );

/** What the pages of a file say */
const isFileWith =
  (...pages: string[]) =>
  async (pdf: PDFDocumentProxy) => {
    expect(await pageTexts(pdf)).toEqual(pages);
  };

/** For letters that PDF.js gives back in another order or form, or without the spaces between lines */
const hasTenPages = async (pdf: PDFDocumentProxy) => {
  const texts = await pageTexts(pdf);

  expect(texts).toHaveLength(10);
  expect(texts.every(text => text.length > THAI.length / 2)).toBe(true);
};

/** An answer, or what checks a file */
const EXPECTED: Record<keyof Tasks, string | number | ((pdf: PDFDocumentProxy) => Promise<void>)> =
  {
    "Create a file with one line": isFileWith(LINE),
    "Write 10 pages with a font": isFileWith(...PAGES.slice(0, 10)),
    "Write 10 pages of Thai": hasTenPages,
    "Write 10 pages of Hebrew": hasTenPages,
    "Write 10 pages of Arabic": hasTenPages,
    "Draw a table of 1000 cells": async pdf => {
      const [text, ...others] = await pageTexts(pdf);

      expect(others).toEqual([]);
      expect(text.replaceAll(" ", "")).toBe(Array.from({ length: 1000 }, (_, i) => i).join(""));
    },
    "Draw a PNG of 512 × 512": async pdf => {
      const { fnArray } = await (await pdf.getPage(1)).getOperatorList();

      expect(pdf.numPages).toBe(1);
      expect(fnArray).toContain(OPS.paintImageXObject);
    },
    "Open 100 pages": 595,
    "Open 10 pages with a password": 595,
    "Change the title of 100 pages": async pdf => {
      await isFileWith(...PAGES)(pdf);
      expect((await pdf.getMetadata()).info).toHaveProperty("Title", TITLE);
    },
    "Merge 10 files of 10 pages": isFileWith(...PAGES),
    "Merge 50 forms of 100 fields": async pdf => {
      expect(pdf.numPages).toBe(50);
      // By their names, so none of them has that of another one
      expect(await pdf.getFieldObjects()).toHaveProperty("size", 5000);
    },
    "Fill in and flatten 100 fields": async pdf => {
      const [text] = await pageTexts(pdf);

      expect(text.match(/Value \d+/g)).toHaveLength(100);
      expect(await (await pdf.getPage(1)).getAnnotations()).toEqual([]);
    },
    "Read the text of 20 pages": PAGES.slice(0, 20).join(" "),
    "Find a word on 20 pages": PAGES.slice(0, 20).join(" ").split(WORD).length - 1,
  };

for (const [name, load] of Object.entries(LIBRARIES)) {
  const library = await load();

  describe(library.name, () => {
    it("can be bundled for browsers", async () => {
      const { all, compressed, everything } = await codeSizeOf(name);

      expect(compressed > 50_000 && all > compressed).toBe(true);
      // The readme of the repository says that only Kradat can be divided
      expect(compressed < everything / 2).toBe(name === "Kradat");
      expect(compressed > everything * 0.97).toBe(name !== "Kradat");
    });

    for (const name of Object.keys(EXPECTED) as (keyof Tasks)[]) {
      // The files are there only after `beforeAll`, but what a library can do is known before
      if (!(name in library.tasks({} as Files))) {
        continue;
      }

      it(name.toLowerCase(), async () => {
        const result = await library.tasks(files)[name]!();
        const expected = EXPECTED[name];

        if (typeof expected === "function") {
          const pdf = await openWithPdfjs((result as Uint8Array).slice());

          await expected(pdf);
          await pdf.loadingTask.destroy();
        } else {
          expect(typeof result === "number" ? Math.floor(result) : words(result as string)).toBe(
            expected,
          );
        }
      });
    }
  });
}
