/** Runs every example of the documentation, so that none of them can go out of date. */

import { harfbuzz } from "@kradat/plugin-harfbuzz";
import { thaiBreak } from "@kradat/plugin-thai-break";
import * as signing from "@kradat/sign";
import { verifyStandards } from "@kradat/standards";
import { drawSvg, loadSvg } from "@kradat/svg";
import * as variableFonts from "@kradat/variable-fonts";
import { readWoff2 } from "@kradat/woff2";
import { describe, it } from "bun:test";
import * as kradat from "kradat";
import {
  addCheckbox,
  addDropdown,
  addPage,
  addRadioGroup,
  addTextField,
  createPdf,
  drawText,
  fillForm,
  loadFont,
  loadPdf,
  protectPdf,
  savePdf,
} from "kradat";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { type GlyphSource, joinTables, makeTrueType, trueTypeTables } from "./make-font";
import { makePng } from "./make-image";
import { bytesOf } from "./make-pdf";
import { makeFvar } from "./make-variable-font";

const files = [
  "README.md",
  "packages/plugin-harfbuzz/README.md",
  "packages/plugin-thai-break/README.md",
  "packages/sign/README.md",
  "packages/standards/README.md",
  "packages/svg/README.md",
  "packages/variable-fonts/README.md",
  "packages/woff2/README.md",
  ...readdirSync("docs")
    .filter(file => file.endsWith(".md"))
    .map(file => join("docs", file)),
];
const docs = files.map(file => ({ file, text: readFileSync(file, "utf8") }));

const chars = [...new Set(docs.map(({ text }) => text).join("") + "… มะลิ ใจดี")].filter(
  char => char > " ",
);
const box: [number, number, number, number] = [0, 0, 400, 500];
const glyphs: GlyphSource[] = [
  { width: 500 },
  { chars: " ", width: 300 },
  // PDF/A wants to see something for each letter
  ...chars.map(char => ({
    chars: char,
    width: /\p{M}/u.test(char) ? 0 : 500,
    box,
  })),
];
const fontFile = makeTrueType(glyphs);

/** A font with a weight from 100 to 900 */
const variableFontFile = joinTables({
  ...trueTypeTables(glyphs),
  fvar: makeFvar([{ tag: "wght", min: 100, usual: 400, max: 900 }]),
});

/** A document with a form that is not filled in. */
function makeForm(): Uint8Array {
  const pdf = createPdf();
  const place = { page: addPage(pdf), x: 40, y: 40, width: 200, height: 20 };

  addTextField(pdf, { name: "customer.name", ...place });
  addDropdown(pdf, { name: "customer.type", ...place, options: ["Person", "Company"] });
  addCheckbox(pdf, { name: "agree", ...place });
  addRadioGroup(pdf, {
    name: "delivery",
    options: [
      { ...place, value: "post" },
      { ...place, value: "pickup" },
    ],
  });

  return savePdf(pdf);
}

const sentForm = bytesOf(
  "%FDF-1.2\n1 0 obj<</FDF<</Fields[<</T(customer.name)/V(Mali)>><</T(agree)/V/Yes>>]>>>>endobj\n" +
    "trailer<</Root 1 0 R>>",
);

const p12File = readFileSync("packages/sign/fixtures/rsa.p12");

/** What the examples of signing take for granted. */
const signingSamples = {
  ...signing,
  // Examples have servers on the internet, which tests should not need
  sign: (pdf: kradat.PdfDocument, by: signing.Signer, options: signing.SignOptions = {}) =>
    signing.sign(pdf, by, { ...options, timestamp: undefined, level: undefined }),
  addTimestamp: (pdf: kradat.PdfDocument) => savePdf(pdf),
  extendSignatures: (file: Uint8Array) => file,
  readP12: (file: Uint8Array) => signing.readP12(file, "secret"),
  // As if the certificates were for the keys of the examples
  createSigner: () => signing.readP12(p12File, "secret"),
  readCertificates: () => certificates,
  cloud: { sign: (data: Uint8Array<ArrayBuffer>) => signer.sign(data) },
  p12File,
  certificateFile: readFileSync("packages/sign/fixtures/ca.pem"),
  authoritiesFile: readFileSync("packages/sign/fixtures/ca.pem"),
};

const signer = await signing.readP12(p12File, "secret");
const { certificates } = signer;

/** Signed by two people, with changes in between. */
const contractFile = await (async () => {
  const pdf = loadPdf(makeForm());

  await signing.sign(pdf, signer);
  fillForm(pdf, { agree: true });

  return signing.sign(pdf, signer);
})();

const logo = makePng({
  width: 1,
  height: 1,
  bits: 8,
  type: 0,
  data: deflateSync(Uint8Array.of(0, 128)),
});

