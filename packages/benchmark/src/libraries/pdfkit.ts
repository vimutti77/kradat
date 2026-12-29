import PDFDocument, { registerStdFonts } from "pdfkit";
import Helvetica from "pdfkit/standard-fonts/Helvetica";

import { CELLS, FIELDS, type Library, LINE, PAGES, PASSWORD, PICTURE, TEXT } from "./tasks";

// In browsers it does not have them by itself
registerStdFonts(Helvetica);

export const pdfkit: Library = {
  name: "PDFKit",
  tasks: ({ font, picture }) => ({
    "Create a file with one line": () => make(pdf => pdf.addPage().text(LINE, TEXT.x, TEXT.y)),
    "Write 10 pages with a font": () => writePages(PAGES.slice(0, 10), font()),
    "Draw a table of 1000 cells": () =>
      make(pdf => {
        pdf.addPage().fontSize(8);

        for (const { text, x, y, width, height } of CELLS) {
          pdf.rect(x, y, width, height).stroke("#999");
          pdf.text(text, x + 2, y + 2, { lineBreak: false });
        }
      }),
    "Draw a PNG of 512 × 512": () =>
      make(pdf => {
        const { x, y, ...size } = PICTURE;

        pdf.addPage().image(picture(), x, y, size);
      }),
  }),
};

export const writePages = (
  pages: readonly string[],
  font: Uint8Array,
  options?: PDFKit.Options,
): Promise<Uint8Array> =>
  make(pdf => {
    pdf.font(font).fontSize(TEXT.size);

    for (const text of pages) {
      pdf.addPage().text(text, TEXT.x, TEXT.y, { width: TEXT.width });
    }
  }, options);

/** With AES-256 */
export const writeSecret = (pages: readonly string[], font: Uint8Array): Promise<Uint8Array> =>
  writePages(pages, font, { userPassword: PASSWORD, pdfVersion: "1.7ext3" });

export const makeForm = (): Promise<Uint8Array> =>
  make(pdf => {
    pdf.addPage().font("Helvetica").initForm();

    for (const { name, x, y, width, height } of FIELDS) {
      pdf.formText(name, x, y, width, height);
    }
  });

function make(draw: (pdf: PDFDocument) => void, options?: PDFKit.Options): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: "A4", margin: 40, autoFirstPage: false, ...options });
    const parts: Uint8Array[] = [];

    pdf.on("data", part => parts.push(part));
    pdf.on("error", reject);
    pdf.on("end", () => {
      const bytes = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
      let at = 0;

      for (const part of parts) {
        bytes.set(part, at);
        at += part.length;
      }

      resolve(bytes);
    });

    draw(pdf);
    pdf.end();
  });
}
