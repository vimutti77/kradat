/** Runs every example of the documentation and of the comments, so that none of them can go out of date. */

import { harfbuzz } from "@kradat/plugin-harfbuzz";
import { thaiBreak } from "@kradat/plugin-thai-break";
import { webp } from "@kradat/plugin-webp";
import { describe, expect, it } from "bun:test";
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
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { wrongWordsOf } from "../../../scripts/site/writing.ts";
import { type GlyphSource, joinTables, makeTrueType, trueTypeTables } from "./make-font";
import { makePng } from "./make-image";
import { bytesOf } from "./make-pdf";
import { makeFvar } from "./make-variable-font";

const files = [
  "README.md",
  "packages/plugin-harfbuzz/README.md",
  "packages/plugin-thai-break/README.md",
  "packages/plugin-webp/README.md",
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

  await kradat.sign(pdf, signer, { allowedChanges: "forms" });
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
    webp,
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
    webpFile: readFileSync("packages/plugin-webp/fixtures/lossy.webp"),
    avifFile: new Blob([]),
    scale: 1.5,
    show: async () => undefined,
    ...pdfjs,
    self: new WorkerSelf(),
    Worker: SampleWorker,
  };
}

/** The same for TypeScript, together with what the examples in comments take for granted. */
const SAMPLE_TYPES = {
  ...{ pdf: "k.PdfDocument", other: "k.PdfDocument", page: "k.PdfPage", cover: "k.PdfPage" },
  ...{ font: "k.Font", japaneseFont: "k.Font", link: "k.PdfLink", match: "k.TextMatch" },
  ...{ bookmark: "k.PdfBookmark", layer: "k.PdfLayer" },
  ...{
    file: "Uint8Array",
    otherFile: "Uint8Array",
    formFile: "Uint8Array",
    fontFile: "Uint8Array",
  },
  ...{ protectedFile: "Uint8Array", contractFile: "Uint8Array", variableFontFile: "Uint8Array" },
  ...{ p12File: "Uint8Array", certificateFile: "Uint8Array", authoritiesFile: "Uint8Array" },
  ...{ fdfFile: "Uint8Array", xmlFile: "Uint8Array", woff2File: "Uint8Array", svgFile: "string" },
  ...{
    logo: "Uint8Array",
    flowers: "Uint8Array",
    webpFile: "Uint8Array",
    avifFile: "Blob",
    request: "Request",
  },
  ...{ longText: "string", rows: "(string | number)[][]", manyRows: "string[][]" },
  ...{ canvas: "HTMLCanvasElement", scale: "number", show: "() => Promise<void>" },
  ...{ cloud: "{ sign(data: Uint8Array): Promise<Uint8Array> }", getDocument: "any" },
  ...{ GlobalWorkerOptions: "any", readFileSync: "(name: string) => Uint8Array" },
  ...{ writeFileSync: "(name: string, bytes: Uint8Array) => void" },
  harfbuzz: 'typeof import("@kradat/plugin-harfbuzz").harfbuzz',
  thaiBreak: 'typeof import("@kradat/plugin-thai-break").thaiBreak',
  webp: 'typeof import("@kradat/plugin-webp").webp',
};

/** An example as a file that TypeScript can check. */
function toModule(code: string): string {
  const names = Object.entries(SAMPLE_TYPES).map(
    ([name, type]) => `declare const ${name}: ${type};`,
  );

  // In a block of its own, an example can use the same names
  return `import * as k from "kradat";\n${names.join("\n")}\n{\n${withoutImports(code)}\n}\n`;
}

/** What it imports is given to it. */
const withoutImports = (code: string): string =>
  code.replace(/^import [^;]* from "(?:kradat|@kradat\/.*|node:fs|pdfjs-dist)";$/gm, "");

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

/** All examples, by where they are, to check their types together. That is much faster */
const checked = new Map<string, string>();

for (const { file, text } of docs) {
  const examples = [...text.matchAll(/^```ts(?: [^\n]*)?\n(.*?)^```/gms)];

  if (examples.length === 0) {
    continue;
  }

  describe(file.replaceAll("\\", "/"), () => {
    for (const [, code] of examples) {
      checked.set(`${file}-${checked.size}`.replaceAll(/\W+/g, "-"), code);

      it(code.trim().split("\n", 1)[0], async () => {
        const given = samples();
        // In a block of its own, an example can use the same names
        const runnable = withoutImports(code).replaceAll("import.meta.url", '"file:///app.ts"');

        await run(runnable, given);

        // As if a page had sent files to the example of a worker, and somebody had clicked
        (given.self as WorkerSelf).onmessage?.({ data: [given.file, given.otherFile] });
        await (given.canvas as SampleCanvas).onclick?.({ offsetX: 60, offsetY: 60 });
      });
    }
  });
}

// All guides were rewritten once, because each had its own way to say things. AGENTS.md has the rules, and these are the
// ones that a program can check. `bun run site` finds the same words in the comments that the reference shows
describe("the writing", () => {
  for (const { file, text } of docs) {
    if (file.startsWith("docs")) {
      it(`${file.replaceAll("\\", "/")} begins with what it covers`, () => {
        expect(text.replaceAll("\r\n", "\n")).toMatch(/^# .+\n\n[A-Z][^#\n]{40,}/);
      });
    }

    it(`${file.replaceAll("\\", "/")} has none of the words that AGENTS.md replaces`, () => {
      expect(wrongWordsOf(text)).toEqual([]);
    });
  }

  // All texts in the code, because messages are put together from parts. Each of them is on one line
  it("has none of these words in errors and warnings", () => {
    const texts = readdirSync("packages", { recursive: true, encoding: "utf8" })
      .map(file => file.replaceAll("\\", "/"))
      .filter(file => /^(?:kradat|plugin-[^/]+)\/src\/.*(?<!\.test)\.ts$/.test(file))
      .flatMap(file => readFileSync(join("packages", file), "utf8").split("\n"))
      .filter(line => !/^\s*(?:\/\/|\/?\*)/.test(line))
      .flatMap(line => line.match(/(["'`])(?:\\.|(?!\1).)*\1/g) ?? []);

    expect(texts.length).toBeGreaterThan(1000);
    expect(texts.filter(text => wrongWordsOf(text).length > 0)).toEqual([]);
  });
});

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

      checked.set(`${folder}-${checked.size}`, code);

      it(code.split("\n", 1)[0], () => run(code, samplesForComments()));
    }
  });
}

describe("all examples", () => {
  // A function for a pattern was in a constant of its own, where TypeScript wants to know what it gets
  it("have the right types", () => {
    mkdirSync("output", { recursive: true });

    // In the project, where TypeScript finds the types of Bun
    const folder = mkdtempSync(join("output", "docs-types-"));

    try {
      for (const [name, code] of checked) {
        writeFileSync(join(folder, `${name}.ts`), toModule(code));
      }

      writeFileSync(
        join(folder, "tsconfig.json"),
        JSON.stringify({ extends: "../../tsconfig.json", include: ["*.ts"], exclude: [] }),
      );

      const { status, stdout, stderr } = spawnSync("bun", ["check", "-p", folder], {
        encoding: "utf8",
      });

      expect(status === 0 ? "" : stdout + stderr).toBe("");
    } finally {
      rmSync(folder, { recursive: true });
    }
  }, 60_000);
});
