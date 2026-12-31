/** Fields with the same name that become one, when their documents become one. */

import { makePdf, makeTrueType, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { loadFont } from "../fonts/font";
import {
  addButton,
  addCheckbox,
  addDropdown,
  addListBox,
  addRadioGroup,
  addSignatureField,
  addTextField,
} from "../forms/add-field";
import type { PdfField } from "../forms/field";
import { addFieldPlace } from "../forms/field-place";
import { fillForm, getFormValues } from "../forms/fill-form";
import { setFormFonts } from "../forms/form-fonts";
import { getButton, getField, getFields, getRadioGroup, getTextField } from "../forms/get-fields";
import type { AddTextFieldOptions, PlacedField } from "../forms/new-field";
import { updateField } from "../forms/update-field";
import type { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { deref, PdfDict, PdfName, PdfStream, PdfString, type PdfValue } from "../syntax/values";
import { addPagesFrom } from "./add-pages-from";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { loadPdf } from "./load";
import { mergePdfs } from "./merge";
import type { PdfPage } from "./page";
import { addPage, removePage } from "./pages";
import { savePdf } from "./save";

const reload = (pdf: PdfDocument): PdfDocument => loadPdf(savePdf(pdf));
const BOX = { x: 10, y: 20, width: 100, height: 20 };
const mergeFields = true;
const thai = loadFont(
  makeTrueType([
    { name: ".notdef", width: 500 },
    { chars: "ก", width: 600 },
  ]),
);

/** A document with one page, on which something puts fields */
function form(draw: (pdf: PdfDocument, page: PdfPage) => void, tagged = false): PdfDocument {
  const pdf = createPdf({ tagged });

  draw(pdf, addPage(pdf, { size: { width: 200, height: 100 } }));

  return reload(pdf);
}

/** A document with text fields that have these values */
const texts = (values: Record<string, string>, options: AddTextFieldOptions = {}): PdfDocument =>
  form((pdf, page) => {
    for (const [name, value] of Object.entries(values)) {
      addTextField(pdf, { name, page, ...BOX }, { ...options, value });
    }
  });

/** Merge documents, and give what it warned about as well, but for new names. Those have tests of their own */
function merge(...documents: PdfDocument[]): { pdf: PdfDocument; warnings: string[] } {
  const warnings: string[] = [];
  const pdf = reload(
    mergePdfs(documents, { mergeFields, onWarning: ({ message }) => warnings.push(message) }),
  );

  return { pdf, warnings: warnings.filter(message => !message.includes("have new names")) };
}

/** What each place of a field shows */
const shownBy = (field: PdfField | undefined): Array<string | undefined> =>
  (field?.places ?? []).map(({ dict }) => {
    const looks = dict.dict("AP");
    const state = dict.name("AS");
    const look = looks?.stream("N");

    return look ? /\((.*)\) Tj/.exec(textOf(decodeStream(look).data))?.[1] : state;
  });

const topNames = (pdf: PdfDocument) =>
  (pdf.catalog.dict("AcroForm")?.array("Fields") ?? []).map((_, i, all) =>
    new PdfDict({ item: all[i] }).dict("item")?.text("T"),
  );

describe("fields with the same name", () => {
  it("become one that is at all of their places", () => {
    const { pdf, warnings } = merge(
      texts({ name: "Mali", only: "1" }),
      texts({ name: "Mali", other: "2" }),
      texts({ name: "Mali" }),
    );
    const field = getTextField(pdf, "name");

    expect(warnings).toEqual([]);
    expect(getFormValues(pdf)).toEqual({ name: "Mali", only: "1", other: "2" });
    expect(topNames(pdf)).toEqual(["name", "only", "other"]);
    expect(field.places.map(({ page }) => page)).toEqual([...pdf.pages]);
    expect(shownBy(field)).toEqual(["Mali", "Mali", "Mali"]);

    for (const { dict } of field.places) {
      expect(["T", "V", "FT", "Ff"].filter(key => dict.has(key))).toEqual([]);
      expect(dict.dict("Parent")).toBe(field.dict);
    }

    fillForm(pdf, { name: "Somchai" });
    expect(shownBy(getField(reload(pdf), "name"))).toEqual(["Somchai", "Somchai", "Somchai"]);
    removePage(pdf, pdf.pages[1]);
    expect(getTextField(reload(pdf), "name").places).toHaveLength(2);
  });

  // The button on the page that was removed still counted, so that they became one
  it("stay apart if one of them lost a button with its page", () => {
    const sizes = (): PdfDocument => {
      const pdf = createPdf();
      const button = { x: 10, y: 20, width: 12, height: 12 };
      const options = ["S", "L"].map(value => ({ value, page: addPage(pdf), ...button }));

      addRadioGroup(pdf, { name: "size", options });

      return reload(pdf);
    };
    const other = sizes();

    expect(getFields(other)).toHaveLength(1);
    removePage(other, other.pages[1]);

    const { pdf, warnings } = merge(sizes(), other);

    expect(getFields(pdf).map(({ name, places }) => [name, places.length])).toEqual([
      ["size", 2],
      ["size (2)", 1],
    ]);
    expect(warnings).toEqual([
      'The fields with the name "size" cannot be merged, because they have different options',
    ]);
  });

  it("get other names without the option", () => {
    const pdf = createPdf();

    addPagesFrom(pdf, texts({ name: "Mali" }));

    expect(addPagesFrom(pdf, texts({ name: "Mali" })).renamedFields).toEqual([
      { from: "name", to: "name (2)" },
    ]);
    expect(getFormValues(pdf)).toEqual({ name: "Mali", "name (2)": "Mali" });
  });

  it("have the value of the one that is filled in", () => {
    for (const documents of [
      [texts({ a: "" }), texts({ a: "Mali" }), texts({ a: "" })],
      [texts({ a: "Mali" }), texts({ a: "" }), texts({ a: "Mali" })],
    ]) {
      const { pdf, warnings } = merge(...documents);

      expect(warnings).toEqual([]);
      expect(getFormValues(pdf)).toEqual({ a: "Mali" });
      expect(shownBy(getField(pdf, "a"))).toEqual(["Mali", "Mali", "Mali"]);
      // They go back to it when somebody empties the form
      expect(getField(pdf, "a")?.dict.text("DV")).toBe("Mali");
    }
  });

  it("say what they lose from the other document", () => {
    const fields = (options: AddTextFieldOptions, reset?: PdfValue) => () =>
      form((pdf, page) => {
        const { dict } = addTextField(pdf, { name: "a", page, ...BOX }, options);

        dict.set("DV", reset);
      });
    const plain = fields({});
    const all = fields({ label: "Name", required: true, readOnly: true }, PdfString.ofText("x"));
    const without =
      'The field "a" was merged with another field of the same name, but does not have these settings of the other field:';

    expect(merge(plain(), all()).warnings).toEqual([
      `${without} the label "Name", "required", "readOnly", the value that a reset of the form sets`,
    ]);
    expect(merge(fields({ label: "City" })(), fields({ label: "Name" })()).warnings).toEqual([
      `${without} the label "Name"`,
    ]);
    // Nothing gets lost
    expect(merge(all(), plain()).warnings).toEqual([]);
    expect(merge(all(), all()).warnings).toEqual([]);

    const { required, readOnly, label } = getTextField(merge(all(), plain()).pdf, "a");

    expect([required, readOnly, label]).toEqual([true, true, "Name"]);
  });

  it("keep their values if these differ, and say so", () => {
    const source = texts({ "address.city": "Trang", "address.zip": "92000", name: "Mali" });
    const target = texts({ "address.city": "Krabi", "address.street": "Rama IV", name: "Mali" });
    const warnings: string[] = [];
    const pdf = loadPdf(savePdf(target), { onWarning: error => warnings.push(error.message) });

    const { renamedFields } = addPagesFrom(pdf, source, { mergeFields });
    const again = reload(pdf);

    expect(renamedFields).toEqual([{ from: "address.city", to: "address (2).city" }]);
    expect(warnings).toEqual([
      'The fields with the name "address.city" cannot be merged, because they have different values',
    ]);
    // Names that others are below are one as well, at every level. The others get the same name as
    // without the option, so that nothing gets into a group that did not have it
    const deep = merge(
      texts({ "a.b.c": "1", "a.d": "3" }),
      texts({ "a.b.c": "2", "a.d": "3" }),
    ).pdf;

    expect(getFormValues(deep)).toEqual({ "a.b.c": "1", "a (2).b.c": "2", "a.d": "3" });
    expect(getFormValues(merge(deep, texts({ "a.b.c": "2", "a.e": "4" })).pdf)).toEqual({
      ...{ "a.b.c": "1", "a (2).b.c": "2", "a (3).b.c": "2", "a.d": "3", "a.e": "4" },
    });
    expect(topNames(again)).toEqual(["address", "name", "address (2)"]);
    expect(getFormValues(again)).toEqual({
      ...{ "address.city": "Krabi", "address.street": "Rama IV", name: "Mali" },
      ...{ "address (2).city": "Trang", "address.zip": "92000" },
    });
  });

  it("stay apart if people could not fill them in in the same way", () => {
    const options = ["a", "b"];
    const button = { y: 10, width: 10, height: 10 };
    const script = (text: string) => (pdf: PdfDocument, page: PdfPage) => {
      const field = addTextField(pdf, { name: "x", page, ...BOX });
      const action = new PdfDict({ S: PdfName.of("JavaScript"), JS: PdfString.ofText(text) });

      field.dict.set("AA", new PdfDict({ C: action }));
    };
    const radio =
      (...values: string[]) =>
      (pdf: PdfDocument, page: PdfPage) =>
        addRadioGroup(pdf, {
          name: "x",
          options: values.map((value, i) => ({ ...button, page, x: 20 * i, value })),
        });
    const text = (more: AddTextFieldOptions) => (pdf: PdfDocument, page: PdfPage) =>
      addTextField(pdf, { name: "x", page, ...BOX }, more);
    const place = (page: PdfPage): PlacedField => ({ name: "x", page, ...BOX });
    const cases: Array<[why: string, ...Array<(pdf: PdfDocument, page: PdfPage) => unknown>]> = [
      ["of different types", text({}), (pdf, page) => addCheckbox(pdf, place(page))],
      ["of different types", text({}), text({ multiline: true })],
      ["of different types", text({ maxLength: 5 }), text({ maxLength: 6 })],
      [
        "different options",
        (pdf, page) => addDropdown(pdf, { ...place(page), options }),
        (pdf, page) => addDropdown(pdf, { ...place(page), options: ["a", "c"] }),
      ],
      ["different options", radio("a", "b"), radio("a", "c")],
      ["scripts are different", script("sum of a"), script("sum of b")],
      ["different values", text({ value: "a" }), text({ value: "A" })],
      [
        "a signature field",
        (pdf, page) => addSignatureField(pdf, { name: "x", page }, BOX),
        (pdf, page) => addSignatureField(pdf, { name: "x", page }, BOX),
      ],
    ];

    for (const [why, one, other] of cases) {
      const documents = [form(one), form(other)] as const;
      const { pdf, warnings } = merge(...documents);

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(why);
      expect(getFields(pdf).map(({ name }) => name)).toEqual(["x", "x (2)"]);
      expect([getField(pdf, "x"), getField(pdf, "x (2)")].map(field => field?.value)).toEqual(
        documents.map(document => getField(document, "x")?.value),
      );
    }

    const { pdf, warnings } = merge(form(script("sum")), form(script("sum")));

    expect(warnings).toEqual([]);
    // Once for the field, and not for each place
    expect(getField(pdf, "x")?.dict.dict("AA")?.has("C")).toBe(true);
    expect(getField(pdf, "x")?.places.map(({ dict }) => dict.has("AA"))).toEqual([false, false]);
    expect(merge(form(radio("a", "b")), form(radio("b", "a"))).warnings).toEqual([]);
  });

  it("become one for all other kinds as well", () => {
    const options = ["a", { value: "b", label: "Bangkok" }];
    const make = (isFilled: boolean) =>
      form((pdf, page) => {
        const place = { page, ...BOX };

        addDropdown(pdf, { name: "city", options, ...place }, isFilled ? { value: "b" } : {});
        addListBox(
          pdf,
          { name: "list", options, ...place },
          { multiple: true, value: isFilled ? ["a", "b"] : [] },
        );
        addCheckbox(pdf, { name: "agree", ...place }, { value: isFilled });
        addButton(pdf, { name: "print", ...place }, { text: "Print", action: { type: "Print" } });
      });
    const values = { city: "b", list: ["a", "b"], agree: true };

    for (const documents of [
      [make(true), make(false)],
      [make(false), make(true)],
    ]) {
      const { pdf, warnings } = merge(...documents);

      expect(warnings).toEqual([]);
      expect(getFormValues(pdf)).toEqual(values);
      expect(shownBy(getField(pdf, "city"))).toEqual(["Bangkok", "Bangkok"]);
      expect(shownBy(getField(pdf, "agree"))).toEqual(["Yes", "Yes"]);
      expect(getField(pdf, "list")?.dict.array("I")).toEqual([0, 1]);
      expect(getButton(pdf, "print").places.map(({ dict }) => dict.dict("A")?.name("N"))).toEqual([
        "Print",
        "Print",
      ]);
    }
  });
});

/** A form that another program made: buttons with these states and values, one of which is on */
function buttons(
  states: string[],
  { values, on = "Off", flags = 0 }: { values?: string[]; on?: string; flags?: number } = {},
): PdfDocument {
  const look = "/Type/XObject/Subtype/Form/BBox[0 0 10 10]";
  const kids = states.map((state, i) => [
    10 + i,
    `<</Type/Annot/Subtype/Widget/Parent 4 0 R/Rect[${20 * i} 0 ${20 * i + 10} 10]` +
      `/AS/${state === on ? on : "Off"}/AP<</N<</${state} 5 0 R/Off 6 0 R>>>>>>`,
  ]);
  const refs = states.map((_, i) => `${10 + i} 0 R`).join(" ");
  const list = values ? `/Opt[${values.map(value => `(${value})`).join("")}]` : "";

  return loadPdf(
    makePdf({
      objects: {
        ...ONE_PAGE,
        1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]>>>>",
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[${refs}]>>`,
        4: `<</T(x)/FT/Btn/Ff ${flags}/V/${on}/Kids[${refs}]${list}>>`,
        5: streamSource("1 0 0 rg 0 0 10 10 re f", look),
        6: streamSource("0 0 10 10 re S", look),
        ...Object.fromEntries(kids),
      },
    }),
  );
}

describe("buttons with the same name", () => {
  const RADIO = 1 << 15;

  it("go on together with those that have the same value", () => {
    const values = ["post", "pickup"];
    const { pdf, warnings } = merge(
      buttons(["0", "1"], { values, flags: RADIO }),
      // The same values, with other names for their states
      buttons(["one", "two"], { values: ["pickup", "post"], on: "two", flags: RADIO }),
      buttons(["pickup", "post"], { flags: RADIO }),
    );
    const group = getRadioGroup(pdf, "x");

    expect(warnings).toEqual([]);
    expect([group.options.map(({ value }) => value), group.value]).toEqual([values, "post"]);
    expect(shownBy(group)).toEqual(["0", "Off", "Off", "0", "Off", "0"]);
    // The drawings are those of the files
    expect(group.places.map(({ dict }) => dict.dict("AP")?.dict("N")?.keys().sort())).toEqual(
      ["0", "1", "1", "0", "1", "0"].map(state => [state, "Off"]),
    );
    expect((group.dict.number("Ff") ?? 0) & (1 << 25)).toBe(1 << 25);
    expect(group.dict.array("Opt")).toHaveLength(6);

    updateField(group, { value: "pickup" });
    expect(shownBy(getField(reload(pdf), "x"))).toEqual(["Off", "1", "1", "Off", "1", "Off"]);

    // Nothing is drawn or switched if both are the same
    const { pdf: same } = merge(
      buttons(["0", "1"], { values, on: "0", flags: RADIO }),
      buttons(["one", "two"], { values: ["pickup", "post"], on: "two", flags: RADIO }),
    );

    expect(shownBy(getField(same, "x"))).toEqual(["0", "Off", "Off", "0"]);

    // Also in the same document, where the first field changes while it is copied
    addPagesFrom(same, same, { pages: [0], mergeFields });
    expect(shownBy(getField(reload(same), "x"))).toEqual(["0", "Off", "Off", "0", "0", "Off"]);
  });

  it("go back to the same one when somebody empties the form", () => {
    const values = ["post", "pickup"];
    const group = (states: string[], of: string[], reset?: string, on?: string) => {
      const pdf = buttons(states, { values: of, on, flags: RADIO });

      getField(pdf, "x")?.dict.set("DV", reset === undefined ? undefined : PdfName.of(reset));

      return pdf;
    };
    const first = (reset?: string, on?: string) => group(["0", "1"], values, reset, on);
    const other = (reset?: string, on?: string) =>
      group(["one", "two"], ["pickup", "post"], reset, on);
    const lost = [
      'The field "x" was merged with another field of the same name, but does not have these settings of the other field: the value that a reset of the form sets',
    ];

    // Both are "post"
    expect(merge(first("0"), other("two")).warnings).toEqual([]);
    expect(merge(first("0"), other("one")).warnings).toEqual(lost);
    expect(merge(first("0"), other("Off")).warnings).toEqual([]);
    expect(merge(first(), other("one", "two")).warnings).toEqual(lost);
    expect(merge(first("1"), other("two", "two")).warnings).toEqual(lost);

    // Together with the value, by the name that the state has here
    const { pdf, warnings } = merge(first(), other("two", "two"));

    expect(warnings).toEqual([]);
    expect(getField(pdf, "x")?.dict.name("DV")).toBe("0");
  });

  it("keep the one that is on", () => {
    const { pdf, warnings } = merge(
      buttons(["a", "b"], { on: "b" }),
      buttons(["a", "b"]),
      buttons(["b", "a"], { on: "b" }),
    );

    expect(warnings).toEqual([]);
    expect(shownBy(getField(pdf, "x"))).toEqual(["Off", "b", "Off", "b", "b", "Off"]);
    expect(
      getField(pdf, "x")?.places.map(({ dict }) => dict.dict("AP")?.dict("N")?.keys().sort()),
    ).toEqual(["a", "b", "a", "b", "b", "a"].map(state => ["Off", state]));
  });

  it("stay apart if they mean something else", () => {
    // Both are on, but one says "female" and the other "male"
    for (const [one, other, why] of [
      [buttons(["f"], { on: "f" }), buttons(["m"], { on: "m" }), "different options"],
      [buttons(["f", "m"], { on: "f" }), buttons(["f", "m"], { on: "m" }), "different values"],
    ] as const) {
      const { pdf, warnings } = merge(one, other);

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(why);
      expect([shownBy(getField(pdf, "x")), shownBy(getField(pdf, "x (2)"))]).toEqual([
        shownBy(getField(one, "x")),
        shownBy(getField(other, "x")),
      ]);
    }
  });
});

describe("files of other programs", () => {
  const FONT = (name: string) => `<</Type/Font/Subtype/Type1/BaseFont/${name}>>`;

  /** A field that shows "old" on red, whatever its value is */
  const outdated = (value: string, more = "", field = "") =>
    loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: `<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]/DR 6 0 R${more}>>>>`,
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R]>>",
          4: `<</T(a)/V${value}/AP<</N 5 0 R>>/Type/Annot/Subtype/Widget/Rect[0 0 100 20]${field || "/FT/Tx"}>>`,
          5: streamSource(
            "1 0 0 rg 0 0 100 20 re f /Tx BMC (old) Tj EMC",
            "/Type/XObject/Subtype/Form/BBox[0 0 100 20]",
          ),
          6: `<</Font<</F1${FONT("Courier")}>>>>`,
        },
      }),
    );
  const LEFT = "/NeedAppearances true";
  const isLeft = (pdf: PdfDocument) => pdf.catalog.dict("AcroForm")?.has("NeedAppearances");

  it("keep what they show if nothing changes it", () => {
    expect(shownBy(getField(merge(outdated("(1)"), outdated("(1)")).pdf, "a"))).toEqual([
      "old",
      "old",
    ]);

    const pdf = outdated("(1)");

    addPagesFrom(pdf, pdf, { pages: [0], mergeFields });
    expect(shownBy(getField(pdf, "a"))).toEqual(["old", "old"]);

    // The first one is empty, so that it has to show the value of the second one, which shows it already
    expect(shownBy(getField(merge(outdated("()"), outdated("(1)")).pdf, "a"))).toEqual([
      "1",
      "old",
    ]);
  });

  it("are drawn if one of them leaves that to the viewer", () => {
    const { pdf } = merge(outdated("(1)"), outdated("(1)", LEFT));

    // Only what the viewer would have drawn
    expect(shownBy(getField(pdf, "a"))).toEqual(["old", "1"]);
    expect(isLeft(pdf)).toBe(false);

    const { pdf: other } = merge(outdated("(1)", LEFT), outdated("(1)"));

    expect(shownBy(getField(other, "a"))).toEqual(["1", "old"]);
    expect(isLeft(other)).toBe(false);
  });

  it("are left to the viewer if there are letters without a font", () => {
    for (const [one, other, isOld] of [
      [outdated("()"), outdated("<FEFF0E01>"), [false, true]],
      [outdated("<FEFF0E01>"), outdated("()"), [true, false]],
      [outdated("<FEFF0E01>"), outdated("<FEFF0E01>", LEFT), [true, false]],
    ] as const) {
      const warnings: string[] = [];
      const onWarning = ({ message }: PdfError) => warnings.push(message);
      const pdf = mergePdfs([one, other], { mergeFields, onWarning });

      // It was silent, although viewers draw all fields again then, and this can look different
      expect(warnings).toEqual([
        'The field "a" has letters that its font does not have, so viewers draw all fields of the form themselves. ' +
          "To draw them with Kradat, use setFormFonts()",
      ]);
      expect(getFormValues(pdf)).toEqual({ a: "ก" });
      expect(getField(pdf, "a")?.places).toHaveLength(2);
      expect(isLeft(pdf)).toBe(true);

      setFormFonts(pdf, [thai]);
      expect(shownBy(getField(pdf, "a")).map(text => text === "old")).toEqual([...isOld]);
      expect(isLeft(pdf)).toBe(false);
    }
  });

  it("keep how the text looks at each place", () => {
    const courier = outdated("(1)", "/DA(/F1 8 Tf 1 0 0 rg)/Q 2");
    const times = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: `<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]/DR<</Font<</F1${FONT("Times-Roman")}>>>>/DA(/F1 9 Tf)>>>>`,
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[5 0 R]>>",
          // Said for the field, and not for its place
          4: "<</T(a)/FT/Tx/Q 1/DA(/F1 12 Tf)/Kids[5 0 R]>>",
          5: "<</Parent 4 0 R/Type/Annot/Subtype/Widget/Rect[0 0 100 20]>>",
        },
      }),
    );
    const { pdf } = merge(courier, times);
    const field = getTextField(pdf, "a");
    const fonts = pdf.catalog.dict("AcroForm")?.dict("DR")?.dict("Font");

    expect(field.places.map(({ dict }) => dict.text("DA") ?? field.dict.text("DA"))).toEqual([
      "/F1 8 Tf 1 0 0 rg",
      "/F12 12 Tf",
    ]);
    expect(field.places.map(({ dict }) => dict.number("Q") ?? field.dict.number("Q"))).toEqual([
      2, 1,
    ]);
    expect(fonts?.dict("F1")?.name("BaseFont")).toBe("Courier");
    expect(fonts?.dict("F12")?.name("BaseFont")).toBe("Times-Roman");
    expect(shownBy(field)).toEqual(["old", "1"]);
  });

  it("keep how the text looks if they get into a group of the other form", () => {
    const other = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]/Q 2/DA(/Helv 7 Tf)>>>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[5 0 R]>>",
          4: "<</T(n)/Kids[5 0 R]>>",
          5: "<</T(b)/Parent 4 0 R/FT/Tx/Type/Annot/Subtype/Widget/Rect[0 0 100 20]>>",
        },
      }),
    );
    const { dict } = getTextField(merge(texts({ "n.a": "1" }), other).pdf, "n.b");

    expect([dict.number("Q"), dict.text("DA")]).toEqual([2, "/Helv 7 Tf"]);
  });

  /** Two pages, with one field of the same group on each of them */
  const inGroup = (form: string, group = "") =>
    loadPdf(
      makePdf({
        objects: {
          1: `<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]${form}>>>>`,
          2: "<</Type/Pages/Count 2/Kids[3 0 R 7 0 R]>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[5 0 R]>>",
          4: `<</T(n)/Kids[5 0 R 6 0 R]${group}>>`,
          5: "<</T(a)/Parent 4 0 R/FT/Tx/Type/Annot/Subtype/Widget/Rect[0 0 100 20]>>",
          6: "<</T(b)/Parent 4 0 R/FT/Tx/Type/Annot/Subtype/Widget/Rect[0 0 100 20]>>",
          7: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[6 0 R]>>",
        },
      }),
    );
  /** What is said for a field, by itself, by those above it, or by the form */
  const said = (pdf: PdfDocument, name: string, key: string) => {
    let dict = getField(pdf, name)?.places[0].dict;

    while (dict && !dict.has(key)) {
      dict = dict.dict("Parent");
    }

    const value = (dict ?? pdf.catalog.dict("AcroForm"))?.get(key);

    return value instanceof PdfString ? value.text : value;
  };

  // The group got what the form says about texts, and was then taken for more than a name for others
  it("stay in their group if the pages are added one by one", () => {
    for (const [form, group] of [
      ["/DA(/Helv 0 Tf 0 g)", ""],
      ["/Q 1", ""],
      ["", "/DA(/Helv 0 Tf 0 g)/Q 1"],
    ]) {
      const source = inGroup(form, group);
      const pdf = createPdf();

      for (const page of [0, 1]) {
        expect(addPagesFrom(pdf, source, { pages: [page], mergeFields }).renamedFields).toEqual([]);
      }

      expect(Object.keys(getFormValues(pdf))).toEqual(["n.a", "n.b"]);

      for (const key of ["DA", "Q"]) {
        expect(said(pdf, "n.b", key)).toEqual(said(source, "n.b", key));
      }
    }
  });

  // Their form said nothing, and that of the other document says something else
  it("begin at the left if they did before", () => {
    for (const [form, group] of [
      ["/Q 2", ""],
      ["", "/Q 2"],
    ]) {
      const first = inGroup(form, group);

      addPagesFrom(first, inGroup(""), { pages: [0] });
      addPagesFrom(first, inGroup(""), { pages: [0], mergeFields });

      expect(said(first, "n.b", "Q")).toBe(2);
      expect(said(first, "n (2).a", "Q") ?? 0).toBe(0);
      expect(getField(first, "n.a")?.places[1].dict.number("Q")).toBe(0);
    }
  });

  it("can have values that nobody could choose", () => {
    const list = "/FT/Ch/Ff 131072/Opt[(a)(b)]";

    for (const [one, other] of [
      [outdated("()", "", list), outdated("(gone)", "", list)],
      [outdated("(gone)", "", list), outdated("()", "", list)],
      [outdated("()", "", "/FT/Tx/MaxLen 2"), outdated("(gone)", "", "/FT/Tx/MaxLen 2")],
    ] as const) {
      const { pdf, warnings } = merge(one, other);

      expect(warnings).toEqual([]);
      expect(getFormValues(pdf)).toEqual({ a: "gone" });
      expect(shownBy(getField(pdf, "a"))).toHaveLength(2);
    }

    const { pdf } = merge(buttons(["a", "b"]), buttons(["a", "b"], { on: "gone" }));

    expect(getFormValues(pdf)).toEqual({ x: "gone" });
    expect(shownBy(getField(pdf, "x"))).toEqual(["Off", "Off", "Off", "Off"]);
  });

  it("keep what the fields above them say", () => {
    // Its fields have their kind, and that nobody can change them, from the one above
    const above = (name: string, more = "/FT/Btn/Ff 1") =>
      loadPdf(
        makePdf({
          objects: {
            ...ONE_PAGE,
            1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]>>>>",
            3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[5 0 R]>>",
            4: `<</T(a)/Kids[5 0 R]${more}>>`,
            5: `<</T(${name})/Parent 4 0 R/Type/Annot/Subtype/Widget/Rect[0 0 100 20]>>`,
          },
        }),
      );
    const fieldsOf = (pdf: PdfDocument) =>
      getFields(pdf).map(({ name, type, readOnly }) => [name, type, readOnly]);

    expect(fieldsOf(merge(texts({ "a.x": "1" }), above("y")).pdf)).toEqual([
      ["a.x", "text", false],
      ["a (2).y", "checkbox", true],
    ]);
    expect(fieldsOf(merge(above("y"), texts({ "a.x": "1" })).pdf)).toEqual([
      ["a.y", "checkbox", true],
      ["a (2).x", "text", false],
    ]);
  });

  it("let actions name the field that is left, also with its object", () => {
    const source = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R 6 0 R]>>>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[5 0 R 6 0 R]>>",
          4: "<</T(a)/FT/Tx/V(1)/Kids[5 0 R]>>",
          5: "<</Parent 4 0 R/Type/Annot/Subtype/Widget/Rect[0 0 100 20]>>",
          6:
            "<</T(reset)/FT/Btn/Ff 65536/Type/Annot/Subtype/Widget/Rect[0 0 100 20]" +
            "/A<</S/ResetForm/Fields[4 0 R]>>>>",
        },
      }),
    );
    const { pdf } = merge(texts({ a: "1" }), source);
    const [item] = getButton(pdf, "reset").dict.dict("A")?.array("Fields") ?? [];

    expect(deref(item)).toBe(getTextField(pdf, "a").dict);
  });

  it("keep the fields that are below one with a value", () => {
    const widget = "/Type/Annot/Subtype/Widget/Rect[0 0 100 20]";
    const damaged = () =>
      loadPdf(
        makePdf({
          objects: {
            ...ONE_PAGE,
            1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]>>>>",
            3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R 5 0 R]>>",
            4: `<</T(a)/FT/Tx/V(1)/Kids[5 0 R]${widget}>>`,
            5: `<</T(x)/Parent 4 0 R/V(2)${widget}>>`,
          },
        }),
      );
    const { pdf, warnings } = merge(damaged(), damaged());

    // What is below it can be one, but not the field itself
    expect(warnings).toEqual([
      'The fields with the name "a" cannot be merged, because one of them has other fields below it',
    ]);
    expect(getFormValues(pdf)).toEqual({ a: "1", "a.x": "2", "a (2)": "1" });
    expect(getField(pdf, "a.x")?.places).toHaveLength(2);

    // It can get another place, but not lose what is below it
    expect(getFormValues(merge(damaged(), texts({ a: "1" })).pdf)).toEqual({ a: "1", "a.x": "2" });
  });

  it("can have a value that is on no page", () => {
    const hidden = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]>>>>",
          4: "<</T(a)/FT/Tx/V(12)>>",
        },
      }),
    );

    for (const documents of [
      [hidden, texts({ a: "" })],
      [texts({ a: "" }), hidden],
    ]) {
      const { pdf, warnings } = merge(...documents);

      expect(warnings).toEqual([]);
      expect(getFields(pdf)).toHaveLength(1);
      expect(shownBy(getField(pdf, "a"))).toEqual(["12"]);
    }
  });
});

describe("what belongs to the fields", () => {
  it("leads to the ones that are left", () => {
    const send = (pdf: PdfDocument, page: PdfPage) => {
      const names = ["a", "b", "c.d"];

      for (const name of names) {
        addTextField(
          pdf,
          { name, page, ...BOX },
          { value: name === "b" ? String(page.width) : "" },
        );
      }

      addButton(
        pdf,
        { name: "reset", page, ...BOX },
        { action: { type: "ResetForm", fields: ["a", "b", "c"] } },
      );
    };
    const other = createPdf();

    send(other, addPage(other, { size: { width: 300, height: 100 } }));

    const { pdf, warnings } = merge(form(send), other);
    const fieldsOf = (action: PdfDict | undefined) =>
      action?.array("Fields")?.map(item => (item instanceof PdfString ? item.text : ""));

    expect(warnings).toHaveLength(1);
    expect(Object.keys(getFormValues(pdf))).toEqual(["a", "b", "c.d", "b (2)"]);
    // Each button empties those of its own page
    expect(getButton(pdf, "reset").places.map(({ dict }) => fieldsOf(dict.dict("A")))).toEqual([
      ["a", "b", "c"],
      ["a", "b (2)", "c"],
    ]);
  });

  it("leads to all parts of a group that is not one anymore", () => {
    const place = "/Type/Annot/Subtype/Widget/Rect[0 0 50 20]";
    const source = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R 7 0 R 8 0 R 9 0 R]>>>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[5 0 R 6 0 R 7 0 R 8 0 R 9 0 R]>>",
          4: "<</T(n)/Kids[5 0 R 6 0 R]>>",
          5: `<</T(a)/Parent 4 0 R/FT/Tx/V(1)${place}>>`,
          6: `<</T(b)/Parent 4 0 R/FT/Tx/V(2)${place}>>`,
          7: `<</T(byName)/FT/Btn/Ff 65536${place}/A<</S/Hide/T(n)>>>>`,
          8: `<</T(byObject)/FT/Btn/Ff 65536${place}/A<</S/ResetForm/Fields[4 0 R 5 0 R]>>>>`,
          9: `<</T(itself)/FT/Btn/Ff 65536${place}/A<</S/Hide/T 9 0 R>>>>`,
        },
      }),
    );
    const actionsIn = (pdf: PdfDocument, name: string) => getButton(pdf, name).dict.dict("A");
    const namesIn = (value: PdfValue | undefined) => {
      const list = deref(value);

      return (Array.isArray(list) ? list : [value]).map(item => {
        const target = deref(item);

        return target instanceof PdfString
          ? target.text
          : getFields(pdf).find(({ dict }) => dict === target)?.name;
      });
    };
    // Only "n.b" cannot be one
    const { pdf } = merge(texts({ "n.a": "1", "n.b": "7" }), source);

    expect(Object.keys(getFormValues(pdf))).toEqual(["n.a", "n.b", "n (2).b"]);
    expect(namesIn(actionsIn(pdf, "byName")?.raw("T"))).toEqual(["n.a", "n (2).b"]);
    expect(namesIn(actionsIn(pdf, "byObject")?.raw("Fields"))).toEqual(["n.a", "n (2).b", "n.a"]);
    expect(namesIn(actionsIn(pdf, "itself")?.raw("T"))).toEqual(["itself"]);

    // If all of them are one, or none of them, the object of the group is that of the first form
    for (const other of [texts({ "n.a": "1", "n.b": "2" }), texts({ "n.c": "1" })]) {
      const { pdf: same } = merge(other, source);
      const [group] = actionsIn(same, "byObject")?.array("Fields") ?? [];

      expect(topNames(same).slice(0, 2)).toEqual(["n", "byName"]);
      expect(getField(same, "n.a")?.dict.dict("Parent")).toBe(deref(group) as PdfDict);
    }
  });

  it("hides only the place that it did", () => {
    const pdf = form((pdf, page) => {
      const { dict } = addTextField(pdf, { name: "a", page, ...BOX }, { value: "1" });
      const button = addButton(pdf, { name: "hide", page, ...BOX }, { text: "Hide" });

      button.dict.set("A", new PdfDict({ S: PdfName.of("Hide"), T: pdf.objects.refOf(dict) }));
    });
    const { pdf: merged } = merge(texts({ a: "1" }), pdf);
    const hidden = getButton(merged, "hide").dict.dict("A")?.dict("T");

    expect(getTextField(merged, "a").places.map(({ dict }) => dict === hidden)).toEqual([
      false,
      true,
    ]);
  });

  it("is in the tags of its page", () => {
    const tagged = () =>
      form((pdf, page) => {
        addTextField(pdf, { name: "a", page, ...BOX }, { label: "Name" });
      }, true);
    const { pdf } = merge(tagged(), tagged());
    const numbers = getField(pdf, "a")?.places.map(({ dict }) => dict.number("StructParent"));
    const tree = pdf.catalog.dict("StructTreeRoot")?.dict("ParentTree");

    expect(new Set(numbers).size).toBe(2);
    expect(numbers).not.toContain(undefined);
    expect(tree?.array("Nums") ?? tree?.array("Kids")).toBeDefined();
  });

  it("is the same for copies of a page in one document", () => {
    const pdf = texts({ a: "1" });
    const filled = getTextField(pdf, "a");

    expect(addPagesFrom(pdf, pdf, { pages: [0, 0], mergeFields }).renamedFields).toEqual([]);
    expect(pdf.pages).toHaveLength(3);

    const field = getTextField(pdf, "a");

    expect(field.places.map(({ page }) => page)).toEqual([...pdf.pages]);
    updateField(field, { value: "2" });
    expect(filled.value).toBe("2");
    expect(shownBy(getField(reload(pdf), "a"))).toEqual(["2", "2", "2"]);

    const fresh = createPdf();

    addPagesFrom(fresh, texts({ a: "1", "b.c": "2" }), { pages: [0, 0], mergeFields });
    expect(getFormValues(reload(fresh))).toEqual({ a: "1", "b.c": "2" });
    expect(getFields(fresh).map(({ places }) => places.length)).toEqual([2, 2]);
  });

  it("is on each of the pages for fields that were at several places before", () => {
    const twice = () => {
      const pdf = texts({ a: "1" });

      addFieldPlace(getTextField(pdf, "a"), { ...BOX, y: 60, page: pdf.pages[0] });

      return pdf;
    };
    const { pdf, warnings } = merge(twice(), twice());

    expect(warnings).toEqual([]);
    expect(getField(pdf, "a")?.places.map(({ page, box }) => [page, box.y])).toEqual([
      [pdf.pages[0], 20],
      [pdf.pages[0], 60],
      [pdf.pages[1], 20],
      [pdf.pages[1], 60],
    ]);
  });

  it("does not change the document that it comes from", () => {
    const [one, other] = [texts({ a: "" }), texts({ a: "1" })];
    // A part of the ID is new in each file
    const contentsOf = () =>
      [one, other].map(pdf => textOf(savePdf(pdf)).replace(/\/ID\[.*?\]/g, ""));
    const before = contentsOf();

    merge(one, other);
    expect(contentsOf()).toEqual(before);
  });
});
