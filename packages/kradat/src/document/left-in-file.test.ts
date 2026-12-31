import { bytesOf, makePdf, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addNote } from "../annotations/add-comments";
import { getAnnotations, removeAnnotation } from "../annotations/annotation";
import { addTextField } from "../forms/add-field";
import { getField } from "../forms/get-fields";
import { removeField } from "../forms/remove-field";
import { PdfDict, PdfName } from "../syntax/values";
import { addAttachment, getAttachments, removeAttachment } from "./attachments";
import { addBookmark, getBookmarks, removeBookmark } from "./bookmarks";
import type { PdfDocument } from "./document";
import { loadPdf, type LoadPdfOptions } from "./load";
import { addPage, removePage } from "./pages";
import { savePdf, type SavePdfOptions } from "./save";
import { saveSignedPdf, type SaveSignedPdfOptions } from "./save-signed";

const OBJECTS = {
  1: "<</Type/Catalog/Pages 2 0 R>>",
  2: "<</Type/Pages/Kids[3 0 R 4 0 R 5 0 R]/Count 3/MediaBox[0 0 200 200]>>",
  // One of the annotations has no number of its own
  3: "<</Type/Page/Parent 2 0 R/Annots[<</Type/Annot/Subtype/Text/Rect[0 0 9 9]/Contents(Inside)>>]>>",
  4: "<</Type/Page/Parent 2 0 R>>",
  5: "<</Type/Page/Parent 2 0 R>>",
};

const add = (pdf: PdfDocument): void => {
  const [page] = pdf.pages;

  addNote(page, { x: 9, y: 9, contents: "Note" });
  addTextField(pdf, { name: "name", page, x: 9, y: 50, width: 80, height: 20 });
  addAttachment(pdf, { name: "a.txt", data: bytesOf("a") });
  addBookmark(pdf, "First");
};

const file = (() => {
  const pdf = loadPdf(makePdf({ objects: OBJECTS }));

  add(pdf);

  return savePdf(pdf);
})();

const sign = (pdf: PdfDocument, options?: SaveSignedPdfOptions): Promise<Uint8Array> =>
  saveSignedPdf(
    pdf,
    {
      entries: { Filter: PdfName.of("Adobe.PPKLite") },
      size: 10,
      sign: () => Promise.resolve(bytesOf("signature")),
    },
    options,
  );

/** Remove something, and get what the warnings say when the document is saved. */
function toldAfter(
  remove: (pdf: PdfDocument) => void,
  options: SavePdfOptions = { incremental: true },
  from = file,
): string[] {
  const told: string[] = [];
  const pdf = loadPdf(from, collect(told));

  remove(pdf);
  savePdf(pdf, options);

  return told;
}

const collect = (told: string[]): LoadPdfOptions => ({
  onWarning: ({ message }) => told.push(message),
});

const isLeft = (parts: string): string =>
  `What you removed is still in the file: ${parts}. To leave it out, save the document as a new file, with \`incremental: false\``;

describe("what was removed, but is still in the file", () => {
  // Apps remove pages that others must not read, and only the file shows that these are still there
  it("is told when changes are added at the end of the file", () => {
    const page = (pdf: PdfDocument) => removePage(pdf, pdf.pages.at(-1)!);
    const field = (pdf: PdfDocument) => removeField(pdf, getField(pdf, "name")!);
    const note = (pdf: PdfDocument, i: number) =>
      removeAnnotation(pdf.pages[0], getAnnotations(pdf.pages[0])[i]);
    const attachment = (pdf: PdfDocument) => removeAttachment(pdf, "a.txt");
    const bookmark = (pdf: PdfDocument) => removeBookmark(pdf, getBookmarks(pdf)[0]);

    expect(toldAfter(page)).toEqual([isLeft("1 page")]);
    expect(toldAfter(field)).toEqual([isLeft("1 field")]);
    expect(toldAfter(pdf => note(pdf, 0))).toEqual([isLeft("1 annotation")]);
    expect(toldAfter(pdf => note(pdf, 1))).toEqual([isLeft("1 annotation")]);
    expect(toldAfter(attachment)).toEqual([isLeft("1 attachment")]);
    expect(toldAfter(pdf => removeAttachment(pdf, getAttachments(pdf)[0]))).toHaveLength(1);
    expect(toldAfter(bookmark)).toEqual([isLeft("1 bookmark")]);
    expect(
      toldAfter(pdf => {
        page(pdf);
        page(pdf);
        field(pdf);
        // More of the same means nothing
        attachment(pdf);
        attachment(pdf);
      }),
    ).toEqual([isLeft("2 pages, 1 field, 1 attachment")]);
    // A new file has nothing of it
    expect(toldAfter(page, {})).toEqual([]);
    expect(toldAfter(() => undefined)).toEqual([]);
  });

  it("is only what the file had", () => {
    const untouched = (pdf: PdfDocument): void => {
      const { length } = pdf.pages;

      addPage(pdf);
      addTextField(pdf, { name: "new", page: pdf.pages[0], x: 9, y: 90, width: 80, height: 20 });

      const [annotation, field] = [
        addNote(pdf.pages[0], { x: 9, y: 9, contents: "New" }),
        getField(pdf, "new")!,
      ];

      for (let i = 0; i < 2; i++) {
        removeAnnotation(pdf.pages[0], annotation);
        removeField(pdf, field);
      }

      removePage(pdf, pdf.pages[length]);
      addAttachment(pdf, { name: "b.txt", data: bytesOf("b") });
      removeAttachment(pdf, "b.txt");
      removeBookmark(pdf, addBookmark(pdf, "New"));
    };

    expect(toldAfter(untouched)).toEqual([]);
  });

  it("is told for signatures too", async () => {
    const told: string[] = [];
    const pdf = loadPdf(file, collect(told));

    removePage(pdf, pdf.pages[2]);
    await sign(pdf, { incremental: true, allowedChanges: "comments" });
    expect(told).toEqual([isLeft("1 page")]);

    // It is there as long as others are added behind it
    savePdf(pdf);
    expect(told.slice(1)).toEqual([`${isLeft("1 page")}. That makes its signatures invalid`]);

    // Without the option, there is a new file for the first signature
    const other = loadPdf(file, collect(told));

    told.length = 0;
    removeAttachment(other, "a.txt");

    const signed = await sign(other, { allowedChanges: "comments" });

    savePdf(other);
    expect(told).toEqual([]);
    expect(getAttachments(loadPdf(signed))).toEqual([]);

    // What was signed cannot be removed without a new file
    removeAnnotation(other.pages[0], getAnnotations(other.pages[0])[1]);
    savePdf(other);
    expect(told).toEqual([`${isLeft("1 annotation")}. That makes its signatures invalid`]);
  });

  it("can be an object that somebody has made without Kradat", () => {
    // It cannot be told apart from what the file has inside of another object, so Kradat rather says too much
    expect(
      toldAfter(pdf => {
        pdf.pages[1].dict.set("Annots", [
          new PdfDict({ Subtype: PdfName.of("Text"), Rect: [0, 0, 9, 9] }),
        ]);
        removeAnnotation(pdf.pages[1], getAnnotations(pdf.pages[1])[0]);
      }),
    ).toEqual([isLeft("1 annotation")]);
    expect(textOf(file).startsWith("%PDF")).toBe(true);
  });
});
