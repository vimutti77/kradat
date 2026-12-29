/** With --against, the code of an older commit runs this as well. So it uses only the public API. */

import { harfbuzz } from "@kradat/plugin-harfbuzz";
import * as library from "kradat";
import {
  addPage,
  createPdf,
  drawImage,
  drawRectangle,
  drawText,
  fillForm,
  flattenPdf,
  loadPdf,
  mergePdfs,
  savePdf,
} from "kradat";

import {
  ARABIC,
  CELLS,
  FIELDS,
  HEBREW,
  type Library,
  LINE,
  PAGES,
  PASSWORD,
  PICTURE,
  TEXT,
  THAI,
  TITLE,
  WORD,
} from "./tasks";

const { Font } = library;
/** Commits from before 0.2.0 have methods instead */
const {
  readText = (page: any) => page.readText(),
  findText = (pdf: any, word: string) => pdf.find(word),
} = library as Partial<typeof library>;
const { lineHeight, ...PLACE } = TEXT;
const plugins = [await harfbuzz()];

/** From the bytes of the font on, as in an app that makes one file. */
function write(pages: readonly string[], fontFile: Uint8Array): Uint8Array {
  // Boxes and warnings would be measured instead of letters
  const pdf = createPdf({
    plugins,
    onError: error => {
      throw error;
    },
  });
  const options = { ...PLACE, lineHeight: lineHeight / TEXT.size, font: Font.load(fontFile) };

  for (const text of pages) {
    drawText(addPage(pdf), text, options);
  }

  return savePdf(pdf);
}

const tenOf = (text: string): string[] => Array.from({ length: 10 }, () => text);

export const kradat: Library = {
  name: "Kradat",
  tasks: ({ font, letters, picture, report, article, secret, chapters, form }) => ({
    "Create a file with one line": () => {
      const pdf = createPdf();

      drawText(addPage(pdf), LINE, { x: TEXT.x, y: TEXT.y });

      return savePdf(pdf);
    },
    "Write 10 pages with a font": () => write(PAGES.slice(0, 10), font()),
    "Write 10 pages of Thai": () => write(tenOf(THAI), letters()),
    "Write 10 pages of Hebrew": () => write(tenOf(HEBREW), letters()),
    "Write 10 pages of Arabic": () => write(tenOf(ARABIC), letters()),
    "Draw a table of 1000 cells": () => {
      const pdf = createPdf();
      const page = addPage(pdf);

      for (const { text, ...cell } of CELLS) {
        drawRectangle(page, { ...cell, stroke: "#999" });
        drawText(page, text, { x: cell.x + 2, y: cell.y + 2, size: 8 });
      }

      return savePdf(pdf);
    },
    "Draw a PNG of 512 × 512": () => {
      const pdf = createPdf();

      drawImage(addPage(pdf), picture(), PICTURE);

      return savePdf(pdf);
    },
    "Open 100 pages": () => loadPdf(report()).pages.at(-1)!.width,
    "Open 10 pages with a password": () =>
      loadPdf(secret(), { password: PASSWORD }).pages.at(-1)!.width,
    "Change the title of 100 pages": () => {
      const pdf = loadPdf(report());

      pdf.info.title = TITLE;

      return savePdf(pdf);
    },
    "Merge 10 files of 10 pages": () => savePdf(mergePdfs(chapters())),
    "Fill in and flatten 100 fields": () => {
      const pdf = loadPdf(form());

      fillForm(pdf, Object.fromEntries(FIELDS.map(({ name, value }) => [name, value])));
      flattenPdf(pdf);

      return savePdf(pdf);
    },
    "Read the text of 20 pages": () =>
      loadPdf(article())
        .pages.map(page => readText(page).text)
        .join("\n"),
    "Find a word on 20 pages": () => findText(loadPdf(article()), WORD).length,
  }),
};
