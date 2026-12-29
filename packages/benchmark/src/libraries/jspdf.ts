import { jsPDF } from "jspdf";

import { CELLS, type Library, LINE, PAGES, PICTURE, TEXT } from "./tasks";

// The others compress as well
const create = () => new jsPDF({ unit: "pt", format: "a4", compress: true });
const save = (pdf: jsPDF) => new Uint8Array(pdf.output("arraybuffer"));

export const jspdf: Library = {
  name: "jsPDF",
  tasks: ({ font, picture }) => ({
    "Create a file with one line": () => save(create().text(LINE, TEXT.x, TEXT.y + 12)),
    "Write 10 pages with a font": () => {
      const pdf = create();
      let file = "";

      // It takes fonts only as a string with a letter for each byte, or as Base64
      for (const byte of font()) {
        file += String.fromCharCode(byte);
      }

      pdf.addFileToVFS("font.ttf", file);
      pdf.addFont("font.ttf", "Liberation", "normal");

      for (const [i, text] of PAGES.slice(0, 10).entries()) {
        if (i > 0) {
          pdf.addPage();
        }

        pdf.setFont("Liberation").setFontSize(TEXT.size);
        pdf.text(pdf.splitTextToSize(text, TEXT.width), TEXT.x, TEXT.y + TEXT.size);
      }

      return save(pdf);
    },
    "Draw a table of 1000 cells": () => {
      const pdf = create().setFontSize(8).setDrawColor("#999999");

      for (const { text, x, y, width, height } of CELLS) {
        pdf.rect(x, y, width, height).text(text, x + 2, y + 10);
      }

      return save(pdf);
    },
    "Draw a PNG of 512 × 512": () => {
      const { x, y, width, height } = PICTURE;

      return save(create().addImage(picture(), "PNG", x, y, width, height));
    },
  }),
};
