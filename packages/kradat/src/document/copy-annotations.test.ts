/** How links, comments and form fields get from one document to another. */

import { makePdf, ONE_PAGE } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { deref, PdfDict, PdfString } from "../syntax/values";
import { PdfDocument } from "./document";
import type { PdfPage } from "./page";

const reload = (pdf: PdfDocument): PdfDocument => PdfDocument.load(pdf.save());

const place = { x: 10, y: 20, width: 100, height: 20 };

/** A document with a field on each of its pages, which have the value of their number */
function withFields(...names: string[]): PdfDocument {
  const pdf = PdfDocument.create();

  for (const [i, name] of names.entries()) {
    const page = pdf.addPage({ size: { width: 200, height: 100 } });

    pdf.form.addTextField(name, { page, ...place, value: String(i) });
  }

  return pdf;
}

/** The names of the fields on a page */
const namesOn = (pdf: PdfDocument, page: PdfPage) =>
  [...pdf.form].filter(({ places }) => places.some(item => item.page === page)).map(f => f.name);

describe("adding the pages of a document with a form", () => {
  it("takes its fields along, and names those that are there already anew", () => {
    const pdf = withFields("name", "address.city");
    const other = withFields("address.street", "address.city", "phone");
    const { renamedFields } = pdf.addPagesFrom(other);

    // All fields below one name stay together
    expect(renamedFields).toEqual([
      { from: "address.street", to: "address (2).street" },
      { from: "address.city", to: "address (2).city" },
    ]);

    pdf.form.textField("address (2).city").value = "new";

    const again = reload(pdf);

    expect(again.form.values).toEqual({
      ...{ name: "0", "address.city": "1" },
      ...{ "address (2).street": "0", "address (2).city": "new", phone: "2" },
    });
    expect(namesOn(again, again.pages[3])).toEqual(["address (2).city"]);
    // The other document stays as it was
    expect(other.form.values).toEqual({
      ...{ "address.street": "0", "address.city": "1", phone: "2" },
    });
  });

  it("takes only the fields of the pages that it takes", () => {
    const other = withFields("a.x", "a.y", "b");
    const pdf = PdfDocument.create();

    pdf.addPagesFrom(other, { pages: [2, 1] });

    const again = reload(pdf);

    expect(again.form.values).toEqual({ "a.y": "1", b: "2" });
    expect(namesOn(again, again.pages[0])).toEqual(["b"]);

    const [top] = again.catalog.dict("AcroForm")?.array("Fields") ?? [];
    const kids = deref(top) instanceof PdfDict ? (deref(top) as PdfDict).array("Kids") : [];

    expect((kids ?? []).length).toBeLessThan(2);
  });

  it("lets buttons send and empty the same fields as before", () => {
    const other = withFields("name", "address.city", "phone");
    const place = { page: other.pages[0], x: 10, y: 50, width: 50, height: 20 };
    const names = ["name", "address.city", "address", "phone", "addressee"];
    const submit = { type: "SubmitForm", url: "https://example.com" } as const;
    const first = other.form.addButton("send", { ...place, action: { ...submit, fields: names } });
    const second = other.form.addButton("reset", {
      ...place,
      action: { type: "ResetForm", fields: ["name"] },
    });
    const action = first.dict.dict("A")!;

    other.form.addButton("all", { ...place, action: { type: "ResetForm" } });
    // Several buttons can do the same, and more than one thing
    other.form.addButton("same", place).dict.set("A", other.objects.add(action));
    first.dict.set("A", other.objects.refOf(action));
    action.set("Next", second.dict.raw("A"));
    // Some go in circles
    second.dict.dict("A")!.set("Next", first.dict.raw("A"));

    const pdf = withFields("name", "address.city");

    pdf.addPagesFrom(other);

    const { form } = reload(pdf);
    const fieldsOf = (dict: PdfDict | undefined) =>
      dict?.array("Fields")?.map(item => (item instanceof PdfString ? item.text : ""));
    const changed = ["name (2)", "address (2).city", "address (2)", "phone", "addressee"];
    const sending = form.button("send").dict.dict("A");

    expect(fieldsOf(sending)).toEqual(changed);
    expect(fieldsOf(sending?.dict("Next"))).toEqual(["name (2)"]);
    expect(fieldsOf(form.button("same").dict.dict("A"))).toEqual(changed);
    expect(fieldsOf(form.button("reset").dict.dict("A"))).toEqual(["name (2)"]);
    expect(form.button("all").dict.dict("A")?.has("Fields")).toBe(false);
    expect(fieldsOf(action)).toEqual(names);
  });

  it("gives two copies of a page fields of their own", () => {
    // They shared their annotations, so that a change on one page was on the other as well
    const pdf = PdfDocument.create();
    const { renamedFields } = pdf.addPagesFrom(withFields("a"), { pages: [0, 0] });

    expect(renamedFields).toEqual([{ from: "a", to: "a (2)" }]);
    pdf.form.textField("a").value = "first";
    expect(reload(pdf).form.values).toEqual({ a: "first", "a (2)": "0" });
    pdf.removePage(0);
    expect(reload(pdf).form.values).toEqual({ "a (2)": "0" });
  });

  it("keeps fields that are on no page if it takes all pages", () => {
    const source = PdfDocument.load(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]>>>>",
          4: "<</T(total)/FT/Tx/V(12)>>",
        },
      }),
    );
    const [all, some] = [PdfDocument.create(), PdfDocument.create()];

    all.addPagesFrom(source);
    some.addPagesFrom(source, { pages: [0] });
    expect(reload(all).form.values).toEqual({ total: "12" });
    expect(some.form.size).toBe(0);
  });

  it("keeps what the form says for all of its fields", () => {
    const font = (name: string) => `<</Font<</F1<</Type/Font/Subtype/Type1/BaseFont/${name}>>>>>>`;
    const form = (name: string, more: string) =>
      PdfDocument.load(
        makePdf({
          objects: {
            ...ONE_PAGE,
            1: `<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]/DR${font(name)}${more}>>>>`,
            3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R]>>",
            4: `<</T(${name})/FT/Tx/Type/Annot/Subtype/Widget/Rect[0 0 100 20]>>`,
          },
        }),
      );
    const pdf = form("Courier", "/DA(/F1 10 Tf 1 0 0 rg)");

    pdf.addPagesFrom(form("Times-Roman", "/DA(0 0 1 rg /F1 8 Tf)/Q 2/NeedAppearances true"));

    const field = pdf.form.textField("Times-Roman");

    // The name of the font means another one in this document
    expect(field.dict.text("DA")).toBe("0 0 1 rg /F12 8 Tf");
    expect(field.dict.number("Q")).toBe(2);
    expect(pdf.catalog.dict("AcroForm")?.bool("NeedAppearances")).toBe(true);

    const fonts = reload(pdf).catalog.dict("AcroForm")?.dict("DR")?.dict("Font");

    expect(fonts?.dict("F1")?.name("BaseFont")).toBe("Courier");
    expect(fonts?.dict("F12")?.name("BaseFont")).toBe("Times-Roman");
  });

  it("takes a signature field, but not the signature, which is broken in another document", () => {
    const source = PdfDocument.load(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]/SigFlags 3>>>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R]>>",
          4: "<</T(s)/FT/Sig/V 5 0 R/Type/Annot/Subtype/Widget/Rect[0 0 100 20]>>",
          5: "<</Type/Sig/Filter/Adobe.PPKLite/ByteRange[0 1 2 3]/Contents<00>>>",
        },
      }),
    );
    const pdf = PdfDocument.create();

    pdf.addPagesFrom(source);

    const field = reload(pdf).form.get("s");

    expect(field?.type).toBe("signature");
    expect(field?.dict.has("V")).toBe(false);
    expect(source.form.get("s")?.dict.has("V")).toBe(true);
  });
});

describe("adding the pages of a document with comments", () => {
  it("lets annotations refer to each other, and to their new page", () => {
    const source = PdfDocument.load(
      makePdf({
        objects: {
          ...ONE_PAGE,
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R 5 0 R]>>",
          4: "<</Type/Annot/Subtype/Text/Rect[0 0 10 10]/P 3 0 R/Popup 5 0 R/StructParent 1>>",
          5: "<</Type/Annot/Subtype/Popup/Rect[0 0 10 10]/P 3 0 R/Parent 4 0 R>>",
        },
      }),
    );
    const pdf = PdfDocument.create();

    pdf.addPagesFrom(source, { pages: [0, 0] });

    for (const page of reload(pdf).pages) {
      const [note, popup] = (page.dict.array("Annots") ?? []).map(deref);

      expect(note).toBeInstanceOf(PdfDict);
      expect(popup).toBeInstanceOf(PdfDict);

      if (note instanceof PdfDict && popup instanceof PdfDict) {
        expect(note.dict("Popup")).toBe(popup);
        expect(popup.dict("Parent")).toBe(note);
        expect(note.dict("P")).toBe(page.dict);
        // The structure of the text stays behind
        expect(note.has("StructParent")).toBe(false);
      }
    }
  });
});
