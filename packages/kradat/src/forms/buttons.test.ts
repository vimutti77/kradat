/** Buttons that do something: how they look, and what happens when somebody presses them. */

import { makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addPagesFrom } from "../document/add-pages-from";
import { createPdf, type CreatePdfOptions } from "../document/create";
import type { PdfDocument } from "../document/document";
import { loadPdf } from "../document/load";
import { extractPages } from "../document/merge";
import type { PdfPage } from "../document/page";
import { pageContent } from "../document/page-content";
import { addPage, removePage } from "../document/pages";
import { savePdf } from "../document/save";
import { drawRectangle } from "../graphics/draw-shapes";
import { createStamp } from "../graphics/stamp";
import { decodeStream } from "../syntax/filters";
import { deref, PdfDict, PdfName, PdfString } from "../syntax/values";
import {
  addButton,
  addCheckbox,
  addDropdown,
  addListBox,
  addRadioGroup,
  addTextField,
} from "./add-field";
import type { ButtonAction } from "./button-action";
import { textOf as valueText } from "./field";
import { fillForm, getFormValues } from "./fill-form";
import { flattenForm } from "./flatten-form";
import { getButton, getFields, getRadioGroup } from "./get-fields";
import type { AddButtonOptions } from "./new-field";
import type { PdfButton } from "./push-button";
import { updateField } from "./update-field";

const reload = (pdf: PdfDocument): PdfDocument => loadPdf(savePdf(pdf));

function newPage(options?: CreatePdfOptions): { pdf: PdfDocument; page: PdfPage } {
  const pdf = createPdf(options);

  return { pdf, page: addPage(pdf, { size: { width: 200, height: 100 } }) };
}

const place = { x: 10, y: 20, width: 100, height: 30 };

/** What draws a button */
function contentOf(pdf: PdfDocument, { places: [{ dict }] }: PdfButton): string {
  // Fonts are complete only then
  savePdf(pdf);

  const look = dict.dict("AP")?.stream("N");

  return look ? textOf(decodeStream(look).data) : "";
}

const sizeIn = (content: string): number => Number(/ ([\d.]+) Tf/.exec(content)?.[1]);

/** All tags that are somewhere below one */
const tagsBelow = (dict: PdfDict): PdfDict[] =>
  (dict.array("K") ?? [])
    .map(deref)
    .filter(kid => kid instanceof PdfDict)
    .flatMap(kid => [kid, ...tagsBelow(kid)]);

/** A button of a file, with more entries. Object 11 is a drawing that has only a mark */
const withButton = (source: string, form = ""): PdfDocument =>
  loadPdf(
    makePdf({
      objects: {
        ...ONE_PAGE,
        1: `<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[10 0 R]${form}>>>>`,
        3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[10 0 R]>>",
        10:
          "<</T(b)/FT/Btn/Ff 65536/Type/Annot/Subtype/Widget/Rect[10 60 110 80]" +
          `/DA(/Helv 9 Tf 0 g)${source}>>`,
        11: streamSource("% as in the file", "/Subtype/Form/BBox[0 0 100 20]"),
      },
    }),
  );

