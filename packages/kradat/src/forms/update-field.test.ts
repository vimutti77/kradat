/** Changing form fields. What all functions with `update` have in common is in `update.test.ts` of the test utils. */

import { makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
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
import { deref, PdfDict, type PdfStream, PdfString } from "../syntax/values";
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
import { getButton, getCheckbox, getField, getTextField } from "./get-fields";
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

describe("what a file only draws", () => {
  const WIDGET = "/Type/Annot/Subtype/Widget";
  const drawing = (content: string, size = "20 20") =>
    streamSource(content, `/Type/XObject/Subtype/Form/BBox[0 0 ${size}]/Resources<<>>`);
  const load = (field: string, objects: Record<number, string>): PdfDocument =>
    loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          ...objects,
          1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]/DA(/Helv 0 Tf 0 g)>>>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R]>>",
          4: `<<${WIDGET}/T(a)/FT/Btn${field}>>`,
        },
      }),
    );
  /** Where a drawing shows another one */
  const drawnIn = (place: PdfDict): Array<{ name: string; at: number[] }> => {
    const look = place.dict("AP")!.stream("N")!;

    return [...lookOf(place).matchAll(/([-\d. ]+) cm\n\/(\w+) Do/g)].map(([, at, name]) => ({
      name: textOf(decodeStream(look.dict.dict("Resources")!.dict("XObject")!.stream(name)!).data),
      at: at.trim().split(" ").map(Number),
    }));
  };

  // The box around it was gone, because the file does not say its color
  it("stays around the sign of a check box", () => {
    const pdf = load("/Rect[10 10 30 30]/V/On/AS/On/AP<</N<</On 5 0 R/Off 6 0 R>>>>", {
      5: drawing("1 1 18 18 re S 4 4 m 16 16 l S"),
      6: drawing("1 1 18 18 re S"),
    });
    const check = getCheckbox(pdf, "a");

    updateField(check, { color: "#f00" });
    updateField(check, { color: "#00f" });

    const [{ dict }] = check.places;
    const on = dict.dict("AP")!.dict("N")!.stream("On")!;
    const boxes = on.dict.dict("Resources")!.dict("XObject")!.entries();

    expect(lookOf(dict, "On")).toContain("0 0 1 rg");
    expect(boxes.map(([, box]) => textOf((deref(box) as PdfStream).data))).toEqual([
      "1 1 18 18 re S",
    ]);
    expect(lookOf(dict, "Off")).toBe("1 1 18 18 re S");
  });

  // Without the sign, the file shows nothing. The box was lost with the first change
  it("stays around the sign of a check box that has no other drawing", () => {
    const text = "BT /ZaDb 14 Tf 4 5 Td (4) Tj ET";
    const pdf = load("/Rect[10 10 30 30]/V/On/AS/On/AP<</N<</On 5 0 R>>>>", {
      5: drawing(`q 0 1 0 RG 1 1 18 18 re S Q ${text}`),
    });
    const check = getCheckbox(pdf, "a");

    for (const color of ["#f00", "#00f", "#0f0"] as const) {
      updateField(check, { color });
    }

    const [{ dict }] = check.places;
    const looks = dict.dict("AP")!.dict("N")!;
    const boxes = looks.stream("On")!.dict.dict("Resources")!.dict("XObject")!.entries();

    expect(looks.keys()).toEqual(["On"]);
    expect(lookOf(dict, "On")).toContain("0 1 0 rg");
    expect(lookOf(dict, "On")).not.toContain("0 0 1 rg");
    expect(boxes).toHaveLength(1);

    const box = textOf(decodeStream(deref(boxes[0][1]) as PdfStream).data);

    expect(box).toContain("1 1 18 18 re");
    expect(box).not.toMatch(/Tj|Do/);
  });

  it("is also in another place of a check box", () => {
    const pdf = load("/Rect[10 10 30 30]/V/On/AS/On/AP<</N<</On 5 0 R/Off 6 0 R>>>>", {
      5: drawing("1 1 18 18 re S 4 4 m 16 16 l S"),
      6: drawing("1 1 18 18 re S"),
    });
    const check = getCheckbox(pdf, "a");
    const [page] = pdf.pages;
    const shownIn = (dict: PdfDict, state: string): string[] =>
      (
        dict
          .dict("AP")
          ?.dict("N")
          ?.stream(state)
          ?.dict.dict("Resources")
          ?.dict("XObject")
          ?.entries() ?? []
      ).map(([, inner]) => textOf(decodeStream(deref(inner) as PdfStream).data));

    addFieldPlace(check, { page, x: 50, y: 10, width: 40, height: 40 });
    addFieldPlace(check, { page, x: 100, y: 10, width: 40, height: 20 });
    addFieldPlace(check, { page, x: 150, y: 10, width: 20, height: 20 }, { color: "#f00" });

    const [, same, wide, red] = check.places.map(({ dict }) => dict);

    expect(shownIn(same, "On")).toEqual(["1 1 18 18 re S 4 4 m 16 16 l S"]);
    expect(shownIn(same, "Off")).toEqual(["1 1 18 18 re S"]);
    // A sign must not become wider, so it is a new one
    expect(lookOf(wide, "On")).toContain("0 g");
    expect(lookOf(red, "On")).toContain("1 0 0 rg");

    for (const dict of [wide, red]) {
      expect(shownIn(dict, "Off")).toEqual(["1 1 18 18 re S"]);
      expect(lookOf(dict, "On")).toContain(" Do");
    }
  });

  // Only the text was there after a change of its color
  it("stays next to the text of a button", () => {
    const icon = "0 0 20 10 re f";
    const lookWith = (place: number, more = ""): PdfDict => {
      const pdf = load(
        `/Ff 65536/Rect[0 0 100 50]/MK<</CA(Go)/I 5 0 R/TP ${place}${more}>>/AP<</N 6 0 R>>`,
        { 5: drawing(icon, "20 10"), 6: drawing("0 0 5 5 re f", "100 50") },
      );
      const button = getButton(pdf, "a");

      updateField(button, { color: "#f00", fontSize: 10 });
      expect(button.text).toBe(place === 1 ? "" : "Go");

      return button.places[0].dict;
    };
    /** Its width, its height, and where it is, from the left and from the top */
    const iconIn = (dict: PdfDict): number[] => {
      const [{ name, at }, ...others] = drawnIn(dict);
      const [a, , , d, e, f] = at;

      expect([name, others]).toEqual([icon, []]);

      return [a * 20, -d * 10, e, f + d * 10].map(value => Math.round(value));
    };
    // There is 1 for the edge, and the text is about 14 high and 13 wide
    const [below, above, right, left, on] = [2, 3, 4, 5, 6].map(place => lookWith(place));

    for (const look of [below, above, right, left, on]) {
      expect(lookOf(look)).toContain("(Go) Tj");
      expect(lookOf(look)).toContain("1 0 0 rg");
    }

    expect([below, above, right, left, on].map(iconIn)).toEqual([
      [73, 37, 14, 1],
      [73, 37, 14, 13],
      [85, 42, 1, 4],
      [85, 42, 14, 4],
      [96, 48, 2, 1],
    ]);

    // As large as it is, in a corner, or as large as the button
    for (const [fit, expected] of [
      ["/SW/N/A[0 0]", [20, 10, 1, 39]],
      ["/SW/B", [20, 10, 40, 20]],
      ["/SW/S", [96, 48, 2, 1]],
      ["/S/A", [98, 48, 1, 1]],
    ] as const) {
      expect(iconIn(lookWith(6, `/IF<<${fit}>>`))).toEqual([...expected]);
    }

    // Only the picture is there, and stays as it was
    expect(lookOf(lookWith(1))).toBe("0 0 5 5 re f");
  });
});

