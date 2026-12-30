/** Changing form fields. What all functions with `update` have in common is in `update.test.ts` of the test utils. */

import { textOf } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { createPdf } from "../document/create";
import type { PdfDocument } from "../document/document";
import { loadPdf } from "../document/load";
import type { PdfPage } from "../document/page";
import { addPage } from "../document/pages";
import { savePdf } from "../document/save";
import { getStandardFont } from "../fonts/font";
import { createStamp } from "../graphics/stamp";
import { decodeStream } from "../syntax/filters";
import { PdfDict } from "../syntax/values";
import {
  addButton,
  addCheckbox,
  addDropdown,
  addListBox,
  addRadioGroup,
  addSignatureField,
  addTextField,
} from "./add-field";
import { addFieldPlace } from "./field-place";
import type { AnyField } from "./fields";
import { getField, getTextField } from "./get-fields";
import { updateField } from "./update-field";

const BOX = { x: 10, y: 20, width: 100, height: 20 };

const { NODE_ENV } = process.env;
const { warn } = console;
let warnings: string[] = [];

beforeEach(() => {
  warnings = [];
  console.warn = (text: string) => warnings.push(text);
});

afterEach(() => {
  console.warn = warn;
  process.env.NODE_ENV = NODE_ENV;
});

function newPage(): { pdf: PdfDocument; page: PdfPage; field: { name: string; page: PdfPage } } {
  const pdf = createPdf();
  const page = addPage(pdf);

  return { pdf, page, field: { name: "a", page, ...BOX } };
}

const lookOf = (place: PdfDict, state?: string): string => {
  const looks = place.dict("AP");
  const look = state === undefined ? looks?.stream("N") : looks?.dict("N")?.stream(state);

  return look ? textOf(decodeStream(look).data) : "";
};
/** What the text is drawn with */
const fontOf = (place: PdfDict): string | undefined =>
  place.dict("AP")?.stream("N")?.dict.dict("Resources")?.dict("Font")?.dict("F1")?.name("BaseFont");
const styleOf = (dict: PdfDict): string => textOf(dict.string("DA")!.bytes);

describe("changing how a field looks", () => {
  // Only the entry for viewers that draw it themselves changed, and all others showed the old color
  it("draws the sign of check boxes and radio buttons again", () => {
    const { pdf, page, field } = newPage();
    const check = addCheckbox(pdf, { ...field, ...BOX }, { value: true });
    const options = ["b", "c"].map(value => ({ page, ...BOX, value }));
    const radio = addRadioGroup(pdf, { name: "r", options }, { value: "b" });

    updateField(check, { color: "#f00", fontSize: 7 });
    updateField(radio, { color: "#00f" });
    expect(check.value).toBe(true);
    expect(radio.value).toBe("b");

    const [place] = check.places;

    expect(lookOf(place.dict, "Yes")).toContain("1 0 0 rg");
    expect(lookOf(place.dict, "Yes")).toContain("0.049 0 0 0.049 ");

    for (const { dict } of radio.places) {
      const isOn = (state: string): boolean => state !== "Off";

      expect(lookOf(dict, dict.dict("AP")?.dict("N")?.keys().find(isOn))).toContain("0 0 1 rg");
    }
  });

  // The look of the first place was written into all of them
  it("leaves the rest of the look of each place as it is", () => {
    const { pdf, page, field } = newPage();
    const text = addTextField(pdf, { ...field, ...BOX }, { value: "Mali", fontSize: 9 });

    addFieldPlace(text, { page, ...BOX, y: 60 }, { fontSize: 15, align: "right" });
    updateField(text, { color: "#f00" });

    const [first, second] = text.places.map(({ dict }) => dict);

    expect(styleOf(first)).toBe("/Helv 9 Tf 1 0 0 rg");
    expect(styleOf(second)).toBe("/Helv 15 Tf 1 0 0 rg");
    expect(lookOf(first)).toContain(" 9 Tf");
    expect(lookOf(second)).toContain(" 15 Tf");
    expect(second.number("Q")).toBe(2);
    updateField(text, { align: "center" });
    expect([first, second].map(dict => dict.number("Q"))).toEqual([1, 1]);
  });

  // Without a word about it, a field looks as the form says. So `left` was in the middle
  it("can put text to the left if the form has another side", () => {
    const { pdf, field } = newPage();
    const old = addTextField(pdf, { ...field, ...BOX }, { value: "Mali", align: "right" });

    pdf.catalog.dict("AcroForm")!.set("Q", 1);
    updateField(old, { align: "left" });

    const added = addTextField(pdf, { ...field, ...BOX, name: "b" }, { value: "Mali" });
    const said = addTextField(
      pdf,
      { ...field, ...BOX, name: "c" },
      { value: "Mali", align: "left" },
    );

    for (const { places } of [old, added, said]) {
      expect(places[0].dict.number("Q")).toBe(0);
    }

    // It is drawn there too
    expect(lookOf(added.places[0].dict)).toBe(lookOf(old.places[0].dict));
  });

  it("can change the value in the same step", () => {
    const { pdf, field } = newPage();
    const text = addTextField(pdf, { ...field, ...BOX }, { value: "Mali" });
    const courier = getStandardFont("Courier");

    updateField(text, { value: "Malee", font: courier, fontSize: 8, align: "right" });
    expect(text.value).toBe("Malee");
    expect(text.dict.number("Q")).toBe(2);
    expect(styleOf(text.dict)).toBe("/Cour 8 Tf 0 0 0 rg");
    expect(fontOf(text.places[0].dict)).toBe("Courier");
    // The font is there for the next text, too
    updateField(text, { value: "Mia" });
    expect(fontOf(text.places[0].dict)).toBe("Courier");
    expect(getTextField(loadPdf(savePdf(pdf)), "a").value).toBe("Mia");
  });
});

