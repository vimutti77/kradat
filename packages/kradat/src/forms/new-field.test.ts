/** Adding fields to pages. */

import { makePdf, makeTrueType, ONE_PAGE, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addPagesFrom } from "../document/add-pages-from";
import { createPdf, type CreatePdfOptions } from "../document/create";
import type { PdfDocument } from "../document/document";
import { flattenPdf } from "../document/flatten";
import { loadPdf } from "../document/load";
import type { PdfPage } from "../document/page";
import { addPage, removePage } from "../document/pages";
import { savePdf } from "../document/save";
import { loadFont } from "../fonts/font";
import { decodeStream } from "../syntax/filters";
import type { PdfDict } from "../syntax/values";
import { extractText } from "../text/extract-text";
import {
  addButton,
  addCheckbox,
  addDropdown,
  addListBox,
  addRadioGroup,
  addSignatureField,
  addTextField,
} from "./add-field";
import type { PdfField } from "./field";
import { addFieldPlace } from "./field-place";
import { fillForm, getFormValues } from "./fill-form";
import {
  getDropdown,
  getField,
  getFields,
  getListBox,
  getRadioGroup,
  getTextField,
} from "./get-fields";
import type { AddTextFieldOptions } from "./new-field";
import { removeField } from "./remove-field";
import { updateField } from "./update-field";

const reload = (pdf: PdfDocument): PdfDocument => loadPdf(savePdf(pdf));

function newPage(
  rotation: 0 | 90 = 0,
  options?: CreatePdfOptions,
): { pdf: PdfDocument; page: PdfPage } {
  const pdf = createPdf(options);

  return { pdf, page: addPage(pdf, { size: { width: 200, height: 100 }, rotation }) };
}

const place = { x: 10, y: 20, width: 100, height: 20 };

/** What draws a field, or one of its states */
function contentOf(pdf: PdfDocument, field: PdfField, state?: string): string {
  // Fonts are complete only then
  savePdf(pdf);

  const looks = field.places[0].dict.dict("AP");
  const look = state === undefined ? looks?.stream("N") : looks?.dict("N")?.stream(state);

  return look ? textOf(decodeStream(look).data) : "";
}

