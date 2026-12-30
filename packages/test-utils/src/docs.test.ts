/** Runs every example of the documentation and of the comments, so that none of them can go out of date. */

import { harfbuzz } from "@kradat/plugin-harfbuzz";
import { thaiBreak } from "@kradat/plugin-thai-break";
import { describe, it } from "bun:test";
import * as kradat from "kradat";
import {
  addCheckbox,
  addDropdown,
  addLink,
  addMarkup,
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

const p12File = readFileSync("packages/kradat/fixtures/signatures/rsa.p12");
const authoritiesFile = readFileSync("packages/kradat/fixtures/signatures/ca.pem");
const signer = await kradat.loadP12(p12File, "secret");

/** Kradat, except for what needs something that tests do not have. */
const k = {
  ...kradat,
  // Examples have servers on the internet
  sign: (pdf: kradat.PdfDocument, by: kradat.Signer, options: kradat.SignOptions = {}) =>
    kradat.sign(pdf, by, { ...options, timestamp: undefined, level: undefined }),
  timestampPdf: (pdf: kradat.PdfDocument) => savePdf(pdf),
  extendSignatures: (file: Uint8Array) => file,
  loadP12: (file: Uint8Array) => kradat.loadP12(file, "secret"),
  // As if the certificates were for the keys of the examples
  createSigner: () => kradat.loadP12(p12File, "secret"),
  parseCertificates: () => signer.certificates,
  // The file is read, but it has only a few letters, and the examples need more
  decompressWoff2: (file: Uint8Array) => kradat.decompressWoff2(file) && fontFile,
};

/** Signed by two people, with changes in between. */
const contractFile = await (async () => {
  const pdf = loadPdf(makeForm());

  await kradat.sign(pdf, signer);
  fillForm(pdf, { agree: true });

  return kradat.sign(pdf, signer);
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

  const first = addPage(other);

  drawText(first, { text: "Water bill INV-001", x: 40, y: 40 });
  // As if somebody had checked what to take out
  addMarkup(first, { x: 40, y: 40, width: 50, height: 12 }, { contents: "Remove this" });
  addPage(other);
  addPage(other);

  const file = savePdf(other);

  protectPdf(other, { userPassword: "secret" });

  return {
    // Only like this, so that all examples have the same way to import it
    k,
    harfbuzz,
    thaiBreak,
    cloud: { sign: (data: Uint8Array<ArrayBuffer>) => signer.sign(data) },
    p12File,
    certificateFile: authoritiesFile,
    authoritiesFile,
    svgFile: "<svg><text>Total</text></svg>",
    woff2File: readFileSync("packages/kradat/fixtures/woff2/outlines.woff2"),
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

/** What the examples in comments take for granted. They are too short to make it. */
function samplesForComments(): Record<string, unknown> {
  const given = samples();
  const pdf = loadPdf(given.file as Uint8Array);
  const [page] = pdf.pages;

  addPage(pdf);
  addTextField(pdf, { name: "name", page, x: 40, y: 100, width: 200, height: 20 });

  return {
    ...given,
    pdf,
    page,
    other: loadPdf(given.file as Uint8Array),
    cover: page,
    match: kradat.findText(page, "INV-001")[0],
    link: addLink(page, { area: { x: 0, y: 0, width: 9, height: 9 }, target: { page } }),
    bookmark: kradat.addBookmark(pdf, "One"),
    layer: kradat.addLayer(pdf, "Prices"),
    fdfFile: bytesOf(
      "1 0 obj<</FDF<</Fields[<</T(name)/V(Mali)>>]>>>>endobj trailer<</Root 1 0 R>>",
    ),
    xmlFile: bytesOf("<Invoice/>"),
  };
}

/** Run an example as if it were the program of somebody. */
async function run(code: string, given: Record<string, unknown>): Promise<void> {
  const body = `"use strict"; return (async () => { ${code} })()`;

  // The examples are ours, and are not files that could be imported
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  await new Function(...Object.keys(given), body)(...Object.values(given));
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

        await run(runnable, given);

        // As if a page had sent files to the example of a worker, and somebody had clicked
        (given.self as WorkerSelf).onmessage?.({ data: [given.file, given.otherFile] });
        await (given.canvas as SampleCanvas).onclick?.({ offsetX: 60, offsetY: 60 });
      });
    }
  });
}

// Nobody ran these. One set a property that is only for reading, and others called functions without `k`
for (const folder of readdirSync("packages")) {
  const source = join("packages", folder, "src");
  const comments = readdirSync(source, { recursive: true, encoding: "utf8" })
    .filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .flatMap(file => [
      ...readFileSync(join(source, file), "utf8")
        .replaceAll("\r\n", "\n")
        .matchAll(/^ \* @example\n((?: \*(?! @|\/).*\n)+)/gm),
    ]);

  if (comments.length === 0) {
    continue;
  }

  describe(`the comments of ${folder}`, () => {
    for (const [, lines] of comments) {
      const code = lines.replaceAll(/^ \* ?/gm, "").trim();

      it(code.split("\n", 1)[0], () => run(code, samplesForComments()));
    }
  });
}
