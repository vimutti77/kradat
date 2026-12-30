/** With --against, the code of an older commit runs this as well. So it uses only the public API. */

import { harfbuzz } from "@kradat/plugin-harfbuzz";
import * as library from "kradat";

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

// An older commit does not have all of what the types say
const { ...known } = library as any;
/** Commits from before 0.2.0 have methods instead */
const {
  addPage,
  createPdf,
  drawImage,
  drawRectangle,
  drawText,
  extractText,
  fillForm,
  findText,
  flattenPdf,
  loadFont,
  loadPdf,
  mergePdfs,
  savePdf,
  updateInfo,
} = {
  addPage: (pdf: any) => pdf.addPage(),
  createPdf: (options: any) => known.PdfDocument.create(options),
  drawImage: (page: any, { image, ...place }: any, options: any) =>
    page.drawImage(image, { ...place, ...options }),
  drawRectangle: (page: any, box: any, options: any) => page.drawRectangle({ ...box, ...options }),
  drawText: (page: any, { text, ...place }: any, options: any) =>
    page.drawText(text, { ...place, ...options }),
  // It was `readText()` in 0.2 and 0.3
  extractText: (page: any) => (known.readText ? known.readText(page) : page.readText()),
  fillForm: (pdf: any, values: any) => pdf.form.fill(values),
  findText: (pdf: any, word: any) => pdf.find(word),
  flattenPdf: (pdf: any) => pdf.flatten(),
  loadFont: (file: any) => known.Font.load(file),
  loadPdf: (file: any, options: any) => known.PdfDocument.load(file, options),
  mergePdfs: (files: any) => known.PdfDocument.merge(files),
  savePdf: (pdf: any) => pdf.save(),
  // It was `pdf.info.title = …` until 0.4
  updateInfo: (pdf: any, changes: any) => Object.assign(pdf.info, changes),
  ...known,
} as typeof library;
const { x, y, width: textWidth, lineHeight } = TEXT;
const { width, height, ...AT } = PICTURE;
const SIZE = { width, height };
const plugins = [await harfbuzz()];
const small = { fontSize: 1 };
/** It was `size` in 0.3 and before, where `fontSize` does nothing */
const hasFontSize = drawText(addPage(createPdf()), { text: LINE, x, y }, small).height < 5;
const sizeOf = (points: number): { fontSize?: number } =>
  hasFontSize ? { fontSize: points } : ({ size: points } as object);

/** From the bytes of the font on, as in an app that makes one file. */
function write(pages: readonly string[], fontFile: Uint8Array): Uint8Array {
  // Boxes and warnings would be measured instead of letters
  const pdf = createPdf({
    plugins,
    onError: error => {
      throw error;
    },
  });
  const options = {
    ...sizeOf(TEXT.size),
    width: textWidth,
    lineHeight: lineHeight / TEXT.size,
    font: loadFont(fontFile),
  };

  for (const text of pages) {
    drawText(addPage(pdf), { text, x, y }, options);
  }

  return savePdf(pdf);
}

const tenOf = (text: string): string[] => Array.from({ length: 10 }, () => text);

export const kradat: Library = {
  name: "Kradat",
  tasks: ({ font, letters, picture, report, article, secret, chapters, form }) => ({
    "Create a file with one line": () => {
      const pdf = createPdf();

      drawText(addPage(pdf), { text: LINE, x, y });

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
        drawRectangle(page, cell, { stroke: "#999" });
        drawText(page, { text, x: cell.x + 2, y: cell.y + 2 }, sizeOf(8));
      }

      return savePdf(pdf);
    },
    "Draw a PNG of 512 × 512": () => {
      const pdf = createPdf();

      drawImage(addPage(pdf), { image: picture(), ...AT }, SIZE);

      return savePdf(pdf);
    },
    "Open 100 pages": () => loadPdf(report()).pages.at(-1)!.width,
    "Open 10 pages with a password": () =>
      loadPdf(secret(), { password: PASSWORD }).pages.at(-1)!.width,
    "Change the title of 100 pages": () => {
      const pdf = loadPdf(report());

      updateInfo(pdf, { title: TITLE });

      return savePdf(pdf);
    },
    "Merge 10 files of 10 pages": () => savePdf(mergePdfs(chapters())),
    "Merge 50 forms of 100 fields": () => savePdf(mergePdfs(Array.from({ length: 50 }, form))),
    "Fill in and flatten 100 fields": () => {
      const pdf = loadPdf(form());

      fillForm(pdf, Object.fromEntries(FIELDS.map(({ name, value }) => [name, value])));
      flattenPdf(pdf);

      return savePdf(pdf);
    },
    "Read the text of 20 pages": () =>
      loadPdf(article())
        .pages.map(page => extractText(page).text)
        .join("\n"),
    "Find a word on 20 pages": () => findText(loadPdf(article()), WORD).length,
  }),
};
