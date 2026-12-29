/** PDF.js shows files and reads them, but does not write any. */

import { getDocument, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import * as worker from "pdfjs-dist/legacy/build/pdf.worker.mjs";

import { type Library, PASSWORD } from "./tasks";

// Without it, browsers would do the work in another thread, and Bun and Node.js would not
Object.assign(globalThis, { pdfjsWorker: worker });

export const openWithPdfjs = (data: Uint8Array, password?: string): Promise<PDFDocumentProxy> =>
  getDocument({ data, password, verbosity: 0 }).promise;

async function widthOfLast(file: Uint8Array, password?: string): Promise<number> {
  const pdf = await openWithPdfjs(file, password);
  const [left, , right] = (await pdf.getPage(pdf.numPages)).view;

  await pdf.loadingTask.destroy();

  return right - left;
}

export const pdfjs: Library = {
  name: "PDF.js",
  tasks: ({ report, article, secret }) => ({
    "Open 100 pages": () => widthOfLast(report()),
    "Open 10 pages with a password": () => widthOfLast(secret(), PASSWORD),
    "Read the text of 20 pages": async () => {
      const pdf = await openWithPdfjs(article());
      const pages: string[] = [];

      for (let i = 1; i <= pdf.numPages; i++) {
        pages.push(await textOf(pdf, i));
      }

      await pdf.loadingTask.destroy();

      return pages.join("\n");
    },
  }),
};

/** @param number Counted from 1 */
export async function textOf(pdf: PDFDocumentProxy, number: number): Promise<string> {
  const page = await pdf.getPage(number);
  const { items } = await page.getTextContent();

  return items.map(item => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join("");
}