describe("a button with a drawing", () => {
  const withStamp = () => {
    const { pdf, field } = newPage();
    const button = addButton(pdf, { ...field, ...BOX }, { text: "Send" });

    updateField(button, { stamp: createStamp(pdf, { width: 5, height: 5 }) });

    return { pdf, button, place: button.places[0].dict };
  };

  // Whoever wrote back what `text` said, which is nothing then, removed the drawing
  it("keeps it if it gets the text that it has", () => {
    const { button, place } = withStamp();
    const before = lookOf(place);

    updateField(button, { text: button.text, label: "Go" });
    expect(lookOf(place)).toBe(before);
    expect(place.dict("MK")?.has("I")).toBe(true);
  });

  it("loses it with another text, or with null", () => {
    for (const [changes, text] of [
      [{ text: "Go" }, "Go"],
      // Kradat had forgotten the text, so that nothing was on the button anymore
      [{ stamp: null }, "Send"],
      [{ stamp: null, text: "Go" }, "Go"],
    ] as const) {
      const { pdf, button, place } = withStamp();

      expect(button.text).toBe("");
      expect(lookOf(place)).not.toContain("Tj");
      updateField(button, changes);
      expect(button.text).toBe(text);
      expect(lookOf(place)).not.toContain(" Do");
      expect(lookOf(place)).toContain("Tj");
      expect(["I", "TP"].filter(key => place.dict("MK")!.has(key))).toEqual([]);
      expect(getField(loadPdf(savePdf(pdf)), "a")?.type).toBe("button");
    }
  });

  it("shows its text again also after others, and after it was saved", () => {
    const { pdf, button } = withStamp();

    updateField(button, { stamp: createStamp(pdf, { width: 9, height: 9 }), color: "#f00" });

    const again = getButton(loadPdf(savePdf(pdf)), "a");

    expect(again.text).toBe("");
    updateField(again, { stamp: null });
    expect([again.text, lookOf(again.places[0].dict).includes("1 0 0 rg")]).toEqual(["Send", true]);
  });

  // Screen readers went on to say the text from before the drawing
  it("is called like its new text", () => {
    const { pdf, field } = newPage();
    const button = addButton(pdf, { ...field, ...BOX }, { text: "Send", label: "Send" });

    updateField(button, { stamp: createStamp(pdf, { width: 5, height: 5 }) });
    expect(button.label).toBe("Send");
    updateField(button, { text: "Go" });
    expect(button.label).toBe("Go");
  });

  it("is the only one with it, although others had the same colors", () => {
    const { pdf, field } = newPage();
    const [one, other] = ["a", "b"].map(name =>
      addButton(pdf, { ...field, ...BOX, name }, { text: "Send" }),
    );

    other.dict.set("MK", one.dict.raw("MK"));
    // Two buttons had one dictionary for this, so that both got the new text
    updateField(one, { text: "Go" });
    expect([one.text, other.text]).toEqual(["Go", "Send"]);
  });

  it("can be emptied together with other changes, as a field that has no value", () => {
    const { pdf, field } = newPage();
    const button = addButton(pdf, { ...field, ...BOX }, { text: "Send", label: "Send" });

    // The label changed, but not the text
    for (const [value, text] of [
      [null, "Go"],
      ["", "Stop"],
    ] as const) {
      updateField(button, { value, text } as object);
      expect([button.text, button.label]).toEqual([text, text]);
      expect(lookOf(button.dict)).toContain("Tj");
    }
  });
});

