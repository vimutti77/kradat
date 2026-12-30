/** How much code of each library an app in a browser has. */

import { join } from "node:path";
import { gzipSync } from "node:zlib";

interface Entry {
  /** What an app needs to write with a font file. PDF.js does not write, but shows and reads files */
  writing: string;
  /** All that the library has */
  all: string;
}

const ENTRIES: Record<string, Entry> = {
  Kradat: {
    writing: `export { addPage, createPdf, drawText, loadFont, savePdf } from "kradat";`,
    all: `export * from "kradat";`,
  },
  LibPDF: {
    writing: `export { PDF } from "@libpdf/core";`,
    all: `export * from "@libpdf/core";`,
  },
  "pdf-lib": {
    writing: `
      export { PDFDocument } from "pdf-lib";
      export { default } from "@pdf-lib/fontkit";`,
    all: `
      export * from "pdf-lib";
      export { default } from "@pdf-lib/fontkit";`,
  },
  "@cantoo/pdf-lib": {
    writing: `
      export { PDFDocument } from "@cantoo/pdf-lib";
      export { default } from "@cantoo/fontkit";`,
    all: `
      export * from "@cantoo/pdf-lib";
      export { default } from "@cantoo/fontkit";`,
  },
  PDFKit: {
    writing: `export { default } from "pdfkit";`,
    all: `export { default } from "pdfkit";`,
  },
  jsPDF: {
    writing: `export { jsPDF } from "jspdf";`,
    all: `export * from "jspdf";`,
  },
  "PDF.js": {
    writing: `
      export { getDocument } from "pdfjs-dist";
      export * from "pdfjs-dist/build/pdf.worker.mjs";`,
    all: `
      export * from "pdfjs-dist";
      export * from "pdfjs-dist/build/pdf.worker.mjs";`,
  },
};

/** jsPDF loads these later, and only for HTML and SVG files */
const LATER = ["canvg", "dompurify", "html2canvas"];

export interface CodeSize {
  /** In bytes, as a bundler for production makes it */
  all: number;
  /** As most servers send it */
  compressed: number;
  /** The same for an app that uses all that the library has. What is not smaller than this cannot be left out */
  everything: number;
}

/** Kradat as it is published: in one file, of which bundlers know less than of the sources. */
const kradat = async (): Promise<string> => {
  const { outputs } = await Bun.build({
    entrypoints: [join(import.meta.dir, "../../kradat/src/index.ts")],
    target: "browser",
    define: { "process.env.NODE_ENV": "process.env.NODE_ENV" },
  });

  return outputs[0].text();
};

let published: Promise<string> | undefined;

async function bundle(library: string, code: string): Promise<Uint8Array> {
  const file = (name: string): string => `${import.meta.dir}/${name}`;
  const isKradat = library === "Kradat";
  const { outputs } = await Bun.build({
    entrypoints: [file("code-size-entry.ts")],
    // Only in memory
    files: {
      [file("code-size-entry.ts")]: code.replace('"kradat"', '"./code-size-kradat.js"'),
      ...(isKradat ? { [file("code-size-kradat.js")]: await (published ??= kradat()) } : {}),
    },
    target: "browser",
    minify: true,
    external: LATER,
    define: { "process.env.NODE_ENV": '"production"' },
  });

  return new Uint8Array(await outputs[0].arrayBuffer());
}

export async function codeSizeOf(library: string): Promise<CodeSize> {
  const { writing, all } = ENTRIES[library];
  const [code, everything] = await Promise.all([bundle(library, writing), bundle(library, all)]);
  const sizeOf = (code: Uint8Array): number => gzipSync(code, { level: 9 }).length;

  return { all: code.length, compressed: sizeOf(code), everything: sizeOf(everything) };
}
