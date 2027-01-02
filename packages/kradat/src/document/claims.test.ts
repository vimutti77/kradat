/** What files say about themselves, such as that they are PDF/A, after they were changed. */

import { bytesOf, makeTrueType, textOf } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { addNote } from "../annotations/add-comments";
import { loadFont } from "../fonts/font";
import { addSignatureField, addTextField } from "../forms/add-field";
import { fillForm } from "../forms/fill-form";
import { drawRectangle } from "../graphics/draw-shapes";
import { drawText } from "../graphics/draw-text";
import { PdfDict, PdfName, PdfStream } from "../syntax/values";
import { addAttachment } from "./attachments";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { loadPdf } from "./load";
import { addPage, movePage, removePage } from "./pages";
import { protectPdf } from "./protect";
import { savePdf } from "./save";
import { saveSignedPdf } from "./save-signed";
import { updateInfo } from "./update-info";
import { updatePage } from "./update-page";
import { updatePdf } from "./update-pdf";

const SIZE = { width: 200, height: 100 };
const AT = { x: 10, y: 10 };
const FIELD = { ...AT, width: 100, height: 20 };
const font = loadFont(
  makeTrueType([{ width: 500 }, { chars: "Helo", width: 600, box: [50, 0, 550, 500] }]),
);

let warnings: string[] = [];
const { warn } = console;

beforeEach(() => {
  warnings = [];
  console.warn = (message: string) => warnings.push(message);
});

afterEach(() => {
  console.warn = warn;
});

/** A file with two pages and a form that says it follows standards, although nobody has checked it */
function open(claims: string, { tagged = false } = {}): PdfDocument {
  const pdf = createPdf({ tagged });
  const page = addPage(pdf, { size: SIZE });
  const xml =
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" ' +
    'xmlns:a="http://www.aiim.org/pdfa/ns/id/" xmlns:u="http://www.aiim.org/pdfua/ns/id/" ' +
    `${claims}/></rdf:RDF>`;

  addPage(pdf, { size: SIZE });
  drawText(page, { text: "Hello", ...AT }, { font });
  addTextField(pdf, { name: "name", ...FIELD, page }, { font, label: "Name" });
  addSignatureField(pdf, { name: "seller", page }, { ...FIELD, y: 50, label: "Seller" });
  pdf.catalog.set(
    "Metadata",
    pdf.objects.add(
      new PdfStream(
        new PdfDict({ Type: PdfName.of("Metadata"), Subtype: PdfName.of("XML") }),
        bytesOf(xml),
      ),
    ),
  );

  return loadPdf(savePdf(pdf, { objectStreams: false }));
}

const THIRD = 'a:part="3" a:conformance="U"';
const claimsOf = (file: Uint8Array): readonly string[] => loadPdf(file).standards;
const sign = (pdf: PdfDocument, field?: string) =>
  saveSignedPdf(
    pdf,
    {
      size: 10,
      entries: { Filter: PdfName.of("Adobe.PPKLite") },
      sign: async () => new Uint8Array(10),
    },
    { field },
  );