/** What a worker sees of its own thread. Its answer has to be a document. */
class WorkerSelf {
  onmessage: ((event: { data: unknown }) => void) | undefined;

  postMessage(bytes: Uint8Array): void {
    loadPdf(bytes);
  }
}

/** Not a thread, because Node.js has no `Worker` like that of browsers. Sends the first file back. */
class SampleWorker {
  onmessage: ((event: { data: unknown }) => void) | undefined;

  postMessage([file]: Uint8Array[]): void {
    this.onmessage?.({ data: file });
  }
}

interface SampleCanvas {
  onclick?: (event: { offsetX: number; offsetY: number }) => Promise<void>;
}

class SampleOffscreenCanvas {
  getContext = () => ({ drawImage: () => undefined });
  convertToBlob = async () => new Blob([logo.slice()]);
}

/** What the examples use of PDF.js. It gets a document that can be read, and never draws */
const pdfjs = {
  GlobalWorkerOptions: {},
  getDocument: ({ data }: { data: Uint8Array }) => {
    const { pages } = loadPdf(data);
    const getPage = async (number: number) => ({
      getViewport: () => pages[number - 1],
      render: () => ({ promise: Promise.resolve() }),
    });

    return { promise: Promise.resolve({ getPage }) };
  },
};

/** What the examples take for granted. */
function samples(): Record<string, unknown> {
  const pdf = createPdf();
  const page = addPage(pdf);

  drawText(page, { text: "Water bill INV-001", x: 40, y: 40 });

  const other = createPdf();

  drawText(addPage(other), { text: "Water bill INV-001", x: 40, y: 40 });
  addPage(other);
  addPage(other);

  const file = savePdf(other);

  protectPdf(other, { userPassword: "secret" });

  return {
    // Only like this, so that all examples have the same way to import it
    k: kradat,
    harfbuzz,
    thaiBreak,
    verifyStandards,
    ...signingSamples,
    drawSvg,
    loadSvg,
    svgFile: "<svg><text>Total</text></svg>",
    // The file is read, but it has only a few letters, and the examples need more
    readWoff2: (file: Uint8Array) => readWoff2(file) && fontFile,
    woff2File: readFileSync("packages/woff2/fixtures/outlines.woff2"),
    ...variableFonts,
    pdf,
    page,
    file,
    otherFile: file,
    protectedFile: savePdf(other),
    formFile: makeForm(),
    contractFile,
    fontFile,
    variableFontFile,
    font: loadFont(fontFile),
    japaneseFont: loadFont(fontFile),
    logo,
    flowers: logo,
    // What a server gets from a button in a form
    request: { arrayBuffer: async () => sentForm.buffer },
    longText: "ค่าน้ำ and more ".repeat(100),
    rows: [
      ["Drinking water", 12, "54.00"],
      ["Cups", 200, "8.00"],
    ],
    manyRows: Array.from({ length: 100 }, (_, i) => [`Item ${i}`, "1", "9.00"]),
    // As if the files were there, and without writing any
    readFileSync: (name: string) => (name.endsWith(".pdf") ? file : logo),
    writeFileSync: () => undefined,
    console: { log: () => undefined, warn: () => undefined },
    document: {
      createElement: () => ({ click: () => undefined }),
      body: { append: () => undefined },
    },
    canvas: {},
    // Browsers make a PNG file of the picture. Bun and Node.js do not have that
    createImageBitmap: async () => ({ width: 1, height: 1 }),
    OffscreenCanvas: SampleOffscreenCanvas,
    webpFile: new Blob([]),
    scale: 1.5,
    show: async () => undefined,
    ...pdfjs,
    self: new WorkerSelf(),
    Worker: SampleWorker,
  };
}

for (const { file, text } of docs) {
  const examples = [...text.matchAll(/^```ts(?: [^\n]*)?\n(.*?)^```/gms)];

  if (examples.length === 0) {
    continue;
  }

  describe(file.replaceAll("\\", "/"), () => {
    for (const [, code] of examples) {
      it(code.trim().split("\n", 1)[0], async () => {
        const given = samples();
        // In a block of its own, an example can use the same names
        const runnable = code
          .replace(/^import [^;]* from "(?:kradat|@kradat\/.*|node:fs|pdfjs-dist)";$/gm, "")
          .replaceAll("import.meta.url", '"file:///app.ts"');
        const body = `"use strict"; return (async () => { ${runnable} })()`;

        // The examples are ours, and are not files that could be imported
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        await new Function(...Object.keys(given), body)(...Object.values(given));

        // As if a page had sent files to the example of a worker, and somebody had clicked
        (given.self as WorkerSelf).onmessage?.({ data: [given.file, given.otherFile] });
        await (given.canvas as SampleCanvas).onclick?.({ offsetX: 60, offsetY: 60 });
      });
    }
  });
}