describe("new fields", () => {
  it("have the same order as in the file, also after others were removed", () => {
    const { pdf, page } = newPage();
    const names = () => getFields(pdf).map(({ name }) => name);
    const add = (name: string) => addTextField(pdf, { name, page, ...place });

    add("a.x");
    add("b");
    // In the file, this comes before "b"
    add("a.y");
    expect(getFields(pdf).length).toBe(3);
    expect(names()).toEqual(["a.x", "a.y", "b"]);

    const removed = getField(pdf, "a.x")!;

    removeField(pdf, removed);
    removeField(pdf, getField(pdf, "a.y")!);
    // Now that nothing is below it, the name is free
    add("a");
    // Another field has not become this one
    removeField(pdf, removed);
    add("c.x");
    expect(names()).toEqual(["b", "a", "c.x"]);
    expect(getFields(reload(pdf)).map(({ name }) => name)).toEqual(names());
    expect(() => add("a.x")).toThrow('already has a field "a"');
    expect(() => add("c")).toThrow('already has a field "c.x"');
    expect(names()).toHaveLength(3);
  });

  // The file did not say how far the lines are apart, so they moved when somebody only corrected a letter
  it("have the same lines after the file is loaded", () => {
    const { pdf, page } = newPage();
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 500 },
        { chars: "a", width: 600, box: [0, 0, 500, 700] },
        { chars: "b", width: 600, box: [0, 0, 500, 700] },
      ]),
      { subset: false },
    );
    const lines = (of: PdfDocument) => {
      fillForm(of, { notes: "a\nb\na" });

      return contentOf(of, getField(of, "notes")!).match(/^.* T[dDm]$/gm);
    };

    addTextField(
      pdf,
      { name: "notes", page, ...place, height: 60 },
      { value: "a", multiline: true, fontSize: 10, font },
    );

    const again = reload(pdf);
    const expected = lines(pdf);

    expect(expected).toHaveLength(3);
    expect(lines(again)).toEqual(expected);
  });

  it("come back with their values, places and flags", () => {
    const { pdf, page } = newPage();

    addTextField(
      pdf,
      { name: "name", page, ...place },
      { value: "Somchai", label: "Your name", required: true },
    );
    addTextField(
      pdf,
      { name: "notes", page, ...place },
      { value: "a\nb", multiline: true, readOnly: true },
    );
    addCheckbox(pdf, { name: "agree", page, ...place }, { value: true });
    addRadioGroup(
      pdf,
      {
        name: "size",
        options: [
          { page, ...place, value: "เล็ก" },
          { page, ...place, y: 50, value: "ใหญ่" },
        ],
      },
      { value: "ใหญ่" },
    );
    addDropdown(
      pdf,
      { name: "country", page, ...place, options: [{ value: "TH", label: "Thailand" }, "Laos"] },
      { value: "TH", editable: true },
    );
    addListBox(
      pdf,
      { name: "days", page, ...place, options: ["Mon", "Tue", "Wed"] },
      { multiple: true, value: ["Mon", "Wed"] },
    );

    const again = reload(pdf);

    expect(getFormValues(again)).toEqual({
      ...{ name: "Somchai", notes: "a\nb", agree: true, size: "ใหญ่", country: "TH" },
      days: ["Mon", "Wed"],
    });
    expect(
      getFields(again)
        .map(({ type }) => type)
        .join(" "),
    ).toBe("text text checkbox radio dropdown list");
    expect(getField(again, "name")?.places[0].box).toEqual(place);
    expect(getField(again, "name")?.label).toBe("Your name");
    expect(getField(again, "name")?.required).toBe(true);
    expect(getTextField(again, "notes").multiline).toBe(true);
    expect(getTextField(again, "notes").readOnly).toBe(true);
    // All fields with options have them in the same form, and in the one that they were made with
    expect(getRadioGroup(again, "size").options).toEqual([{ value: "เล็ก" }, { value: "ใหญ่" }]);
    expect(getDropdown(again, "country").options).toEqual([
      { value: "TH", label: "Thailand" },
      { value: "Laos", label: "Laos" },
    ]);
    expect(getListBox(again, "days").options.map(({ value }) => value)).toEqual([
      "Mon",
      "Tue",
      "Wed",
    ]);
    expect(getRadioGroup(again, "size").places.map(({ dict }) => dict.name("AS"))).toEqual([
      "Off",
      "1",
    ]);
    expect(getDropdown(again, "country").editable).toBe(true);
    expect(getDropdown(again, "country").options[0]).toEqual({ value: "TH", label: "Thailand" });
    expect(getListBox(again, "days").multiple).toBe(true);
  });

  it("are below others if their names have dots", () => {
    const { pdf, page } = newPage();

    addTextField(pdf, { name: "address.city", page, ...place }, { value: "Trang" });
    addTextField(pdf, { name: "address.home.street", page, ...place });
    addTextField(pdf, { name: "name", page, ...place });

    const again = reload(pdf);

    expect(again.catalog.dict("AcroForm")?.array("Fields")).toHaveLength(2);
    expect(getFields(again).map(({ name }) => name)).toEqual([
      ...["address.city", "address.home.street", "name"],
    ]);
    expect(getTextField(again, "address.home.street").node.chain).toHaveLength(3);
  });

  it("look as the options say", () => {
    const { pdf, page } = newPage();
    const field = addTextField(
      pdf,
      { name: "a", page, ...place },
      {
        value: "Hi",
        fontSize: 10,
        color: "#ff0000",
        align: "center",
        fill: "#ffff00",
        stroke: "#0000ff",
        strokeWidth: 2,
        font: "Courier",
      },
    );
    const content = contentOf(pdf, field);

    expect(content).toContain("1 1 0 rg\n0 0 100 20 re\nf");
    expect(content).toContain("0 0 1 RG\n2 w\n1 1 98 18 re\nS");
    expect(content).toContain("1 0 0 rg");
    // 2 letters with a width of 6 in the middle of 100
    expect(content).toMatch(/1 0 0 -1 44 [\d.]+ Tm/);

    // So that viewers go on with it
    expect(field.dict.text("DA")).toBe("/Cour 10 Tf 1 0 0 rg");
    expect(field.dict.dict("MK")?.numbers("BG")).toEqual([1, 1, 0]);
    expect(field.dict.dict("BS")?.number("W")).toBe(2);
    expect(field.dict.number("Q")).toBe(1);
    // They are printed
    expect(field.dict.number("F")).toBe(4);
  });

  it("stand upright on a page that is turned", () => {
    const { pdf, page } = newPage(90);
    const box = { x: 10, y: 20, width: 60, height: 20 };

    addTextField(pdf, { name: "a", page, ...box }, { value: "Upright", fontSize: 10 });

    const again = reload(pdf);

    expect(getTextField(again, "a").places[0].box).toEqual(box);
    flattenPdf(again);

    const [line] = extractText(reload(again).pages[0]).lines;

    expect(line.text).toBe("Upright");
    expect(line.box.x).toBeGreaterThan(10);
    expect(line.box.x + line.box.width).toBeLessThan(70);
    expect(line.box.width).toBeGreaterThan(line.box.height);
  });

  // Sizes in a file count in units of the page. On a plan with other units, all of this was too large
  it("have the same sizes on a page with other units", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          2: "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/UserUnit 2>>",
          4: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>",
        },
      }),
    );
    const [plan, plain] = pdf.pages;
    const look = { value: "Hi", fontSize: 10, stroke: "#000", strokeWidth: 3 } as const;
    const field = addTextField(pdf, { name: "a", page: plan, ...place }, look);
    const sizesOf = (dict: PdfDict) => [
      dict.text("DA")?.split(" ")[1],
      dict.dict("BS")?.number("W"),
      / ([\d.]+) Tf/.exec(textOf(decodeStream(dict.dict("AP")!.stream("N")!).data))?.[1],
    ];

    addFieldPlace(field, { page: plain, ...place });
    addFieldPlace(field, { page: plain, ...place }, { fontSize: 20 });
    addFieldPlace(field, { page: plan, ...place }, { fontSize: 20 });
    expect(field.places.map(({ dict }) => sizesOf(dict))).toEqual([
      ["5", 1.5, "5"],
      ["10", 3, "10"],
      ["20", 3, "20"],
      ["10", 1.5, "10"],
    ]);

    updateField(field, { fontSize: 8 });
    expect(field.places.map(({ dict }) => sizesOf(dict))).toEqual([
      ["4", 1.5, "4"],
      ["8", 3, "8"],
      ["8", 3, "8"],
      ["4", 1.5, "4"],
    ]);

    // Each button of a group can be on another page
    const options = [plan, plain].map((page, i) => ({ ...place, page, value: String(i) }));
    const group = addRadioGroup(pdf, { name: "r", options }, { fontSize: 10, mark: "cross" });
    const [first, second] = group.places.map(({ dict }) => dict);

    expect(group.dict.text("DA")).toContain(" 5 Tf");
    expect([first.text("DA"), second.text("DA")]).toEqual([
      undefined,
      group.dict.text("DA")?.replace(" 5 Tf", " 10 Tf"),
    ]);
  });

  // They took all of this from the field above them. So nothing longer than 3 characters fit into one
  it("have nothing from the field above them that nobody asked for", () => {
    const load = () =>
      loadPdf(
        makePdf({
          objects: {
            ...ONE_PAGE,
            1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]/DA(/Helv 0 Tf 0 g)>>>>",
            3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[5 0 R]>>",
            4: "<</T(g)/FT/Tx/MaxLen 3/Ff 16777216/V(abc)/DV(abc)/Opt[(abc)(b)]/I[0]/TI 1/Kids[5 0 R]>>",
            5: "<</Type/Annot/Subtype/Widget/Rect[0 0 100 20]/T(a)/Parent 4 0 R>>",
          },
        }),
      );
    const pdf = load();
    const [page] = pdf.pages;
    const text = addTextField(pdf, { name: "g.b", page, ...place }, { value: "Hello" });
    const empty = addTextField(pdf, { name: "g.c", page, ...place });
    const check = addCheckbox(pdf, { name: "g.d", page, ...place });
    const list = addListBox(pdf, { name: "g.e", page, ...place, options: ["x", "abc"] });

    expect([text.value, text.maxLength, text.comb]).toEqual(["Hello", undefined, false]);
    expect([empty, check, list].flatMap(field => field.resetValue ?? [])).toEqual([]);
    expect([empty.value, check.value, list.value]).toEqual(["", false, []]);
    expect(textOf(decodeStream(list.places[0].dict.dict("AP")!.stream("N")!).data)).toContain(
      "(x)",
    );
    // The one that was there keeps all of it
    expect(getTextField(reload(pdf), "g.a").maxLength).toBe(3);
  });

  it("have a sign of their own when they are on", () => {
    const { pdf, page } = newPage();
    const marks = ["check", "cross", "circle", "square", "diamond", "star"] as const;
    const codes = marks.map(mark => {
      const field = addCheckbox(pdf, { name: mark, page, ...place }, { mark, value: true });

      expect(contentOf(pdf, field, "Yes").length).toBeGreaterThan(
        contentOf(pdf, field, "Off").length,
      );

      return field.dict.dict("MK")?.text("CA");
    });

    expect(codes).toEqual(["4", "8", "l", "n", "u", "H"]);
  });

  it("have cells for each character", () => {
    const { pdf, page } = newPage();
    const field = addTextField(
      pdf,
      { name: "id", page, ...place },
      { fontSize: 10, stroke: "#000", maxLength: 4, comb: true, value: "123" },
    );

    expect(field.comb).toBe(true);
    // The lines between the cells
    expect(contentOf(pdf, field).match(/ 20 l\nS/g)).toHaveLength(3);
    expect(() => addTextField(pdf, { name: "b", page, ...place }, { comb: true })).toThrow(
      "A field with `comb` needs a `maxLength`",
    );
  });

  // The file had numbers that viewers do not know, and cells that they do not show
  it("tell what cannot be said about their text", () => {
    const told: string[] = [];
    const { pdf, page } = newPage(0, { onError: ({ message }) => told.push(message) });

    for (const maxLength of [0, -1, 2.5, Number.NaN]) {
      const field = addTextField(pdf, { name: "length", page, ...place }, { maxLength });

      expect([field.maxLength, field.dict.has("MaxLen")]).toEqual([undefined, false]);
      expect(told.splice(0)).toEqual([
        `The maxLength of a field has to be a whole number of at least 1, and cannot be ${maxLength}`,
      ]);
      removeField(pdf, field);
    }

    for (const other of ["multiline", "password"] as const) {
      const options = { maxLength: 4, comb: true, [other]: true };
      const field = addTextField(pdf, { name: other, page, ...place }, options);

      expect([field.comb, field.maxLength]).toEqual([false, 4]);
      // Bit 25 (table 228)
      expect((field.dict.number("Ff") ?? 0) & (1 << 24)).toBe(0);
      expect(told.splice(0)).toEqual([`A field with "${other}" cannot have "comb"`]);
    }
  });

  describe("with text from right to left", () => {
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 500 },
        ...Array.from("אבגדה12", chars => ({ chars, width: 1000 })),
      ]),
    );
    /** Where each glyph starts, with the letters that they stand for */
    const placesOf = (width: number, options: AddTextFieldOptions) => {
      const { pdf, page } = newPage();

      addTextField(pdf, { name: "a", page, ...place, width }, { font, fontSize: 10, ...options });
      flattenPdf(pdf);

      const [{ glyphs }] = extractText(reload(pdf).pages[0]).glyphLines;

      return glyphs
        .filter(({ glyph }) => glyph)
        .map(({ text, start }) => [text, Math.round(start - place.x)]);
    };

    it("have the first letter in the last cell that is used", () => {
      const cells = placesOf(80, { maxLength: 4, comb: true, value: "אב1" });

      // From right to left, and the number after it
      expect(cells).toEqual([
        ["א", 45],
        ["ב", 25],
        ["1", 5],
      ]);
    });

    // The start was outside of the field, and the end was seen
    it("show the start of what is too long", () => {
      const [first] = placesOf(34, { value: "אבגדה" });

      // 2 beside the text, and the letter is 10 wide
      expect(first).toEqual(["א", 22]);
    });
  });

  it("can have a font for people who type something else", () => {
    const { pdf, page } = newPage();
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 500 },
        { chars: "ก", width: 600, box: [50, 0, 550, 500] },
        { chars: "ข", width: 600, box: [50, 0, 550, 500] },
      ]),
      { subset: false },
    );

    addTextField(pdf, { name: "a", page, ...place }, { font, value: "ก" });

    // The next program finds it in the file, also for letters that nobody has used yet
    const again = reload(pdf);

    updateField(getTextField(again, "a"), { value: "ขก" });
    flattenPdf(again);
    expect(extractText(reload(again).pages[0]).text).toBe("ขก");
  });

  it("share a font, and find those of others", () => {
    const { pdf, page } = newPage();

    addTextField(pdf, { name: "a", page, ...place }, { value: "1" });
    addTextField(pdf, { name: "b", page, ...place }, { value: "1", font: "Helvetica" });
    addTextField(pdf, { name: "c", page, ...place }, { value: "1", font: "Times-Roman" });

    const fonts = reload(pdf).catalog.dict("AcroForm")?.dict("DR")?.dict("Font");

    expect(fonts?.keys()).toEqual(["Helv", "TiRo"]);
    expect(fonts?.dict("TiRo")?.name("BaseFont")).toBe("Times-Roman");
  });

  // Each round added the same font with another name
  it("do not add a font that the form has from an older version of the file", () => {
    const { pdf, page } = newPage();

    addTextField(pdf, { name: "a", page, ...place }, { value: "1" });

    let again = reload(pdf);

    for (let i = 0; i < 3; i++) {
      addTextField(again, { name: "b", page: again.pages[0], ...place }, { value: "1" });
      addPagesFrom(again, again, { pages: [0] });
      removePage(again, again.pages[1]);
      again = reload(again);
      removeField(again, getField(again, "b")!);
    }

    expect(again.catalog.dict("AcroForm")?.dict("DR")?.dict("Font")?.keys()).toEqual(["Helv"]);
  });
});