describe("a file that says it follows a standard", () => {
  it("does not say it anymore with a font that is not in the file", () => {
    const pdf = open(`${THIRD} u:part="1"`);

    // The file still said that it is PDF/A, and whoever got it was the first to notice
    drawText(pdf.pages[0], { text: "Hello", ...AT });
    expect(claimsOf(savePdf(pdf))).toEqual([]);
    expect(warnings).toEqual([
      "kradat: The document does not follow PDF/A-3u:\n- The font Helvetica is not embedded\n" +
        "The document does not follow PDF/UA-1:\n- The font Helvetica is not embedded\n" +
        "The file no longer says that it does",
    ]);
  });

  it("does not say it anymore with a password, if the standard does not allow one", () => {
    const pdf = open(`${THIRD} u:part="1"`);

    protectPdf(pdf, { permissions: { copy: false }, algorithm: "aes-128" });
    expect(claimsOf(savePdf(pdf))).toEqual(["PDF/UA-1"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("does not follow PDF/A-3u:\n- The document: it is protected");
  });

  // Screen readers need both. The file still said that it follows PDF/UA
  it("does not say it anymore without a title or a language that it had", () => {
    const pdf = open('u:part="1"');

    updateInfo(pdf, { title: "Bill" });
    updatePdf(pdf, { language: "en" });

    const file = savePdf(pdf);

    for (const [problem, remove] of [
      ["it has no title", (from: PdfDocument) => updateInfo(from, { title: null })],
      [
        "it does not say which language it is in",
        (from: PdfDocument) => updatePdf(from, { language: null }),
      ],
    ] as const) {
      const changed = loadPdf(file);

      warnings = [];
      remove(changed);
      expect(claimsOf(savePdf(changed))).toEqual([]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(`PDF/UA-1:\n- The document: ${problem}`);
    }

    // One that never had them stays as it is. To correct it would be a change after a signature
    expect(claimsOf(savePdf(open('u:part="1"')))).toEqual(["PDF/UA-1"]);
  });

  it("is told about everything else that is new", () => {
    const changes: Record<string, (pdf: PdfDocument) => void> = {
      text: ({ pages: [page] }) => drawText(page, { text: "Hello", ...AT }, { font }),
      shape: ({ pages: [page] }) => drawRectangle(page, FIELD, { opacity: 0.5 }),
      comment: ({ pages: [page] }) => addNote(page, { ...AT, contents: "Hi" }),
      attachment: pdf => addAttachment(pdf, { name: "a.txt", data: new Uint8Array(1) }),
      page: pdf => addPage(pdf),
      field: pdf => addTextField(pdf, { name: "other", ...FIELD, page: pdf.pages[1] }, { font }),
      script: ({ catalog }) =>
        catalog.set("OpenAction", new PdfDict({ S: PdfName.of("JavaScript") })),
    };

    for (const [name, change] of Object.entries(changes)) {
      const pdf = open(THIRD);

      change(pdf);
      warnings = [];
      expect([name, claimsOf(savePdf(pdf))]).toEqual([name, ["PDF/A-3u"]]);
      savePdf(pdf);
      expect([name, warnings]).toEqual([
        name,
        [
          "kradat: The file says that it follows PDF/A-3u, but nobody has checked the new content. " +
            "Check it with setTargetStandards(), or pass an empty list to it, so that the file no longer says this",
        ],
      ]);
    }
  });

  it("stays what it is without new content", () => {
    const pdf = open(THIRD);

    updateInfo(pdf, { title: "Contract" });
    updatePdf(pdf, { language: "en" });
    updatePdf(pdf, { pageLabels: [{ from: 0, style: "LowerRoman" }] });
    updatePage(pdf.pages[0], { rotation: 90 });
    movePage(pdf, { page: pdf.pages[1], to: 0 });
    removePage(pdf, pdf.pages[0]);

    expect(claimsOf(savePdf(pdf))).toEqual(["PDF/A-3u"]);
    expect(warnings).toEqual([]);
  });

  it("stays what it is when somebody fills it in and signs it", async () => {
    for (const tagged of [false, true]) {
      const pdf = open('a:part="3" a:conformance="A" u:part="1"', { tagged });

      fillForm(pdf, { name: "Hello" });
      expect(warnings).toEqual([]);
      expect(claimsOf(savePdf(pdf))).toEqual(["PDF/A-3a", "PDF/UA-1"]);
      expect(warnings).toEqual([]);
      await sign(pdf, "seller");
      // A field that is not there yet
      expect(claimsOf(await sign(pdf))).toEqual(["PDF/A-3a", "PDF/UA-1"]);
      expect(warnings).toEqual([]);
    }
  });

  it("does not say it anymore if it is filled in with a font that is not there", () => {
    const pdf = open(THIRD);

    fillForm(pdf, { name: "Zoo" });
    expect(claimsOf(savePdf(pdf))).toEqual([]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('The field "name" has another font now');
    expect(warnings[1]).toContain("The font Helvetica is not embedded");
  });

  it("is written without object streams if it is PDF/A-1", () => {
    const first = 'a:part="1" a:conformance="B"';
    const has = (file: Uint8Array): boolean => textOf(file).includes("/ObjStm");
    const file = savePdf(open(first));

    // The file had them, although PDF/A-1 does not allow them, without any change
    expect(has(file)).toBe(false);
    expect(claimsOf(file)).toEqual(["PDF/A-1b"]);
    expect(has(savePdf(open(THIRD)))).toBe(true);
    expect(warnings).toEqual([]);

    const packed = savePdf(open(first), { objectStreams: true });

    expect(has(packed)).toBe(true);
    expect(claimsOf(packed)).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("it is saved with objectStreams");
  });
});
