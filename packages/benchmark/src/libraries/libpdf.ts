import { PDF, rgb } from "@libpdf/core";

import {
  CELLS,
  FIELDS,
  type Library,
  LINE,
  PAGES,
  PASSWORD,
  PICTURE,
  TEXT,
  TITLE,
  WORD,
} from "./tasks";

const HEIGHT = 841.89;

export const libpdf: Library = {
  name: "LibPDF",
  tasks: ({ font, picture, report, article, secret, chapters, form }) => ({
    "Create a file with one line": () => {
      const pdf = PDF.create();

      pdf
        .addPage({ size: "a4" })
        .drawText(LINE, { x: TEXT.x, y: HEIGHT - TEXT.y - 12, font: "Helvetica" });

      return pdf.save();
    },
    "Write 10 pages with a font": () => {
      const pdf = PDF.create();
      const embedded = pdf.embedFont(font());

      for (const text of PAGES.slice(0, 10)) {
        pdf.addPage({ size: "a4" }).drawText(text, {
          x: TEXT.x,
          y: HEIGHT - TEXT.y - TEXT.size,
          size: TEXT.size,
          maxWidth: TEXT.width,
          lineHeight: TEXT.lineHeight,
          font: embedded,
        });
      }

      // The others leave out letters that nobody uses as well
      return pdf.save({ subsetFonts: true });
    },
    "Draw a table of 1000 cells": () => {
      const pdf = PDF.create();
      const page = pdf.addPage({ size: "a4" });

      for (const { text, x, y, width, height } of CELLS) {
        const bottom = HEIGHT - y - height;

        page.drawRectangle({
          ...{ x, y: bottom, width, height },
          ...{ borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 1 },
        });
        page.drawText(text, { x: x + 2, y: bottom + 5, size: 8, font: "Helvetica" });
      }

      return pdf.save();
    },
    "Draw a PNG of 512 × 512": () => {
      const pdf = PDF.create();
      const image = pdf.embedPng(picture());

      pdf
        .addPage({ size: "a4" })
        .drawImage(image, { ...PICTURE, y: HEIGHT - PICTURE.y - PICTURE.height });

      return pdf.save();
    },
    "Open 100 pages": async () => (await PDF.load(report())).getPage(99)!.width,
    "Open 10 pages with a password": async () =>
      (await PDF.load(secret(), { credentials: PASSWORD })).getPage(9)!.width,
    "Change the title of 100 pages": async () => {
      const pdf = await PDF.load(report());

      pdf.setTitle(TITLE);

      return pdf.save();
    },
    "Merge 10 files of 10 pages": async () => (await PDF.merge(chapters())).save(),
    "Fill in and flatten 100 fields": async () => {
      const pdf = await PDF.load(form());
      const fields = pdf.getForm()!;

      fields.fill(Object.fromEntries(FIELDS.map(({ name, value }) => [name, value])));
      fields.flatten();

      return pdf.save();
    },
    "Read the text of 20 pages": async () => {
      const pdf = await PDF.load(article());

      return pdf
        .extractText()
        .map(({ text }) => text)
        .join("\n");
    },
    "Find a word on 20 pages": async () => (await PDF.load(article())).findText(WORD).length,
  }),
};