it("a field for a signature can lose its drawing", () => {
  const { pdf, page } = newPage();
  const field = addSignatureField(pdf, { name: "a", page }, BOX);

  updateField(field, { stamp: createStamp(pdf, { width: 5, height: 5 }) });
  expect(lookOf(field.dict)).toContain("Do");
  updateField(field, { stamp: null });
  expect(field.dict.has("AP")).toBe(false);
});

// Taking the entry of the field away was not enough: that of the group counts then, so that nothing had changed
describe("what a field has from the one above it", () => {
  const inGroup = (
    add: (field: { name: string; page: PdfPage } & typeof BOX, pdf: PdfDocument) => AnyField,
  ) => {
    const { pdf, page } = newPage();
    const field = add({ name: "group.a", page, ...BOX }, pdf);
    const above = field.dict.dict("Parent")!;

    for (const key of ["V", "I", "Ff"]) {
      above.set(key, field.dict.get(key));
      field.dict.delete(key);
    }

    above.set("Ff", (above.number("Ff") ?? 0) | 3).set("TU", PdfString.ofText("Group"));

    return { pdf, field };
  };
  const options = ["a", "b"];

  for (const [name, add, empty] of [
    ["a text field", (at, pdf) => addTextField(pdf, at, { value: "a" }), ""],
    ["a dropdown", (at, pdf) => addDropdown(pdf, { ...at, options }, { value: "a" }), undefined],
    ["a list box", (at, pdf) => addListBox(pdf, { ...at, options }, { value: ["a"] }), []],
    ["a check box", (at, pdf) => addCheckbox(pdf, at, { value: true }), false],
  ] as Array<[string, Parameters<typeof inGroup>[0], unknown]>) {
    it(`can be taken away: ${name}`, () => {
      const { pdf, field } = inGroup(add);

      expect([field.readOnly, field.required, field.label]).toEqual([true, true, "Group"]);
      expect(field.value).not.toEqual(empty as never);
      updateField(field, { value: null, label: null, readOnly: false, required: false } as object);

      for (const now of [field, getField(loadPdf(savePdf(pdf)), "group.a")!]) {
        expect([now.readOnly, now.required, now.label]).toEqual([false, false, undefined]);
        expect(now.value).toEqual(empty as never);
        // What was read can be written back
        updateField(now, { value: now.value, label: now.label } as object);
        expect(now.value).toEqual(empty as never);
      }
    });
  }
});

