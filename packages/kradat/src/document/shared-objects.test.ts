/** What several documents have in common is only once in the one that gets their pages. */

import { bytesOf, makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addTextField } from "../forms/add-field";
import { flattenForm } from "../forms/flatten-form";
import { getTextField } from "../forms/get-fields";
import { updateField } from "../forms/update-field";
import { deref, type PdfDict, PdfStream } from "../syntax/values";
import { extractText } from "../text/extract-text";
import { addPagesFrom } from "./add-pages-from";
import { addAttachment, getAttachments } from "./attachments";
import { addBookmark, getBookmarks } from "./bookmarks";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { drawPage } from "./draw-page";
import { loadPdf } from "./load";
import { mergePdfs } from "./merge";
import { addPage } from "./pages";
import { savePdf } from "./save";

const LOGO = "/Subtype/Image/Width 2/Height 1/BitsPerComponent 8/ColorSpace[/ICCBased 10 0 R]";

/** An invoice with a font and a logo, which are the same in all of them */
const invoice = (id: number, changes: Record<number, string> = {}): Uint8Array =>
  makePdf({
    objects: {
      ...ONE_PAGE,
      3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R
        /Resources<</Font<</F 5 0 R>>/XObject<</Logo 8 0 R>>/ColorSpace<</C[/ICCBased 11 0 R]>>>>>>`,
      4: streamSource(`BT /F 10 Tf 10 10 Td (Invoice ${id}) Tj ET /Logo Do`),
      5: "<</Type/Font/Subtype/TrueType/BaseFont/Sans/FontDescriptor 6 0 R>>",
      6: "<</Type/FontDescriptor/FontName/Sans/FontFile2 7 0 R>>",
      7: streamSource("The outlines of all letters"),
      8: streamSource("abcdef", `${LOGO}/SMask 9 0 R`),
      9: streamSource("12", "/Subtype/Image/Width 2/Height 1/ColorSpace/DeviceGray"),
      10: streamSource("The colors of the logo", "/N 3"),
      11: streamSource("The colors of the page", "/N 3"),
      ...changes,
    },
  });

/** Which resources of the first two pages are the same object */
function inCommon(pdf: PdfDocument): string[] {
  const [one, two] = pdf.pages.map(({ dict }) => dict.dict("Resources"));

  return [
    ["Font", "F"],
    ["XObject", "Logo"],
  ].flatMap(([category, name]) =>
    one?.dict(category)?.raw(name) === two?.dict(category)?.raw(name) ? [name] : [],
  );
}

describe("What documents have in common", () => {
  // 300 invoices with the same logo were 43 MB, and are 0.3 now
  it("is only once in all pages that come from them", () => {
    const pdf = mergePdfs([1, 2, 3].map(id => invoice(id)));

    addPagesFrom(pdf, loadPdf(invoice(4)));

    const saved = loadPdf(savePdf(pdf, { objectStreams: false }));
    const streams = saved.objects
      .numbers()
      .map(num => saved.objects.get(num))
      .filter(value => value instanceof PdfStream)
      .map(({ data }) => textOf(data))
      .filter(text => !text.includes("Invoice"));

    expect(streams.toSorted()).toEqual([
      "12",
      "The colors of the logo",
      "The colors of the page",
      "The outlines of all letters",
      "abcdef",
    ]);
    expect(saved.pages.map(page => extractText(page).text)).toEqual(
      [1, 2, 3, 4].map(id => `Invoice ${id}`),
    );
  });

  // The first copy of a page repeated its fonts and images, so the file was twice as large
  it("is only once if a document gets its own pages again", () => {
    const pdf = loadPdf(invoice(1));

    addPagesFrom(pdf, pdf);
    addPagesFrom(pdf, pdf, { pages: [0] });
    expect(inCommon(pdf)).toEqual(["F", "Logo"]);

    const file = savePdf(pdf, { objectStreams: false });

    expect(textOf(file).match(/\/FontDescriptor\/FontName/g)).toHaveLength(1);
    expect(textOf(file).match(/\/SMask/g)).toHaveLength(1);
    expect(loadPdf(file).pages.map(page => extractText(page).text)).toEqual([
      ...["Invoice 1", "Invoice 1", "Invoice 1"],
    ]);
  });

  // All files and bookmarks came along again. And if only some pages did, there was a warning that the files are missing
  it("is only once if it belongs to the document, whose pages are copied in it", () => {
    const told: string[] = [];
    const pdf = createPdf({ onWarning: ({ message }) => told.push(message) });
    const [first, second] = [addPage(pdf), addPage(pdf)];

    addAttachment(pdf, { name: "data.xml", data: bytesOf("data") });
    addBookmark(pdf, "One", { target: { page: first } });
    addBookmark(pdf, "Two", { target: { page: second } });
    addBookmark(pdf, "Web", { target: { url: "https://example.com/" } });

    const bookmarks = () =>
      getBookmarks(pdf).map(({ title, target }) => [title, pdf.pages.indexOf(target!.page!)]);
    const before = [
      ["One", 0],
      ["Two", 1],
      ["Web", -1],
    ];

    expect(addPagesFrom(pdf, pdf, { pages: [0] }).renamedAttachments).toEqual([]);
    expect(bookmarks()).toEqual([...before, ["One", 2]]);
    addPagesFrom(pdf, pdf, { pages: [1] });
    expect(bookmarks()).toEqual([...before, ["One", 2], ["Two", 3]]);
    expect(addPagesFrom(pdf, pdf).renamedAttachments).toEqual([]);
    expect(bookmarks()).toEqual([
      ...[...before, ["One", 2], ["Two", 3]],
      ...[
        ["One", 4],
        ["Two", 5],
        ["One", 6],
        ["Two", 7],
      ],
    ]);
    expect(getAttachments(pdf).map(({ name }) => name)).toEqual(["data.xml"]);
    expect(told).toEqual([]);
  });

  it("is only once if pages are drawn like pictures", () => {
    const pdf = createPdf();
    const page = addPage(pdf);

    for (const id of [1, 2]) {
      drawPage(page, { page: loadPdf(invoice(id)).pages[0], x: 0, y: id * 100 });
    }

    const logos = pdf.objects.numbers().filter(num => {
      const value = pdf.objects.get(num);

      return value instanceof PdfStream && textOf(value.data) === "abcdef";
    });

    expect(logos).toHaveLength(1);
  });

  it("is not what differs somewhere", () => {
    const cases: Array<[same: string[], changes: Record<number, string>]> = [
      [["F", "Logo"], {}],
      [["Logo"], { 5: "<</Type/Font/Subtype/TrueType/BaseFont/Serif/FontDescriptor 6 0 R>>" }],
      [["Logo"], { 6: "<</Type/FontDescriptor/FontName/Sans/Flags 4/FontFile2 7 0 R>>" }],
      [["Logo"], { 7: streamSource("The outlines of few letters") }],
      [["F"], { 8: streamSource("abcdef", `${LOGO}/Decode[1 0 1 0 1 0]/SMask 9 0 R`) }],
      [["F"], { 9: streamSource("13", "/Subtype/Image/Width 2/Height 1/ColorSpace/DeviceGray") }],
      [["F"], { 10: streamSource("The colors of his logo", "/N 3") }],
    ];

    for (const [same, changes] of cases) {
      expect(inCommon(mergePdfs([invoice(1), invoice(2, changes)]))).toEqual(same);
    }
  });

  it("is not the descriptor of fonts that differ, because PDF.js takes them for one then", () => {
    const font = (width: number) => ({
      5: `<</Type/Font/Subtype/TrueType/BaseFont/Sans/FirstChar 65/Widths[${width}]/FontDescriptor 6 0 R>>`,
    });
    const pdf = mergePdfs([500, 600, 500].map(width => invoice(1, font(width))));
    const fonts = pdf.pages.map(({ dict }) => dict.dict("Resources")?.dict("Font")?.dict("F"));
    const [one, two, three] = fonts.map(dict => dict?.raw("FontDescriptor"));
    const files = fonts.map(dict => dict?.dict("FontDescriptor")?.raw("FontFile2"));

    expect(one).toBeDefined();
    expect(one === two).toBe(false);
    expect(three).toBe(one);
    // That is large
    expect(new Set(files).size).toBe(1);
  });

  it("is not what belongs to a document, or to a place in it", () => {
    const layer = "<</Type/OCG/Name(Logo)>>";
    const cases: Record<number, string>[] = [
      { 8: streamSource("abcdef", `${LOGO}/StructParent 1`) },
      { 8: streamSource("abcdef", `${LOGO}/OC 12 0 R`), 12: layer },
      // A dictionary without a type can be anything
      { 8: "<</Width 2>>" },
    ];

    for (const changes of cases) {
      const pdf = mergePdfs([invoice(1, changes), invoice(2, changes)]);

      expect(inCommon(pdf)).toEqual(["F"]);
    }
  });

  it("can contain itself, and use the same things many times", () => {
    /** A form that has another one in it four times */
    const form = (num: number) =>
      streamSource(
        "/A Do",
        `/Subtype/Form/Resources<</XObject<<${["A", "B", "C", "D"].map(name => `/${name} ${num} 0 R`).join("")}>>>>`,
      );
    const nested = (levels: number) => {
      const nums = Array.from({ length: levels }, (_, i) => i + 20);

      return { 8: form(20), ...Object.fromEntries(nums.map(num => [num, form(num + 1)])) };
    };
    const cases: Array<[same: string[], changes: Record<number, string>]> = [
      [["F"], { 8: form(8) }],
      [["F", "Logo"], nested(5)],
      [["F"], nested(40)],
      [["F"], nested(20_000)],
    ];

    for (const [same, changes] of cases) {
      const pdf = mergePdfs([invoice(1, changes), invoice(2, changes)]);

      expect(inCommon(pdf)).toEqual(same);
    }
  });

  it("can be the look of a field, until one of them is filled in", () => {
    const form = createPdf();
    const place = { x: 10, y: 10, width: 100, height: 20 };

    addTextField(form, { name: "name", page: addPage(form), ...place }, { value: "Anna" });

    const pdf = mergePdfs([form, savePdf(form), savePdf(form)]);
    const looks = () =>
      pdf.pages.map(({ dict }) => {
        const [widget] = dict.array("Annots") ?? [];

        return (deref(widget) as PdfDict).dict("AP")?.raw("N");
      });

    // That of an open document is not compressed yet
    expect(new Set(looks().slice(1)).size).toBe(1);
    updateField(getTextField(pdf, "name"), { value: "Ben" });
    flattenForm(pdf);
    expect(pdf.pages.map(page => extractText(page).text)).toEqual(["Ben", "Anna", "Anna"]);
  });

  it("stays as it was if it changes in one of them later", () => {
    const source = loadPdf(invoice(1));
    const pdf = mergePdfs([source]);
    const logos = () =>
      pdf.pages.map(({ dict }) => {
        const logo = dict.dict("Resources")?.dict("XObject")?.stream("Logo");

        return logo && textOf(logo.data);
      });

    (source.objects.get(8) as PdfStream).setData(bytesOf("source"));
    addPagesFrom(pdf, loadPdf(invoice(2)));
    expect(logos()).toEqual(["abcdef", "abcdef"]);

    // What the document has now counts, and not what it had
    pdf.pages[0].dict
      .dict("Resources")
      ?.dict("XObject")
      ?.stream("Logo")
      ?.setData(bytesOf("target"));
    addPagesFrom(pdf, loadPdf(invoice(3)));
    expect(logos()).toEqual(["target", "target", "abcdef"]);
  });
});