describe("new buttons", () => {
  it("have their text in the middle, on their area", () => {
    const { pdf, page } = newPage();
    const button = addButton(
      pdf,
      { name: "send", page, ...place },
      { text: "Send", fontSize: 10, fill: "#000080", color: "#fff" },
    );
    const content = contentOf(pdf, button);
    const [, x] = /([\d.]+) [\d.]+ Tm/.exec(content) ?? [];

    expect(content).toContain("0 0 0.502 rg");
    expect(content).toContain("1 1 1 rg");
    expect(content).toContain("Tj");
    // "Send" is 23.36 wide in Helvetica
    expect(Number(x)).toBeCloseTo((100 - 23.36) / 2, 1);

    const [again] = getFields(reload(pdf));
    const { dict } = again;

    expect(again.type).toBe("button");
    expect(again.value).toBeUndefined();
    expect(getButton(reload(pdf), "send").text).toBe("Send");
    expect(again.places[0].box).toEqual(place);
    expect(dict.number("Ff")).toBe(65_536);
    expect(dict.name("H")).toBe("P");
    expect(dict.number("F")).toBe(4);
    // Nothing that a button does not have
    expect([dict.has("V"), dict.has("DV"), dict.has("A"), dict.has("Q")]).toEqual(
      Array.from({ length: 4 }, () => false),
    );
  });

  it("have a text of the same size, unless it is too long", () => {
    const { pdf, page } = newPage();
    const add = (text: string) => addButton(pdf, { name: text, page, ...place }, { text });
    const [short, other, long] = [add("OK"), add("Cancel"), add("Take everything out of this")];

    // As large as possible would be a different size on every button
    expect(sizeIn(contentOf(pdf, short))).toBe(12);
    expect(sizeIn(contentOf(pdf, other))).toBe(12);
    expect(sizeIn(contentOf(pdf, long))).toBeLessThan(9);
  });

  it("say their text to screen readers, or something better", () => {
    const { pdf, page } = newPage({ tagged: true });
    const labels = [{ text: "Send" }, { text: ">", label: "Next page" }, {}].map(
      (options, i) => addButton(pdf, { name: `b${i}`, page, ...place }, options).label,
    );

    expect(labels).toEqual(["Send", "Next page", undefined]);

    flattenForm(pdf);

    const [tag] = tagsBelow(pdf.objects.trailer.dict("Root")!.dict("StructTreeRoot")!)
      .map(item => item.dict("A"))
      .filter(Boolean);

    // As a part of the page, it is still a button
    expect(tag?.name("Role")).toBe("pb");
    expect(tag?.text("Desc")).toBe("Send");
  });

  // Screen readers went on to say what was no longer on the button
  it("say their new text, unless they say something else", () => {
    const { pdf, page } = newPage();
    const labels = [{ text: "Send" }, { text: ">", label: "Next page" }].map((options, i) => {
      const button = addButton(pdf, { name: `b${i}`, page, ...place }, options);

      updateField(button, { text: "New" });

      return button.label;
    });

    expect(labels).toEqual(["New", "Next page"]);
  });

  it("can be on the screen only", () => {
    const { pdf, page } = newPage();
    const button = addButton(pdf, { name: "send", page, ...place }, { text: "Send", print: false });

    expect(button.dict.number("F") ?? 0).toBe(0);
  });

  it("are not there if something about them is wrong", () => {
    const { pdf, page } = newPage();
    const { page: other } = newPage();
    const add = (options: AddButtonOptions, on = page) =>
      addButton(pdf, { name: "b", page: on, ...place }, options);

    expect(() => add({ action: { page: other } })).toThrow("belongs to another document");
    expect(() => add({}, other)).toThrow("belongs to another document");
    expect(() => add({ text: "ก" })).toThrow("ก");
    expect(getFields(pdf).length).toBe(0);
    expect(page.dict.has("Annots")).toBe(false);
  });
});

