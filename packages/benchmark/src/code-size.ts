/** How much code of each library an app in a browser has. */

import { gzipSync } from "node:zlib";

/** What an app needs to write with a font file. PDF.js does not write, but shows and reads files */
const ENTRIES: Record<string, string> = {
  Kradat: `export { addPage, createPdf, drawText, loadFont, savePdf } from "kradat";`,
  LibPDF: `export { PDF } from "@libpdf/core";`,
  "pdf-lib": `
    export { PDFDocument } from "pdf-lib";
    export { default } from "@pdf-lib/fontkit";`,
  "@cantoo/pdf-lib": `
    export { PDFDocument } from "@cantoo/pdf-lib";
    export { default } from "@cantoo/fontkit";`,
  PDFKit: `export { default } from "pdfkit";`,
  jsPDF: `export { jsPDF } from "jspdf";`,
  "PDF.js": `
    export { getDocument } from "pdfjs-dist";
    export * from "pdfjs-dist/build/pdf.worker.mjs";`,
};

/** jsPDF loads these later, and only for HTML and SVG files */
const LATER = ["canvg", "dompurify", "html2canvas"];

export interface CodeSize {
  /** In bytes, as a bundler for production makes it */
  all: number;
  /** As most servers send it */
  compressed: number;
}

export async function codeSizeOf(library: string): Promise<CodeSize> {
  const entry = `${import.meta.dir}/code-size-entry.ts`;
  const { outputs } = await Bun.build({
    entrypoints: [entry],
    // Only in memory
    files: { [entry]: ENTRIES[library] },
    target: "browser",
    minify: true,
    external: LATER,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const code = new Uint8Array(await outputs[0].arrayBuffer());

  return { all: code.length, compressed: gzipSync(code, { level: 9 }).length };
}
