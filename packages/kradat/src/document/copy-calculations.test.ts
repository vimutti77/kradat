/** Fields that viewers calculate, in documents that were put together or divided. */

import { makePdf, ONE_PAGE } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addTextField } from "../forms/add-field";
import { readFormValues } from "../forms/fill-form";
import { getField, getFields } from "../forms/get-fields";
import { deref } from "../syntax/values";
import { addPagesFrom } from "./add-pages-from";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { loadPdf } from "./load";
import { extractPages, mergePdfs } from "./merge";
import { addPage } from "./pages";
import { savePdf } from "./save";

const SUM = 'AFSimple_Calculate("SUM", new Array ("a", "b.c"));';

/** The fields `a` and `b.c`, and a `total` on the last page with a script */
const order = (script = SUM, { pages = 1, more = "" } = {}): PdfDocument =>
  loadPdf(
    makePdf({
      objects: {
        ...ONE_PAGE,
        1: `<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R 5 0 R 7 0 R]/CO[7 0 R]>>${more}>>`,
        2: `<</Type/Pages/Kids[3 0 R${pages === 2 ? " 9 0 R" : ""}]/Count ${pages}>>`,
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R 6 0 R${pages === 2 ? "" : " 7 0 R"}]>>`,
        4: "<</T(a)/FT/Tx/V(1)/Type/Annot/Subtype/Widget/Rect[0 0 50 20]>>",
        5: "<</T(b)/Kids[6 0 R]>>",
        6: "<</T(c)/Parent 5 0 R/FT/Tx/V(2)/Type/Annot/Subtype/Widget/Rect[0 20 50 40]>>",
        7: "<</T(total)/FT/Tx/V(3)/AA 8 0 R/Type/Annot/Subtype/Widget/Rect[0 40 50 60]>>",
        8: `<</C<</S/JavaScript/JS(${script.replace(/[()\\]/g, "\\$&")})>>>>`,
        9: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[7 0 R]>>",
      },
    }),
  );

const cover = (): PdfDocument => {
  const pdf = createPdf();

  addPage(pdf);

  return pdf;
};

/** What viewers calculate, in this order, and with which script */
function calculated(pdf: PdfDocument): Record<string, string | undefined> {
  const again = loadPdf(savePdf(pdf));
  const list = again.catalog.dict("AcroForm")?.array("CO") ?? [];

  return Object.fromEntries(
    list.map(item => {
      const field = getFields(again).find(({ dict }) => dict === deref(item));

      return [field?.name, field?.dict.dict("AA")?.dict("C")?.text("JS")];
    }),
  );
}

/** Do something, and get the warnings as well */
function withWarnings(run: (onWarning: (error: Error) => void) => PdfDocument) {
  const warnings: string[] = [];
  const pdf = run(error => warnings.push(error.message));

  return { fields: calculated(pdf), warnings };
}

const warningFor = (name: string): string =>
  `Viewers no longer calculate "${name}": the scripts can need something that is not in this document, or has another name here`;

describe("fields that are calculated", () => {
  it("still are after merging", () => {
    // Viewers only calculate what the form lists, and nobody took the list along
    expect(calculated(mergePdfs([cover(), order()]))).toEqual({ total: SUM });
    expect(calculated(extractPages(order(), [0]))).toEqual({ total: SUM });
  });

  it("are made of the fields of their own document", () => {
    const { fields, warnings } = withWarnings(onWarning =>
      mergePdfs([order(), order(), order()], { onWarning }),
    );

    expect(fields).toEqual({
      total: SUM,
      "total (2)": 'AFSimple_Calculate("SUM", new Array("a (2)", "b (2).c"));',
      "total (3)": 'AFSimple_Calculate("SUM", new Array("a (3)", "b (3).c"));',
    });
    expect(warnings).toEqual([]);
  });

  it("are not mixed up if a page is there twice", () => {
    const pdf = cover();

    addPagesFrom(pdf, order(), { pages: [0, 0] });

    expect(calculated(pdf)).toEqual({
      total: SUM,
      "total (2)": 'AFSimple_Calculate("SUM", new Array("a (2)", "b (2).c"));',
    });
  });

  it("keep their value if a field that they need was not taken", () => {
    // Without the first page, the total would be 0 as soon as somebody changes something
    const { fields, warnings } = withWarnings(onWarning => {
      const pdf = createPdf({ onWarning });

      addPagesFrom(pdf, order(SUM, { pages: 2 }), { pages: [1] });
      expect(readFormValues(pdf)).toEqual({ total: "3" });

      return pdf;
    });

    expect(fields).toEqual({});
    expect(warnings).toEqual([warningFor("total")]);
    expect(calculated(extractPages(order(SUM, { pages: 2 }), [1, 0]))).toEqual({ total: SUM });
  });

  it("stay with a script of their own only if nothing is different", () => {
    const own = 'event.value = this.getField("a").value * 2;';
    const { fields, warnings } = withWarnings(onWarning =>
      mergePdfs([cover(), order(own), order(own)], { onWarning }),
    );

    // It would take the field of the first form
    expect(fields).toEqual({ total: own });
    expect(warnings).toEqual([warningFor("total (2)")]);

    const partly = withWarnings(onWarning => {
      const pdf = createPdf({ onWarning });

      addPagesFrom(pdf, order(own, { pages: 2 }), { pages: [1] });

      return pdf;
    });

    expect(partly.fields).toEqual({});
    expect(partly.warnings).toHaveLength(1);
  });

  it("do not call functions that stayed in the other document", () => {
    const script = "event.value = addAll();";
    const names = "/Names<</JavaScript<</Names[(all) 10 0 R]>>>>";
    const opening = "/OpenAction<</S/JavaScript/JS(function addAll\\(\\) {})>>";

    for (const more of [names, opening]) {
      const { fields, warnings } = withWarnings(onWarning =>
        mergePdfs([order(script, { more })], { onWarning }),
      );

      expect(fields).toEqual({});
      expect(warnings).toHaveLength(1);
    }

    // The usual script needs none of them
    expect(calculated(mergePdfs([order(SUM, { more: names })]))).toEqual({ total: SUM });
  });

  it("name all fields below a name, and none that the document did not have", () => {
    const script = `AFSimple_Calculate('AVG', ["b", "x", 'a']);`;
    const other = createPdf();

    addTextField(other, { name: "x", page: addPage(other), x: 0, y: 0, width: 50, height: 20 });
    addTextField(other, { name: "b", page: other.pages[0], x: 0, y: 30, width: 50, height: 20 });

    // Viewers skip "x", but here it is a field of the other document
    expect(calculated(mergePdfs([other, order(script)]))).toEqual({
      total: 'AFSimple_Calculate("AVG", new Array("b (2)", "a"));',
    });
    expect(calculated(mergePdfs([order('AFSimple_Calculate("SUM", "a, b.c");'), order()]))).toEqual(
      {
        total: 'AFSimple_Calculate("SUM", "a, b.c");',
        "total (2)": 'AFSimple_Calculate("SUM", new Array("a (2)", "b (2).c"));',
      },
    );
  });

  it("are left alone if they have no script", () => {
    const pdf = order();

    getField(pdf, "total")?.dict.delete("AA");
    expect(calculated(mergePdfs([pdf]))).toEqual({ total: undefined });
  });
});