describe("pressing a button", () => {
  const { pdf, page } = newPage();
  const button = addButton(pdf, { name: "b", page, ...place });
  /** What the file says about an action */
  const written = (action: ButtonAction) => {
    updateField(button, { action });

    const dict = button.dict.dict("A");

    return {
      type: dict?.name("S"),
      to: dict?.dict("F")?.text("F"),
      fields: dict?.array("Fields")?.map(item => (item instanceof PdfString ? item.text : item)),
      flags: dict?.number("Flags"),
    };
  };
  const nothing = { to: undefined, fields: undefined, flags: undefined };

  it("sends the form", () => {
    const url = "https://example.com/form";
    const submit = { type: "SubmitForm", url } as const;
    const send = { ...nothing, type: "SubmitForm", to: url };

    // With the names of empty fields, and without the path of the file on that computer
    expect(written(submit)).toEqual({ ...send, flags: 2 + 2048 });
    expect(written({ ...submit, format: "FDF" })).toEqual({ ...send, flags: 2 + 2048 });
    expect(written({ ...submit, format: "XFDF" })).toEqual({ ...send, flags: 2 + 32 });
    expect(written({ ...submit, format: "PDF" })).toEqual({ ...send, flags: 256 });
    expect(button.dict.dict("A")?.has("CharSet")).toBe(false);
    expect(written({ ...submit, format: "HTML", fields: ["a.x", "ชื่อ"] })).toEqual({
      ...send,
      fields: ["a.x", "ชื่อ"],
      flags: 2 + 4,
    });
    expect(button.dict.dict("A")?.text("CharSet")).toBe("utf-8");
    expect(button.dict.dict("A")?.dict("F")?.name("FS")).toBe("URL");
    // Addresses are in ASCII
    expect(written({ type: "SubmitForm", url: "https://example.com/ส่ง" }).to).toBe(
      "https://example.com/%E0%B8%AA%E0%B9%88%E0%B8%87",
    );
  });

  it("empties the form", () => {
    expect(written({ type: "ResetForm" })).toEqual({ ...nothing, type: "ResetForm" });
    expect(written({ type: "ResetForm", fields: ["a", "b"] })).toEqual({
      ...nothing,
      type: "ResetForm",
      fields: ["a", "b"],
    });
  });

  it("prints, or leads somewhere", () => {
    expect(written({ type: "Print" })).toEqual({ ...nothing, type: "Named" });
    expect(button.dict.dict("A")?.name("N")).toBe("Print");
    expect(written({ url: "https://example.com" })).toEqual({ ...nothing, type: "URI" });
    expect(button.dict.dict("A")?.text("URI")).toBe("https://example.com");
    expect(written({ page, y: 10 })).toEqual({ ...nothing, type: "GoTo" });
    // Fields can have no other entry for this than an action
    expect(button.dict.has("Dest")).toBe(false);
    expect(button.dict.dict("A")?.array("D")?.[0]).toBe(page.ref);
  });

  it("does nothing any more", () => {
    updateField(button, { action: { type: "Print" } });
    updateField(button, { action: null });
    expect(button.dict.has("A")).toBe(false);
  });
});

