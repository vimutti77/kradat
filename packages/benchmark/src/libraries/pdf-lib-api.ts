/** What pdf-lib does, and the fork of it that is still worked on. Both have the same API. */

import type fontkitType from "@pdf-lib/fontkit";
import type * as PdfLib from "pdf-lib";

import { CELLS, FIELDS, type Library, LINE, PAGES, PICTURE, TEXT, TITLE } from "./tasks";

const HEIGHT = 841.89;
const SIZE: [number, number] = [595.28, HEIGHT];
/** By default, it stops for the event loop after every 50 objects, which only takes time here */
const SAVE = { objectsPerTick: Infinity };

export function libraryOf(name: string, lib: typeof PdfLib, fontkit: typeof fontkitType): Library {
  const { PDFDocument, StandardFonts, rgb } = lib;
  const LOAD = { parseSpeed: lib.ParseSpeeds.Fastest };

  return {
    name,
    tasks: ({ font, picture, report, chapters, form }) => ({
      "Create a file with one line": async () => {
        const pdf = await PDFDocument.create();
        const helvetica = await pdf.embedFont(StandardFonts.Helvetica);

        pdf
          .addPage(SIZE)
          .drawText(LINE, { x: TEXT.x, y: HEIGHT - TEXT.y - 12, size: 12, font: helvetica });

        return pdf.save(SAVE);
      },
      "Write 10 pages with a font": async () => {
        const pdf = await PDFDocument.create();

        pdf.registerFontkit(fontkit);

        const embedded = await pdf.embedFont(font(), { subset: true });

        for (const text of PAGES.slice(0, 10)) {
          pdf.addPage(SIZE).drawText(text, {
            x: TEXT.x,
            y: HEIGHT - TEXT.y - TEXT.size,
            size: TEXT.size,
            maxWidth: TEXT.width,
            lineHeight: TEXT.lineHeight,
            font: embedded,
          });
        }

        return pdf.save(SAVE);
      },
      "Draw a table of 1000 cells": async () => {
        const pdf = await PDFDocument.create();
        const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
        const page = pdf.addPage(SIZE);

        for (const { text, x, y, width, height } of CELLS) {
          const bottom = HEIGHT - y - height;

          page.drawRectangle({
            ...{ x, y: bottom, width, height },
            ...{ borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 1 },
          });
          page.drawText(text, { x: x + 2, y: bottom + 5, size: 8, font: helvetica });
        }

        return pdf.save(SAVE);
      },
      "Draw a PNG of 512 × 512": async () => {
        const pdf = await PDFDocument.create();
        const image = await pdf.embedPng(picture());

        pdf.addPage(SIZE).drawImage(image, { ...PICTURE, y: HEIGHT - PICTURE.y - PICTURE.height });

        return pdf.save(SAVE);
      },
      "Open 100 pages": async () => (await PDFDocument.load(report(), LOAD)).getPage(99).getWidth(),
      "Change the title of 100 pages": async () => {
        const pdf = await PDFDocument.load(report(), LOAD);

        pdf.setTitle(TITLE);

        return pdf.save(SAVE);
      },
      "Merge 10 files of 10 pages": async () => {
        const pdf = await PDFDocument.create();

        for (const file of chapters()) {
          const source = await PDFDocument.load(file, LOAD);

          for (const page of await pdf.copyPages(source, source.getPageIndices())) {
            pdf.addPage(page);
          }
        }

        return pdf.save(SAVE);
      },
      "Fill in and flatten 100 fields": async () => {
        const pdf = await PDFDocument.load(form(), LOAD);
        const fields = pdf.getForm();

        for (const { name, value } of FIELDS) {
          fields.getTextField(name).setText(value);
        }

        fields.flatten();

        return pdf.save(SAVE);
      },
    }),
  };
}
