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

const { Font, PdfDocument } = library;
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
  const pdf = PdfDocument.create({
    plugins,
    onError: error => {
      throw error;
    },
  });
  const options = { ...PLACE, lineHeight: lineHeight / TEXT.size, font: Font.load(fontFile) };

  for (const text of pages) {
    pdf.addPage().drawText(text, options);
  }

  return pdf.save();
}

const tenOf = (text: string): string[] => Array.from({ length: 10 }, () => text);

export const kradat: Library = {
  name: "Kradat",
  tasks: ({ font, letters, picture, report, article, secret, chapters, form }) => ({
    "Create a file with one line": () => {
      const pdf = PdfDocument.create();

      pdf.addPage().drawText(LINE, { x: TEXT.x, y: TEXT.y });

      return pdf.save();
    },
    "Write 10 pages with a font": () => write(PAGES.slice(0, 10), font()),
    "Write 10 pages of Thai": () => write(tenOf(THAI), letters()),
    "Write 10 pages of Hebrew": () => write(tenOf(HEBREW), letters()),
    "Write 10 pages of Arabic": () => write(tenOf(ARABIC), letters()),
    "Draw a table of 1000 cells": () => {
      const pdf = PdfDocument.create();
      const page = pdf.addPage();

      for (const { text, ...cell } of CELLS) {
        page.drawRectangle({ ...cell, stroke: "#999" });
        page.drawText(text, { x: cell.x + 2, y: cell.y + 2, size: 8 });
      }

      return pdf.save();
    },
    "Draw a PNG of 512 × 512": () => {
      const pdf = PdfDocument.create();

      pdf.addPage().drawImage(picture(), PICTURE);

      return pdf.save();
    },
    "Open 100 pages": () => PdfDocument.load(report()).pages.at(-1)!.width,
    "Open 10 pages with a password": () =>
      PdfDocument.load(secret(), { password: PASSWORD }).pages.at(-1)!.width,
    "Change the title of 100 pages": () => {
      const pdf = PdfDocument.load(report());

      pdf.info.title = TITLE;

      return pdf.save();
    },
    "Merge 10 files of 10 pages": () => PdfDocument.merge(chapters()).save(),
    "Fill in and flatten 100 fields": () => {
      const pdf = PdfDocument.load(form());

      pdf.form.fill(Object.fromEntries(FIELDS.map(({ name, value }) => [name, value])));
      pdf.flatten();

      return pdf.save();
    },
    "Read the text of 20 pages": () =>
      PdfDocument.load(article())
        .pages.map(page => readText(page).text)
        .join("\n"),
    "Find a word on 20 pages": () => findText(PdfDocument.load(article()), WORD).length,
  }),
};