describe("buttons of files", () => {
  it("get another text, in all of their states", () => {
    const pdf = withButton(
      "/MK<</CA(old)/RC(over)/AC(down)>>/AP<</N 11 0 R/D 11 0 R>>/A<</S/URI>>",
    );
    const button = getButton(pdf, "b");

    expect(button.text).toBe("old");
    updateField(button, { text: "new" });
    expect(button.text).toBe("new");
    expect(button.dict.dict("MK")?.keys()).toEqual(["CA"]);
    expect(button.dict.dict("AP")?.keys()).toEqual(["N"]);
    expect(sizeIn(contentOf(pdf, button))).toBe(9);
    expect(button.dict.dict("A")?.name("S")).toBe("URI");

    updateField(button, { fontSize: 7 });
    expect(sizeIn(contentOf(pdf, button))).toBe(7);
    updateField(button, { text: "" });
    expect(button.dict.dict("MK")?.keys()).toEqual([]);
    expect(contentOf(pdf, button).includes("Tj")).toBe(false);
  });

  it("look as they are, if the file does not say what is written on them", () => {
    const pdf = withButton("/AP<</N 11 0 R>>", "/NeedAppearances true");
    const button = getButton(pdf, "b");

    updateField(button, { fontSize: 7 });
    updateField(button, { action: { type: "Print" } });
    expect(contentOf(pdf, button)).toBe("% as in the file");
  });

  it("are not shown as an old form has them after a change", () => {
    // Some viewers prefer the form in the format XFA
    const change = (what: (button: PdfButton, pdf: PdfDocument) => void) => {
      const pdf = withButton("", "/XFA(old)");

      what(getButton(pdf, "b"), pdf);

      return pdf.catalog.dict("AcroForm")?.has("XFA");
    };

    expect(change(() => undefined)).toBe(true);
    expect(change(button => updateField(button, { action: { type: "Print" } }))).toBe(false);
    expect(
      change((button, pdf) =>
        updateField(button, { stamp: createStamp(pdf, { width: 1, height: 1 }) }),
      ),
    ).toBe(false);
  });

  it("are drawn if the file leaves that to the viewer", () => {
    const pdf = withButton("/MK<</CA(Send)/BG[0 0 1]>>");

    flattenForm(pdf);
    savePdf(pdf);

    const [name] = pdf.pages[0].dict.dict("Resources")?.dict("XObject")?.keys() ?? [];
    const look = pdf.pages[0].dict.dict("Resources")?.dict("XObject")?.stream(name);

    expect(textOf(pageContent(pdf.pages[0].dict))).toContain(`/${name} Do`);
    expect(textOf(decodeStream(look!).data)).toContain("0 0 1 rg");
    expect(textOf(decodeStream(look!).data)).toContain("Tj");
  });

  it("show a drawing instead of a text", () => {
    const { pdf, page } = newPage();
    const button = addButton(pdf, { name: "b", page, ...place }, { text: "Send", fill: "#f00" });
    const stamp = createStamp(pdf, { width: 50, height: 15 });

    drawRectangle(stamp, { x: 0, y: 0, width: 10, height: 10 }, { fill: "#00f" });
    updateField(button, { stamp });

    const content = contentOf(pdf, button);
    const look = button.dict.dict("MK");

    // The area is still there
    expect(content).toContain("1 0 0 rg");
    expect(content).toContain("Do");
    expect(content.includes("Tj")).toBe(false);
    expect([look?.number("TP"), look?.text("CA"), look?.has("BG")]).toEqual([1, "Send", true]);
    expect(look?.ref("I")).toBe(button.dict.dict("AP")?.ref("N"));
    // Its name stays for screen readers
    expect(button.label).toBe("Send");

    updateField(button, { fontSize: 7 });
    expect(contentOf(pdf, button)).toBe(content);

    updateField(button, { text: "Send it" });
    expect(contentOf(pdf, button)).toContain("Tj");

    const after = button.dict.dict("MK");

    expect([after?.has("TP"), after?.has("I")]).toEqual([false, false]);
  });
});

describe("emptying a form", () => {
  it("brings back the values that the fields had when they were added", () => {
    const { pdf, page } = newPage();
    const field = { page, ...place };
    const options = ["a", "b"];

    addTextField(pdf, { name: "text", ...field }, { value: "Mali" });
    addTextField(pdf, { name: "empty", ...field });
    addCheckbox(pdf, { name: "checked", ...field }, { value: true });
    addCheckbox(pdf, { name: "open", ...field });
    addDropdown(pdf, { name: "dropdown", ...field, options }, { value: "b" });
    addListBox(pdf, { name: "list", ...field, options }, { value: options, multiple: true });
    addRadioGroup(
      pdf,
      { name: "radio", options: options.map(value => ({ ...field, value })) },
      { value: "b" },
    );
    fillForm(pdf, { text: "Nok", checked: false, dropdown: "a", list: "a", radio: "a" });

    const values = getFields(reload(pdf)).map(({ name, dict }) => {
      const value = dict.get("DV");

      return [name, Array.isArray(value) ? value.map(valueText) : valueText(value)];
    });

    expect(values).toEqual([
      ["text", "Mali"],
      ["empty", undefined],
      ["checked", "Yes"],
      ["open", undefined],
      ["dropdown", "b"],
      ["list", ["a", "b"]],
      ["radio", "1"],
    ]);
  });
});