// Only their numbers tell them apart. They were written, but the first of them was shown, also after another change
describe("options with the same value", () => {
  const options = [
    { value: "1", label: "First" },
    { value: "1", label: "Second" },
    { value: "2", label: "Third" },
  ];

  it("are shown as they were chosen in a dropdown", () => {
    const { pdf, field } = newPage();
    const dropdown = addDropdown(pdf, { ...field, ...BOX, options }, { value: "Second" });
    const numbersOf = () => dropdown.dict.numbers("I");

    const look = () => lookOf(dropdown.places[0].dict);
    const second = look();

    expect([dropdown.value, numbersOf()]).toEqual(["1", [1]]);
    updateField(dropdown, { value: "First" });
    expect([look() === second, numbersOf()]).toEqual([false, [0]]);
    updateField(dropdown, { value: "Second" });
    expect([look() === second, numbersOf()]).toEqual([true, [1]]);
    // What was read can be written back, and other changes keep it
    updateField(dropdown, { value: dropdown.value });
    expect([look() === second, numbersOf()]).toEqual([true, [1]]);
    updateField(dropdown, { align: "left" });
    expect(look()).toBe(second);

    // Some programs change only the value
    dropdown.dict.set("I", [2]);
    updateField(dropdown, { align: "left" });
    expect(look()).not.toBe(second);
  });

  it("are shown as they were chosen in a list box", () => {
    const { pdf, field } = newPage();
    const place = { ...field, x: 10, y: 20, width: 100, height: 80 };
    const list = addListBox(pdf, { ...place, options }, { value: ["Second", "2"], multiple: true });
    const before = lookOf(list.places[0].dict);

    expect([list.value, list.dict.numbers("I")]).toEqual([
      ["1", "2"],
      [1, 2],
    ]);
    updateField(list, { value: list.value });
    expect([lookOf(list.places[0].dict), list.dict.numbers("I")]).toEqual([before, [1, 2]]);
    updateField(list, { value: ["1", "2"].reverse() });
    expect([lookOf(list.places[0].dict) === before, list.dict.numbers("I")]).toEqual([
      false,
      [0, 2],
    ]);
  });
});

it("a form in the old format goes with any change, because some viewers show that one", () => {
  // With only one of these, Acrobat showed the field as before
  for (const change of [{ readOnly: true }, { required: true }, { label: "New" }]) {
    const { pdf, field } = newPage();
    const text = addTextField(pdf, { ...field, ...BOX });
    const form = pdf.catalog.dict("AcroForm")!.set("XFA", PdfString.ofText("old"));

    updateField(text, {});
    expect(form.has("XFA")).toBe(true);
    updateField(text, change);
    expect(form.has("XFA")).toBe(false);
  }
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
          `It is a ${target.type}, which has no "${name}"${hint ? '. Set its text with "value"' : ""}. Kradat keeps the old value`,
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
    const button = addButton(pdf, { ...field, ...BOX }, { text: "Send", label: "Send" });
    const before = lookOf(button.places[0].dict);
    const both = { text: "New", stamp: stampOf(pdf), readOnly: true };

    expect(() => updateField(button, both)).toThrow(
      "can show either a text or a stamp, and not both",
    );
    expect(button.readOnly).toBe(false);

    // Production stopped there
    process.env.NODE_ENV = "production";
    updateField(button, both);
    expect(warnings).toEqual([
      'kradat: The button "a" can show either a text or a stamp, and not both. Kradat keeps the old value',
    ]);
    expect([button.text, button.label, button.readOnly]).toEqual(["Send", "Send", true]);
    expect(lookOf(button.places[0].dict)).toBe(before);
  });

  it("is another drawing for a signature that is there", () => {
    for (const isRemoved of [false, true]) {
      const { pdf, page } = newPage();
      const field = addSignatureField(pdf, { name: "a", page }, BOX);
      const stamp = stampOf(pdf);
      const change = { stamp: isRemoved ? null : stamp };

      updateField(field, { stamp });

      const before = lookOf(field.dict);

      field.dict.set("V", new PdfDict({ Contents: PdfString.ofText("signed") }));
      process.env.NODE_ENV = "test";
      expect(() => updateField(field, change)).toThrow('The field "a" is already signed');
      process.env.NODE_ENV = "production";
      warnings = [];
      updateField(field, { ...change, label: "New" });
      expect(warnings).toEqual([
        'kradat: The field "a" is already signed. Kradat keeps the old value',
      ]);
      expect(field.label).toBe("New");
      expect(lookOf(field.dict)).toBe(before);
    }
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
