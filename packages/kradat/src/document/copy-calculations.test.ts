/** Fields that viewers calculate, in documents that were put together or divided. */

import { makePdf, ONE_PAGE } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addTextField } from "../forms/add-field";
import { getFormValues } from "../forms/fill-form";
import { getField, getFields } from "../forms/get-fields";
import { deref, PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";
import { addPagesFrom } from "./add-pages-from";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { loadPdf } from "./load";
import { extractPages, mergePdfs } from "./merge";
import { addPage } from "./pages";
import { savePdf } from "./save";

const SUM = 'AFSimple_Calculate("SUM", new Array ("a", "b.c"));';

/** The fields `a` and `b.c`, and a `total` on the last page with a script */
const order = (script = SUM, { pages = 1, more = "", a = "1" } = {}): PdfDocument =>
  loadPdf(
    makePdf({
      objects: {
        ...ONE_PAGE,
        1: `<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R 5 0 R 7 0 R]/CO[7 0 R]>>${more}>>`,
        2: `<</Type/Pages/Kids[3 0 R${pages === 2 ? " 9 0 R" : ""}]/Count ${pages}>>`,
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R 6 0 R${pages === 2 ? "" : " 7 0 R"}]>>`,
        4: `<</T(a)/FT/Tx/V(${a})/Type/Annot/Subtype/Widget/Rect[0 0 50 20]>>`,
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

/** Do something, and get the warnings as well. New names are told each time, and have tests of their own */
function withWarnings(run: (onWarning: (error: Error) => void) => PdfDocument) {
  const warnings: string[] = [];
  const pdf = run(error => warnings.push(error.message));

  return {
    fields: calculated(pdf),
    warnings: warnings.filter(message => !message.includes("have new names")),
  };
}

const warningFor = (name: string): string =>
  `Viewers no longer calculate "${name}": the scripts can need something that is not in this document, or that has another name here`;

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
      expect(getFormValues(pdf)).toEqual({ total: "3" });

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

/** A document with fields that have a value, or a value and the names of the fields that they add up */
function sums(fields: Record<string, string | [value: string, ...of: string[]]>): PdfDocument {
  const pdf = createPdf();
  const page = addPage(pdf);
  const order: PdfValue[] = [];

  for (const [name, content] of Object.entries(fields)) {
    const [value, ...names] = typeof content === "string" ? [content] : content;
    const place = { name, page, x: 0, y: 0, width: 50, height: 20 };
    const { dict } = addTextField(pdf, place, { value });

    if (names.length > 0) {
      const JS = PdfString.ofText(sumOf(...names));
      const script = new PdfDict({ S: PdfName.of("JavaScript"), JS });

      dict.set("AA", new PdfDict({ C: script }));
      order.push(dict);
    }
  }

  pdf.catalog.dict("AcroForm")?.set("CO", order);

  return loadPdf(savePdf(pdf));
}

const sumOf = (...names: string[]): string =>
  `AFSimple_Calculate("SUM", new Array(${names.map(name => `"${name}"`).join(", ")}));`;

const cannotBeOne = (name: string, why = "they are calculated from fields that were not merged") =>
  `The fields with the name "${name}" cannot be merged, because ${why}`;

const DIFFERENT = "they have different values";

describe("fields that are calculated and become one", () => {
  const mergeAll = (...documents: PdfDocument[]) => {
    let result = createPdf();
    const { fields, warnings } = withWarnings(onWarning => {
      result = mergePdfs(documents, { mergeFields: true, onWarning });

      return result;
    });

    return { pdf: result, fields, warnings };
  };

  it("are calculated once", () => {
    const { pdf, fields, warnings } = mergeAll(order(), order(), order());

    expect(fields).toEqual({ total: SUM });
    expect(pdf.catalog.dict("AcroForm")?.array("CO")).toHaveLength(1);
    expect(warnings).toEqual([]);
    expect(getField(pdf, "total")?.places).toHaveLength(3);
  });

  it("stay apart if they are not made of the same fields", () => {
    // Both totals are 3 now, but the second one would show the first one after the next change
    const { pdf, fields, warnings } = mergeAll(order(), order(SUM, { a: "7" }));

    expect(fields).toEqual({
      total: SUM,
      "total (2)": 'AFSimple_Calculate("SUM", new Array("a (2)", "b.c"));',
    });
    expect(getFormValues(pdf)).toEqual({
      ...{ a: "1", "b.c": "2", total: "3", "a (2)": "7", "total (2)": "3" },
    });
    expect(warnings).toEqual([cannotBeOne("a", DIFFERENT), cannotBeOne("total")]);
  });

  it("stay apart if they are made of such totals", () => {
    const totals = (a: string, more = {}) =>
      sums({ a, b: "1", all: ["", "part", "b"], part: ["", "a"], other: ["", "b"], ...more });
    const { fields, warnings } = mergeAll(totals("1"), totals("2"));

    expect(warnings).toEqual([
      cannotBeOne("a", DIFFERENT),
      cannotBeOne("part"),
      cannotBeOne("all"),
    ]);
    expect(fields).toEqual({
      ...{ all: sumOf("part", "b"), part: sumOf("a"), other: sumOf("b") },
      ...{ "all (2)": sumOf("part (2)", "b"), "part (2)": sumOf("a (2)") },
    });
    // Totals of each other end as well
    expect(
      mergeAll(
        totals("1", { x: ["", "y", "a"], y: ["", "x"] }),
        totals("2", { x: ["", "y", "a"], y: ["", "x"] }),
      ).fields["y (2)"],
    ).toBe(sumOf("x (2)"));
  });

  it("add up the group that they had", () => {
    const group = (values: Record<string, string>, name = "total") =>
      sums({
        ...Object.fromEntries(Object.entries(values).map(([key, value]) => [`n.${key}`, value])),
        [name]: ["", "n"],
      });
    const { pdf, fields, warnings } = mergeAll(
      group({ a: "1", b: "2" }),
      group({ a: "1", b: "3" }),
      group({ a: "1", b: "2", c: "4" }),
    );

    // Nothing gets into the first group that does not belong there
    expect(warnings).toEqual([cannotBeOne("n.b", DIFFERENT), cannotBeOne("total")]);
    expect(fields).toEqual({ total: sumOf("n"), "total (2)": sumOf("n.a", "n (2).b") });
    expect(getFormValues(pdf)).toEqual({
      ...{ "n.a": "1", "n.b": "2", total: "", "n (2).b": "3", "total (2)": "", "n.c": "4" },
    });

    // The parts of one form
    expect(mergeAll(group({ a: "1" }, "one"), group({ b: "1" }, "two")).fields).toEqual({
      ...{ one: sumOf("n"), two: sumOf("n") },
    });
  });

  it("stay apart if a field that they need has the name of a group, or the other way around", () => {
    const field = sums({ n: "1", total: ["", "n"] });
    const group = sums({ "n.a": "1", total: ["", "n"] });

    expect(mergeAll(group, field).fields).toEqual({
      total: sumOf("n"),
      "total (2)": sumOf("n (2)"),
    });
    expect(mergeAll(field, group).fields).toEqual({
      total: sumOf("n"),
      "total (2)": sumOf("n (2)"),
    });
  });

  it("are one with a script of their own only if everything else is", () => {
    const own = 'event.value = this.getField("a").value * 2;';
    const partsOf = (...documents: PdfDocument[]) => {
      const { fields, warnings } = mergeAll(...documents);

      return { fields, warnings };
    };

    expect(partsOf(order(own), order(own))).toEqual({ fields: { total: own }, warnings: [] });
    expect(partsOf(order(own), order(own, { a: "7" }))).toEqual({
      fields: { total: own },
      warnings: [cannotBeOne("a", DIFFERENT), cannotBeOne("total"), warningFor("total (2)")],
    });
  });

  it("are one without the fields that they need if these are the same", () => {
    const add = (target: PdfDocument, script = SUM, a = "1") =>
      withWarnings(onWarning => {
        const pdf = loadPdf(savePdf(target), { onWarning });
        const source = order(script, { pages: 2, a });

        addPagesFrom(pdf, source, { pages: [1], mergeFields: true });

        return pdf;
      });
    const own = 'event.value = this.getField("a").value * 2;';

    for (const script of [SUM, own]) {
      for (const a of ["1", ""]) {
        expect(add(order(script), script, a)).toEqual({ fields: { total: script }, warnings: [] });
      }

      for (const target of [order(script, { a: "7" }), order(script, { a: "" })]) {
        expect(add(target, script)).toEqual({
          fields: { total: script },
          warnings: [cannotBeOne("total"), warningFor("total (2)")],
        });
      }
    }

    // It has no "a", which only changes the total if there was something in it
    const without = sums({ x: "", total: ["3", "a"] });
    const script = sumOf("a");
    const warnings = [cannotBeOne("total"), warningFor("total (2)")];

    expect(add(without, script, "1").warnings).toEqual(warnings);
    expect(add(without, script, "").warnings).toEqual([]);
    expect(add(order(script, { a: "" }), script, "").warnings).toEqual([]);
  });

  it("are calculated again if the fields that they need come later", () => {
    const { fields, warnings } = withWarnings(onWarning => {
      const pdf = createPdf({ onWarning });
      const source = order(SUM, { pages: 2 });

      // One field at two places, that nothing calculates
      addPagesFrom(pdf, source, { pages: [1, 1], mergeFields: true });
      expect(calculated(pdf)).toEqual({});
      expect(getFields(pdf).map(({ places }) => places.length)).toEqual([2]);
      addPagesFrom(pdf, source, { mergeFields: true });

      return pdf;
    });

    expect(fields).toEqual({ total: SUM });
    expect(warnings).toEqual([warningFor("total")]);
  });

  it("are the same for copies of a page in one document", () => {
    const pdf = order();

    addPagesFrom(pdf, pdf, { pages: [0, 0], mergeFields: true });

    expect(calculated(pdf)).toEqual({ total: SUM });
    expect(getField(pdf, "total")?.places).toHaveLength(3);
  });
});