describe("radio buttons on several pages", () => {
  const colors = ["red", "green", "blue"];

  /** Red is on the second page, and the others on the first one */
  function withColors(value: string, told: string[] = []): PdfDocument {
    const pdf = createPdf({ onWarning: ({ message }) => told.push(message) });
    const [one, two] = [addPage(pdf), addPage(pdf)];
    const options = colors.map((color, i) => ({
      ...{ value: color, page: i === 0 ? two : one },
      ...{ x: 10, y: 20 * i, width: 10, height: 10 },
    }));

    addRadioGroup(pdf, { name: "color", options }, { value });

    return pdf;
  }

  const parts: Record<string, (pdf: PdfDocument) => PdfDocument> = {
    "extractPages()": pdf => extractPages(pdf, [0]),
    "removePage()": pdf => {
      removePage(pdf, pdf.pages[1]);

      return pdf;
    },
  };

  // The file has a list with the values of all buttons in their order. It stayed as it was, so blue became green
  for (const [name, part] of Object.entries(parts)) {
    it(`keep their values with ${name}`, () => {
      for (const pdf of [part(withColors("blue")), reload(part(withColors("blue")))]) {
        const group = getRadioGroup(pdf, "color");

        expect(group.options.map(({ value }) => value)).toEqual(["green", "blue"]);
        expect(group.value).toBe("blue");
        expect(group.places.map(({ dict }) => dict.name("AS") !== "Off")).toEqual([false, true]);
        expect(() => updateField(group, { value: "red" })).toThrow('only "green", "blue"');
        updateField(group, { value: "green" });
        expect(group.places.map(({ dict }) => dict.name("AS") !== "Off")).toEqual([true, false]);
      }
    });

    // The value was "0", which is how the file calls the button
    it(`tell with ${name} that the chosen one is gone`, () => {
      const told: string[] = [];
      const pdf = part(withColors("red", told));

      expect(getFormValues(pdf)).toEqual({ color: null });
      expect(getRadioGroup(pdf, "color").value).toBeUndefined();
      expect(getRadioGroup(pdf, "color").resetValue).toBeUndefined();
      expect(told).toEqual([
        `The field "color" no longer has a value, because the chosen button ${
          name === "removePage()" ? "was removed" : "is on a page that was not copied"
        }`,
      ]);
    });
  }

  // The warning named the field that still has its value and all of its buttons
  it("tell the name of the copy if a page is copied in their document", () => {
    const told: string[] = [];
    const pdf = withColors("red", told);

    addPagesFrom(pdf, pdf, { pages: [0] });
    expect(getFormValues(pdf)).toEqual({ color: "red", "color (2)": null });
    expect(told).toEqual([
      'The field "color (2)" no longer has a value, because the chosen button is on a page that was not copied',
    ]);
  });

  // Viewers look for the value of a button in the list by its number. The numbers had stayed, so that they sent another one
  it("have the numbers of their values", () => {
    for (const part of Object.values(parts)) {
      const pdf = reload(part(withColors("blue")));
      const { dict, places } = getRadioGroup(pdf, "color");
      const states = places.map(({ dict }) =>
        dict
          .dict("AP")!
          .dict("N")!
          .keys()
          .find(state => state !== "Off"),
      );

      expect(states).toEqual(["0", "1"]);
      expect(["V", "DV"].map(key => dict.name(key))).toEqual(["1", "1"]);
      expect(places.map(({ dict }) => dict.name("AS"))).toEqual(["Off", "1"]);
    }
  });

  it("keep other names than numbers", () => {
    const pdf = withColors("blue");
    const { dict, places } = getRadioGroup(pdf, "color");

    // As other programs write it: the list says what the names stand for
    for (const [i, { dict }] of places.entries()) {
      const looks = dict.dict("AP")!.dict("N")!;

      looks.set(`State${i}`, looks.raw(String(i))).delete(String(i));
      dict.set("AS", PdfName.of(i === 2 ? "State2" : "Off"));
    }

    dict.set("V", PdfName.of("State2"));
    removePage(pdf, pdf.pages[1]);

    const group = getRadioGroup(reload(pdf), "color");

    expect(group.dict.name("V")).toBe("State2");
    expect([group.value, group.options.map(({ value }) => value)]).toEqual([
      "blue",
      ["green", "blue"],
    ]);
  });

  it("have the right values on each copy of a page", () => {
    const values = getFormValues(extractPages(withColors("blue"), [0, 0, 1]));

    expect(values).toEqual({ color: "blue", "color (2)": "blue" });
  });
});
