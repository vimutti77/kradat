/** How links, comments and form fields get from one document to another. */

import { makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addButton, addTextField } from "../forms/add-field";
import { getFormValues } from "../forms/fill-form";
import { getButton, getField, getFields, getTextField } from "../forms/get-fields";
import { updateField } from "../forms/update-field";
import { decodeStream } from "../syntax/filters";
import { deref, PdfDict, PdfName, PdfStream, PdfString, type PdfValue } from "../syntax/values";
import { addPagesFrom } from "./add-pages-from";
import { addAttachment } from "./attachments";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { loadPdf } from "./load";
import { extractPages, mergePdfs } from "./merge";
import type { PdfPage } from "./page";
import { addPage, removePage } from "./pages";
import { savePdf } from "./save";

const reload = (pdf: PdfDocument): PdfDocument => loadPdf(savePdf(pdf));

const place = { x: 10, y: 20, width: 100, height: 20 };

/** A document with a field on each of its pages, which have the value of their number */
function withFields(...names: string[]): PdfDocument {
  const pdf = createPdf();

  for (const [i, name] of names.entries()) {
    const page = addPage(pdf, { size: { width: 200, height: 100 } });

    addTextField(pdf, { name, page, ...place }, { value: String(i) });
  }

  return pdf;
}

const LEFT = "/NeedAppearances true";

/** A document with a field that shows "old" on red, whatever its value is */
const outdated = (name: string, form = "", value = `(${name})`) =>
  loadPdf(
    makePdf({
      objects: {
        ...ONE_PAGE,
        1: `<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]/DA(/F1 8 Tf)/DR 6 0 R${form}>>>>`,
        3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R]>>",
        4: `<</T(${name})/FT/Tx/V${value}/AP<</N 5 0 R>>/Type/Annot/Subtype/Widget/Rect[0 0 100 20]>>`,
        5: streamSource(
          "1 0 0 rg 0 0 100 20 re f /Tx BMC (old) Tj EMC",
          "/Type/XObject/Subtype/Form/BBox[0 0 100 20]",
        ),
        6: "<</Font<</F1<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>>>",
      },
    }),
  );

/** What the fields show, and "viewer" if that is left to the viewer */
function shownIn(pdf: PdfDocument): string[] {
  const again = reload(pdf);
  const fields = getFields(again).map(({ places: [{ dict }] }) => {
    const look = dict.dict("AP")?.get("N");
    const content = look instanceof PdfStream ? textOf(decodeStream(look).data) : "";

    // What is kept of the old drawing is a form in the new one
    return `${/1 0 0 rg| Do/.test(content) ? "red " : ""}${/\((.*)\) Tj/.exec(content)?.[1]}`;
  });

  return again.catalog.dict("AcroForm")?.has("NeedAppearances") ? [...fields, "viewer"] : fields;
}

/** The names of the fields on a page */
const namesOn = (pdf: PdfDocument, page: PdfPage) =>
  getFields(pdf)
    .filter(({ places }) => places.some(item => item.page === page))
    .map(f => f.name);