describe("new fields with a name that is taken", () => {
  it("get another one, and keep the part of the name that is free", () => {
    const errors: string[] = [];
    const pdf = createPdf({ onError: ({ message }) => errors.push(message) });
    const page = addPage(pdf);
    const add = (name: string) => addTextField(pdf, { name, page, ...place }).name;

    expect(add("a.b")).toBe("a.b");
    expect(add("a.b")).toBe("a.b (2)");
    expect(add("a.b")).toBe("a.b (3)");
    // Others are below it, or it would be below another one, which can only have a value
    expect(add("a")).toBe("a (2)");
    expect(add("a.b.c")).toBe("a.b (4).c");
    // That is no other name for the same
    expect(add("a.b (4).d")).toBe("a.b (4).d");
    expect(errors.map(message => message.split('"')[1])).toEqual(["a.b", "a.b", "a.b", "a.b"]);

    const names = getFields(reload(pdf)).map(({ name }) => name);

    expect(names.toSorted()).toEqual(
      ["a.b", "a.b (2)", "a.b (3)", "a (2)", "a.b (4).c", "a.b (4).d"].toSorted(),
    );
  });

  it("are found by what the function gives, whatever they are", () => {
    const pdf = createPdf({ onError: () => {} });
    const page = addPage(pdf);
    const field = { name: "a", page, ...place };
    const options = ["1", "2"];

    addTextField(pdf, field);

    const fields = [
      addTextField(pdf, field),
      addCheckbox(pdf, field),
      addRadioGroup(pdf, { name: "a", options: [{ page, ...place, value: "1" }] }),
      addDropdown(pdf, { ...field, options }),
      addListBox(pdf, { ...field, options }),
      addButton(pdf, field),
      addSignatureField(pdf, field),
    ];

    expect(fields.map(({ name }) => name)).toEqual(fields.map((_, i) => `a (${i + 2})`));
    expect(fields.map(({ type }) => type)).toEqual([
      ...(["text", "checkbox", "radio", "dropdown", "list", "button", "signature"] as const),
    ]);
  });
});