describe("a new field", () => {
  // Fields below another one are like it, unless they say something else
  it("can be filled in, also below one that cannot", () => {
    const { pdf, field } = newPage();

    addTextField(pdf, { ...field, ...BOX, name: "group.a" });

    const above = getTextField(pdf, "group.a").dict.dict("Parent")!;

    above.set("Ff", 1);
    expect(getTextField(pdf, "group.a").readOnly).toBe(true);
    expect(addTextField(pdf, { ...field, ...BOX, name: "group.b" }).readOnly).toBe(false);
    expect(
      addTextField(pdf, { ...field, ...BOX, name: "group.c" }, { readOnly: true }).readOnly,
    ).toBe(true);
  });
});

describe("what a kind of field does not have", () => {
  const stampOf = (pdf: PdfDocument) => createStamp(pdf, { width: 5, height: 5 });

  it("is told, and the rest is changed", () => {
    process.env.NODE_ENV = "production";

    const { pdf, page, field } = newPage();
    const place = { ...field, ...BOX };
    const text = { align: "left", font: getStandardFont("Courier") };
    const action = { type: "Print" };
    const stamp = stampOf(pdf);
    const all: Array<[AnyField, object]> = [
      [addTextField(pdf, place), { text: "b", action, stamp }],
      [addCheckbox(pdf, place), { ...text, text: "b", action, stamp }],
      [
        addRadioGroup(pdf, { name: "a", options: [{ page, ...BOX, value: "b" }] }),
        { ...text, text: "b", action, stamp },
      ],
      [addDropdown(pdf, { ...place, options: ["b"] }), { text: "b", action, stamp }],
      [addListBox(pdf, { ...place, options: ["b"] }), { text: "b", action, stamp }],
      [addButton(pdf, place), { align: "left" }],
      [
        addSignatureField(pdf, { name: "a", page }, BOX),
        { ...text, fontSize: 5, color: "#f00", text: "b", action },
      ],
    ];

    for (const [target, others] of all) {
      warnings = [];
      updateField(target, { ...others, label: "New" });
      expect(warnings).toHaveLength(Object.keys(others).length);
      expect(target.label).toBe("New");

      for (const name of Object.keys(others)) {
        // Most likely, somebody meant the text in the field
        const hint = name === "text" && /text|dropdown|list/.test(target.type);

        expect(warnings.map(warning => warning.replace(/^.* is a/, "It is a"))).toContain(
          `It is a ${target.type}, which has no "${name}"${hint ? '. Its text is its "value"' : ""}. It stays as it was`,
        );
      }
    }
  });

  it("is an error if it is a value, as for fillForm()", () => {
    const { pdf, page, field } = newPage();
    const button = addButton(pdf, { ...field, ...BOX });
    const signature = addSignatureField(pdf, { name: "s", page });

    expect(() => updateField(button, { value: "b" } as object)).toThrow("cannot have a value");
    expect(() => updateField(signature, { value: "b" } as object)).toThrow("can only be signed");
  });

  it("is a text and a drawing at once", () => {
    const { pdf, field } = newPage();
    const button = addButton(pdf, { ...field, ...BOX }, { text: "Send" });
    const before = lookOf(button.places[0].dict);

    expect(() => updateField(button, { text: "New", stamp: stampOf(pdf), readOnly: true })).toThrow(
      "can show a text or a stamp, and not both",
    );
    expect(button.text).toBe("Send");
    expect(button.readOnly).toBe(false);
    expect(lookOf(button.places[0].dict)).toBe(before);
  });

  it("does not fit its type", () => {
    const { pdf, field } = newPage();
    const place = { ...field, ...BOX };
    const text = addTextField(pdf, place);
    const check = addCheckbox(pdf, { ...place, name: "b" });
    const list = addListBox(pdf, { ...place, name: "c", options: ["1"] });
    const button = addButton(pdf, { ...place, name: "d" });
    const any = getField(pdf, "a")!;
    const compile = (_: () => void): void => {};

    compile(() => {
      updateField(text, { value: "b", align: "left", font: getStandardFont("Courier") });
      updateField(text, { value: null, label: null });
      updateField(check, { value: true });
      updateField(list, { value: ["1"] });
      updateField(list, { value: "1" });
      updateField(button, { text: "b", action: null });
      updateField(any, { label: "b", readOnly: true });

      // The type of a field tells what it can have
      if (any.type === "text") {
        updateField(any, { value: "b" });
      } else if (any.type === "checkbox") {
        updateField(any, { value: false });
      }

      // @ts-expect-error A text field has no numbers
      updateField(text, { value: 5 });
      // @ts-expect-error Only a button does something
      updateField(text, { action: { type: "Print" } });
      // @ts-expect-error Only buttons have it. The text of a field is its value
      updateField(text, { text: "b" });
      // @ts-expect-error It is on or off
      updateField(check, { value: "b" });
      // @ts-expect-error The sign has no side
      updateField(check, { align: "left" });
      // @ts-expect-error Buttons have no value
      updateField(button, { value: "b" });
      // @ts-expect-error Nobody knows what fits
      updateField(any, { value: "b" });
      // @ts-expect-error There is no such name
      updateField(text, { size: 12 });
    });
    expect(any.type).toBe("text");
  });
});