describe("adding the pages of a document with a form", () => {
  it("takes its fields along, and names those that are there already anew", () => {
    const pdf = withFields("name", "address.city");
    const other = withFields("address.street", "address.city", "phone");
    const { renamedFields } = addPagesFrom(pdf, other);

    // All fields below one name stay together
    expect(renamedFields).toEqual([
      { from: "address.street", to: "address (2).street" },
      { from: "address.city", to: "address (2).city" },
    ]);

    updateField(getTextField(pdf, "address (2).city"), { value: "new" });

    const again = reload(pdf);

    expect(getFormValues(again)).toEqual({
      ...{ name: "0", "address.city": "1" },
      ...{ "address (2).street": "0", "address (2).city": "new", phone: "2" },
    });
    expect(namesOn(again, again.pages[3])).toEqual(["address (2).city"]);
    // The other document stays as it was
    expect(getFormValues(other)).toEqual({
      ...{ "address.street": "0", "address.city": "1", phone: "2" },
    });
  });

  it("takes only the fields of the pages that it takes", () => {
    const other = withFields("a.x", "a.y", "b");
    const pdf = createPdf();

    addPagesFrom(pdf, other, { pages: [2, 1] });

    const again = reload(pdf);

    expect(getFormValues(again)).toEqual({ "a.y": "1", b: "2" });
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
    const first = addButton(
      other,
      { name: "send", ...place },
      { action: { ...submit, fields: names } },
    );
    const second = addButton(
      other,
      { name: "reset", ...place },
      { action: { type: "ResetForm", fields: ["name"] } },
    );
    const action = first.dict.dict("A")!;

    addButton(other, { name: "all", ...place }, { action: { type: "ResetForm" } });
    // Several buttons can do the same, and more than one thing
    addButton(other, { name: "same", ...place }).dict.set("A", other.objects.add(action));
    first.dict.set("A", other.objects.refOf(action));
    action.set("Next", second.dict.raw("A"));
    // Some go in circles
    second.dict.dict("A")!.set("Next", first.dict.raw("A"));

    const pdf = withFields("name", "address.city");

    addPagesFrom(pdf, other);

    const again = reload(pdf);
    const fieldsOf = (dict: PdfDict | undefined) =>
      dict?.array("Fields")?.map(item => (item instanceof PdfString ? item.text : ""));
    const changed = ["name (2)", "address (2).city", "address (2)", "phone", "addressee"];
    const sending = getButton(again, "send").dict.dict("A");

    expect(fieldsOf(sending)).toEqual(changed);
    expect(fieldsOf(sending?.dict("Next"))).toEqual(["name (2)"]);
    expect(fieldsOf(getButton(again, "same").dict.dict("A"))).toEqual(changed);
    expect(fieldsOf(getButton(again, "reset").dict.dict("A"))).toEqual(["name (2)"]);
    expect(getButton(again, "all").dict.dict("A")?.has("Fields")).toBe(false);
    expect(fieldsOf(action)).toEqual(names);
  });

  it("lets buttons empty the same fields as before, also those that were not copied", () => {
    const other = withFields("address.city", "address.zip");
    const place = { page: other.pages[0], x: 10, y: 50, width: 50, height: 20 };
    const fields = ["address.city", "address.zip", "phone"];

    addButton(other, { name: "reset", ...place }, { action: { type: "ResetForm", fields } });

    const pdf = withFields("address.city");

    addPagesFrom(pdf, other, { pages: [0] });

    const names = getButton(reload(pdf), "reset")
      .dict.dict("A")
      ?.array("Fields")
      ?.map(item => (item instanceof PdfString ? item.text : ""));

    // "address.zip" would be a field of the first document, if that had one
    expect(names).toEqual(["address (2).city", "address (2).zip", "phone"]);
  });

  // Only `addPagesFrom()` told it, because it gives the new names
  it("tells the new names where only the document is given", () => {
    const warnings: string[] = [];
    const onWarning = (error: Error) => warnings.push(error.message);
    const names = Array.from({ length: 12 }, (_, i) => `f${i}`);
    const withFile = (name: string): PdfDocument => {
      const pdf = withFields();

      addAttachment(pdf, { name, data: new Uint8Array(1) });

      return pdf;
    };

    mergePdfs([withFields("a"), withFields("b"), withFile("c.txt")], { onWarning });
    expect(warnings).toEqual([]);

    mergePdfs([withFields("a", "b"), withFields("b"), withFields("b")], { onWarning });
    mergePdfs([withFile("a.txt"), withFile("a.txt")], { onWarning });
    mergePdfs([withFields(...names), withFields(...names)], { onWarning });
    extractPages(withFields("a"), [0, 0], { onWarning });

    expect(warnings).toEqual([
      'Form fields have new names, because their names were already taken: "b". The first one is now called "b (2)"',
      'Attachments have new names, because their names were already taken: "a.txt". The first one is now called "a (2).txt"',
      `Form fields have new names, because their names were already taken: ${names
        .slice(0, 10)
        .map(name => `"${name}"`)
        .join(", ")} and others. The first one is now called "f0 (2)"`,
      'Form fields have new names, because their names were already taken: "a". The first one is now called "a (2)"',
    ]);
  });

  it("gives two copies of a page fields of their own", () => {
    // They shared their annotations, so that a change on one page was on the other as well
    const pdf = createPdf();
    const { renamedFields } = addPagesFrom(pdf, withFields("a"), { pages: [0, 0] });

    expect(renamedFields).toEqual([{ from: "a", to: "a (2)" }]);
    updateField(getTextField(pdf, "a"), { value: "first" });
    expect(getFormValues(reload(pdf))).toEqual({ a: "first", "a (2)": "0" });
    removePage(pdf, pdf.pages[0]);
    expect(getFormValues(reload(pdf))).toEqual({ "a (2)": "0" });
  });

  it("lets the buttons of each copy change the fields on their own page", () => {
    // The copies shared what their buttons do, so that all of them emptied the fields of the last one
    const other = withFields("a");
    const { dict } = addButton(other, { name: "reset", page: other.pages[0], ...place });
    const [a, b] = ["a", "b"].map(text => PdfString.ofText(text));
    const hide = (T: PdfValue) => new PdfDict({ S: PdfName.of("Hide"), T });
    const action = new PdfDict({
      S: PdfName.of("ResetForm"),
      Fields: [a],
      Next: [hide(a), hide([a, b])],
    });

    dict.set("A", other.objects.add(action));

    const pdf = createPdf();

    addPagesFrom(pdf, other, { pages: [0, 0] });

    const namesIn = (name: string) => {
      const reset = getButton(reload(pdf), name).dict.dict("A");
      const [one, two] = (reset?.array("Next") ?? []).map(deref) as PdfDict[];
      const textsOf = (values: unknown) =>
        [values].flat().map(item => (item instanceof PdfString ? item.text : item));

      return [reset?.array("Fields"), one.get("T"), two.array("T")].map(textsOf);
    };

    expect(namesIn("reset")).toEqual([["a"], ["a"], ["a", "b"]]);
    expect(namesIn("reset (2)")).toEqual([["a (2)"], ["a (2)"], ["a (2)", "b"]]);
  });

  it("keeps fields that are on no page if it takes all pages", () => {
    const source = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]>>>>",
          4: "<</T(total)/FT/Tx/V(12)>>",
        },
      }),
    );
    const [all, listed, some] = [createPdf(), createPdf(), createPdf()];

    addPage(source);
    addPagesFrom(all, source);
    addPagesFrom(listed, source, { pages: [1, 0] });
    addPagesFrom(some, source, { pages: [0] });
    expect(getFormValues(reload(all))).toEqual({ total: "12" });
    expect(getFormValues(reload(listed))).toEqual({ total: "12" });
    expect(getFields(some).length).toBe(0);
  });

  it("keeps what the form says for all of its fields", () => {
    const font = (name: string) => `<</Font<</F1<</Type/Font/Subtype/Type1/BaseFont/${name}>>>>>>`;
    const form = (name: string, more: string) =>
      loadPdf(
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

    addPagesFrom(pdf, form("Times-Roman", "/DA(0 0 1 rg /F1 8 Tf)/Q 2/NeedAppearances true"));

    const field = getTextField(pdf, "Times-Roman");

    // The name of the font means another one in this document
    expect(field.dict.text("DA")).toBe("0 0 1 rg /F12 8 Tf");
    expect(field.dict.number("Q")).toBe(2);
    const fonts = reload(pdf).catalog.dict("AcroForm")?.dict("DR")?.dict("Font");

    expect(fonts?.dict("F1")?.name("BaseFont")).toBe("Courier");
    expect(fonts?.dict("F12")?.name("BaseFont")).toBe("Times-Roman");
  });

  // The next change drew them as the other form says it for all of its fields: red, and in Courier
  it("keeps the look of fields without a text style", () => {
    const form = (name: string, more = "") =>
      loadPdf(
        makePdf({
          objects: {
            ...ONE_PAGE,
            1: `<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]${more}>>>>`,
            3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R]>>",
            4: `<</T(${name})/FT/Tx/Type/Annot/Subtype/Widget/Rect[0 0 100 20]>>`,
          },
        }),
      );
    const courier = "<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>";
    const look = `/DR<</Font<</Helv ${courier}>>>>/DA(/Helv 10 Tf 1 0 0 rg)`;

    for (const mergeFields of [false, true]) {
      const pdf = form("a", look);

      addPagesFrom(pdf, form("b"), { mergeFields });

      // The same for a place of a field that is there already
      if (mergeFields) {
        addPagesFrom(pdf, form("a"), { mergeFields });
      }

      const again = reload(pdf);

      updateField(getTextField(again, "b"), { value: "New" });

      const { dict } = getTextField(again, "b");
      const fonts = again.catalog.dict("AcroForm")!.dict("DR")!.dict("Font")!;
      const [, name] = /^\/(\w+) 0 Tf 0 0 0 rg$/.exec(dict.text("DA") ?? "") ?? [];

      expect(fonts.dict(name)?.name("BaseFont")).toBe("Helvetica");
      expect(textOf(decodeStream(dict.dict("AP")!.stream("N")!).data)).toContain("0 0 0 rg");

      const [, second] = getTextField(again, "a").places;

      expect(second?.dict.text("DA")).toBe(mergeFields ? dict.text("DA") : undefined);
      // This document says nothing about its fields, so nothing has to be said about this one
      const other = form("c");

      addPagesFrom(other, form("d"));
      expect(getTextField(other, "d").dict.has("DA")).toBe(false);
    }
  });

  it("draws fields that a document leaves to the viewer, which would draw all others anew", () => {
    const pdf = outdated("a");

    // With other edges and check marks than before
    addPagesFrom(pdf, outdated("b", LEFT));
    addPagesFrom(pdf, outdated("c"));
    expect(shownIn(pdf)).toEqual(["red old", "b", "red old"]);

    // It still counts what the file draws around the text
    updateField(getTextField(pdf, "a"), { value: "new" });
    expect(shownIn(pdf)).toEqual(["red new", "b", "red old"]);

    const merged = mergePdfs([outdated("a", LEFT), outdated("b", LEFT), outdated("c")]);

    expect(shownIn(merged)).toEqual(["a", "b", "red old"]);
  });

  it("removes the form in the old format, which some viewers show instead of all fields", () => {
    const pdf = outdated("a", `${LEFT}/XFA(old)`);

    addPagesFrom(pdf, outdated("b", LEFT));
    expect(reload(pdf).catalog.dict("AcroForm")?.has("XFA")).toBe(false);
  });

  it("leaves fields to the viewer if all documents do, or if there are letters without a font", () => {
    const thai = "<FEFF0E01>";

    expect(shownIn(mergePdfs([outdated("a", LEFT)]))).toEqual(["red old", "viewer"]);
    expect(shownIn(mergePdfs([outdated("a", LEFT), outdated("b", LEFT)]))).toEqual([
      ...["red old", "red old", "viewer"],
    ]);
    // Without fields, there is nothing to draw
    expect(shownIn(mergePdfs([outdated("a"), withFields()]))).toEqual(["red old"]);

    for (const documents of [
      [outdated("a"), outdated("b", LEFT, thai)],
      [outdated("b", LEFT, thai), outdated("a")],
    ]) {
      expect(shownIn(mergePdfs(documents))).toEqual(["red old", "red old", "viewer"]);
    }
  });

  it("takes a signature field, but not the signature, which is broken in another document", () => {
    const source = loadPdf(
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
    const pdf = createPdf();

    addPagesFrom(pdf, source);

    const field = getField(reload(pdf), "s");

    expect(field?.type).toBe("signature");
    expect(field?.dict.has("V")).toBe(false);
    expect(getField(source, "s")?.dict.has("V")).toBe(true);
  });
});

describe("adding the pages of a document with comments", () => {
  it("lets annotations refer to each other, and to their new page", () => {
    const source = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R 5 0 R]>>",
          4: "<</Type/Annot/Subtype/Text/Rect[0 0 10 10]/P 3 0 R/Popup 5 0 R/StructParent 1>>",
          5: "<</Type/Annot/Subtype/Popup/Rect[0 0 10 10]/P 3 0 R/Parent 4 0 R>>",
        },
      }),
    );
    const pdf = createPdf();

    addPagesFrom(pdf, source, { pages: [0, 0] });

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