describe("what new fields cannot be", () => {
  it("is something with a name that is taken, or none", () => {
    const { pdf, page } = newPage();

    addTextField(pdf, { name: "a.b", page, ...place });

    for (const name of ["a.b", "a", "a.b.c"]) {
      expect(() => addTextField(pdf, { name, page, ...place })).toThrow(
        'The document already has a field "a.b"',
      );
    }

    for (const name of ["", "a.", ".a", "a..c"]) {
      expect(() => addTextField(pdf, { name, page, ...place })).toThrow(
        "The name of a field cannot be",
      );
    }

    addTextField(pdf, { name: "a.bc", page, ...place });
    expect(getFields(pdf).length).toBe(2);
  });

  it("is on a page of another document, or without a size", () => {
    const { pdf, page } = newPage();
    const { page: other } = newPage();

    expect(() => addTextField(pdf, { name: "a", page: other, ...place })).toThrow(
      "belongs to another document",
    );
    expect(() => addTextField(pdf, { name: "a", page, ...place, width: 0 })).toThrow(
      "cannot be 0 × 20",
    );
    expect(getFields(pdf).length).toBe(0);
    expect(pdf.catalog.has("AcroForm")).toBe(false);
  });

  it("leaves nothing behind if the value is wrong", () => {
    const { pdf, page } = newPage();
    const options = ["a", "b"];

    expect(() => addTextField(pdf, { name: "a", page, ...place }, { value: "ก" })).toThrow(
      "no glyph for ก",
    );
    expect(() =>
      addDropdown(pdf, { name: "a.b", page, ...place, options }, { value: "c" }),
    ).toThrow('has no option "c"');
    expect(() => addRadioGroup(pdf, { name: "a", options: [] })).toThrow("different values");
    expect(() =>
      addRadioGroup(pdf, {
        name: "a",
        options: [
          { page, ...place, value: "1" },
          { page, ...place, value: "1" },
        ],
      }),
    ).toThrow("different values");

    expect(getFields(pdf).length).toBe(0);
    expect(page.dict.has("Annots")).toBe(false);
    expect(reload(pdf).catalog.dict("AcroForm")?.array("Fields")).toEqual([]);
  });
});
