/** Reading what viewers send. */

import { bytesOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { createPdf } from "../document/create";
import { addPage } from "../document/pages";
import { savePdf } from "../document/save";
import { PdfString } from "../syntax/values";
import {
  addButton,
  addCheckbox,
  addDropdown,
  addListBox,
  addRadioGroup,
  addSignatureField,
  addTextField,
} from "./add-field";
import { parseFdf } from "./fdf";
import { fillForm, getFormValues } from "./fill-form";

/** FDF with fields, and more objects from 2 on */
const fdf = (fields: string, ...objects: string[]): string =>
  `%FDF-1.2\n1 0 obj\n<</FDF<</Fields[${fields}]>>>>\nendobj\n${objects
    .map((source, i) => `${i + 2} 0 obj\n${source}\nendobj\n`)
    .join("")}trailer\n<</Root 1 0 R>>\n%%EOF\n`;

const valuesIn = (text: string) => parseFdf(bytesOf(text)).values;

describe("reading FDF", () => {
  it("finds what Chrome sends", () => {
    const fields = [
      ...["<</T(customer.name)/V(Mali)>>", "<</T(customer.note)>>"],
      ...["<</T(agree)/V/Yes>>", "<</T(news)/V/Off>>", "<</T(days)/V[(Mo)(We)]>>"],
    ];
    const sent = fdf(fields.join("")).replace(
      "<</Fields",
      "<</F<</F(a.pdf)/Type/Filespec>>/Fields",
    );

    expect(valuesIn(sent)).toEqual({
      "customer.name": "Mali",
      "customer.note": null,
      ...{ agree: "Yes", news: "Off" },
      days: ["Mo", "We"],
    });
  });

  it("puts names together, and finds what is in objects of its own", () => {
    const signature = "<</Type/Sig/Contents<00>>>";
    const stream = "<</Length 5>>\nstream\nlong \nendstream";
    const sent = fdf(
      `2 0 R<</T(signed)/V ${signature}>>`,
      "<</T(customer)/Kids[3 0 R<</T(city)/V(Trang)>>]>>",
      "<</T(name)/V 4 0 R>>",
      stream,
    );

    // "customer" is no field, but only a part of the names
    expect(Object.entries(valuesIn(sent))).toEqual([
      ["customer.name", "long "],
      ["customer.city", "Trang"],
      ["signed", null],
    ]);
  });

  it("knows letters of all scripts", () => {
    const thai = "<</T<FEFF0E0A0E370E480E2D>/V<FEFF0E210E300E250E34>>>";

    expect(valuesIn(fdf(`${thai}<</T(utf8)/V<EFBBBFE0B8A1>>>`))).toEqual({
      ชื่อ: "มะลิ",
      utf8: "ม",
    });
  });

  it("reads damaged data, and does not go in circles", () => {
    const circle = fdf("2 0 R", "<</T(a)/V(1)/Kids[2 0 R<</T(b)/V(2)>>]>>");

    expect(valuesIn(circle)).toEqual({ a: "1", "a.b": "2" });
    expect(valuesIn(fdf("null 5<</V(x)>><</T(a)/V 9 0 R>>"))).toEqual({ a: null });

    // So deep that reading all of it would not end well
    const deep = Array.from({ length: 20_000 }, (_, i) => `<</T(a)/Kids[${i + 3} 0 R]>>`);

    expect(valuesIn(fdf("<</T(b)/V(1)>>2 0 R", ...deep))).toEqual({ b: "1" });
    // Without the end, where the trailer is
    expect(valuesIn("1 0 obj<</Type/Catalog/FDF<</Fields[<</T(a)/V(1)>>]>>>>")).toEqual({ a: "1" });
    // Names of what all objects have are only names
    expect(Object.entries(valuesIn(fdf("<</T(__proto__)/V(1)>>")))).toEqual([["__proto__", "1"]]);

    for (const text of ["", "agree=Yes", "%FDF-1.2", "1 0 obj<</Type/Catalog>>"]) {
      expect(() => valuesIn(text)).toThrow("This is not FDF");
    }

    const pdf = createPdf();

    addPage(pdf);

    const { buffer } = savePdf(pdf);

    expect(() => parseFdf(buffer)).toThrow("This is not FDF");
  });

  it("fills the form that it comes from", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const field = { page, x: 10, y: 10, width: 100, height: 20 };
    const options = ["a", "b"];
    const radio = options.map(value => ({ ...field, value }));

    addTextField(pdf, { name: "text", ...field });
    addCheckbox(pdf, { name: "on", ...field });
    addCheckbox(pdf, { name: "off", ...field }, { value: true });
    addDropdown(pdf, { name: "dropdown", ...field, options });
    addDropdown(pdf, { name: "none", ...field, options }, { value: "a" });
    addListBox(pdf, { name: "list", ...field, options }, { multiple: true });
    addRadioGroup(pdf, { name: "radio", options: radio });
    addRadioGroup(pdf, { name: "open", options: radio }, { value: "a" });
    addButton(pdf, { name: "send", ...field }, { text: "Send" });
    addSignatureField(pdf, { name: "signature", page });

    fillForm(
      pdf,
      valuesIn(
        fdf(
          "<</T(text)/V(Mali)>><</T(on)/V/Yes>><</T(off)/V/Off>><</T(dropdown)/V(b)>><</T(none)>>" +
            "<</T(list)/V[(a)(b)]>><</T(radio)/V(b)>><</T(open)/V/Off>><</T(send)>><</T(signature)>>",
        ),
      ),
    );
    expect(getFormValues(pdf)).toEqual({
      ...{ text: "Mali", on: true, off: false, dropdown: "b", none: null },
      ...{ list: ["a", "b"], radio: "b", open: null },
    });

    // Radio buttons also by their state, and nothing as web pages send it
    fillForm(pdf, { on: "", radio: "0", open: "", dropdown: "", none: "", list: "", send: "" });
    expect(getFormValues(pdf)).toEqual({
      ...{ text: "Mali", on: false, off: false, dropdown: null, none: null },
      ...{ list: [], radio: "a", open: null },
    });
  });

  it("takes an empty text and Off for what they are, if they are options", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const field = { page, x: 10, y: 10, width: 100, height: 20 };
    const options = [
      { value: "", label: "Choose one" },
      { value: "a", label: "A" },
    ];

    addDropdown(pdf, { name: "dropdown", ...field, options }, { value: "a" });
    addListBox(pdf, { name: "list", ...field, options }, { value: "a" });
    addDropdown(pdf, { name: "switch", ...field, options: ["On", "Off"] });
    addDropdown(pdf, { name: "typed", ...field, options: ["On"] }, { editable: true });
    addRadioGroup(pdf, {
      name: "radio",
      options: ["On", "Off"].map(value => ({ ...field, value })),
    });

    const values = { dropdown: "", list: "", switch: "Off", typed: "Off", radio: "Off" };

    fillForm(pdf, values);
    expect(getFormValues(pdf)).toEqual({ ...values, list: [""] });
  });

  it("knows a check box by its state, and by the value that the file has for it", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const box = addCheckbox(pdf, { name: "a", page, x: 10, y: 10, width: 10, height: 10 });

    // Names of states are not always readable
    box.dict.set("Opt", [PdfString.ofText("ตกลง")]);

    for (const [text, isOn] of [
      ["Yes", true],
      ["Off", false],
      ["ตกลง", true],
    ] as const) {
      fillForm(pdf, { a: text });
      expect(box.value).toBe(isOn);
    }

    expect(() => fillForm(pdf, { a: "1" })).toThrow("has to be true or false");
  });
});
