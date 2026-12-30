/** One field at several places. */

import { makePdf, ONE_PAGE, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addPagesFrom } from "../document/add-pages-from";
import { createPdf } from "../document/create";
import type { PdfDocument } from "../document/document";
import { flattenPdf } from "../document/flatten";
import { loadPdf } from "../document/load";
import type { PdfPage } from "../document/page";
import { addPage, removePage } from "../document/pages";
import { savePdf } from "../document/save";
import { updatePage } from "../document/update-page";
import { drawRectangle } from "../graphics/draw-shapes";
import { createStamp } from "../graphics/stamp";
import { decodeStream } from "../syntax/filters";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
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
import type { FieldPlace, PdfField } from "./field";
import { addFieldPlace } from "./field-place";
import { fillForm, getFormValues } from "./fill-form";
import {
  getButton,
  getCheckbox,
  getField,
  getFields,
  getRadioGroup,
  getTextField,
} from "./get-fields";
import { removeField } from "./remove-field";
import { updateField } from "./update-field";

const reload = (pdf: PdfDocument): PdfDocument => loadPdf(savePdf(pdf));
const BOX = { x: 10, y: 20, width: 100, height: 20 };
const WIDE = { x: 20, y: 50, width: 150, height: 30 };

function twoPages(tagged = false): { pdf: PdfDocument; page: PdfPage; next: PdfPage } {
  const pdf = createPdf({ tagged });
  const size = { width: 200, height: 100 };

  return { pdf, page: addPage(pdf, { size }), next: addPage(pdf, { size }) };
}

/** What draws a place, or one of its states */
function contentOf({ dict }: FieldPlace, state?: string): string {
  const looks = dict.dict("AP");
  const look = state === undefined ? looks?.stream("N") : looks?.dict("N")?.stream(state);

  return look ? textOf(decodeStream(look).data) : "";
}

const textsIn = (field: PdfField): Array<string | undefined> =>
  field.places.map(place => /\((.*)\) Tj/.exec(contentOf(place))?.[1]);
const statesOf = (field: PdfField): Array<string | undefined> =>
  field.places.map(({ dict }) => dict.name("AS"));
const boxesOf = (field: PdfField) =>
  field.places.map(({ box: { x, y, width, height } }) =>
    [x, y, width, height].map(value => Math.round(value)),
  );
const topFields = (pdf: PdfDocument) => pdf.catalog.dict("AcroForm")?.array("Fields") ?? [];

describe("another place for a field", () => {
  it("shows the same value, now and later", () => {
    const { pdf, page, next } = twoPages();
    const field = addTextField(
      pdf,
      { name: "customer.name", ...BOX, page },
      {
        value: "Mali",
        label: "Name",
        fontSize: 9,
        color: "#f00",
        align: "right",
        fill: "#ffc",
        stroke: "#00f",
        strokeWidth: 2,
      },
    );
    const place = addFieldPlace(field, { ...WIDE, page: next });

    expect([place.page, place.box]).toEqual([next, WIDE]);
    expect(field.places.map(item => item.page)).toEqual([page, next]);

    const again = reload(pdf);
    const same = getTextField(again, "customer.name");

    expect(getFields(again).length).toBe(1);
    expect(topFields(again)).toHaveLength(1);
    expect(boxesOf(same)).toEqual([
      [10, 20, 100, 20],
      [20, 50, 150, 30],
    ]);
    expect(textsIn(same)).toEqual(["Mali", "Mali"]);
    expect(same.label).toBe("Name");

    for (const item of same.places) {
      expect(contentOf(item)).toMatch(/ 9 Tf/);
      expect(contentOf(item)).toMatch(/1 1 0.8 rg[^]*0 0 1 RG[^]*2 w[^]*1 0 0 rg/);
      // What only the field has is not at its places too
      expect(["T", "V", "FT", "TU", "Kids"].filter(key => item.dict.has(key))).toEqual([]);
    }

    fillForm(again, { "customer.name": "Somchai" });
    expect(textsIn(getTextField(reload(again), "customer.name"))).toEqual(["Somchai", "Somchai"]);
  });

  it("can have a look of its own", () => {
    const { pdf, page, next } = twoPages();
    const field = addTextField(pdf, { name: "a", ...BOX, page }, { value: "Mali", fontSize: 9 });

    addFieldPlace(field, { ...WIDE, page: next }, { fontSize: 16, color: "#0f0", align: "center" });
    addFieldPlace(field, { ...WIDE, page: next, y: 5 }, { fontSize: "auto" });
    updateField(getTextField(pdf, "a"), { value: "Malee" });

    const [first, second, third] = getTextField(reload(pdf), "a").places.map(item =>
      contentOf(item),
    );

    expect(first).toMatch(/ 9 Tf/);
    expect(second).toMatch(/0 1 0 rg[^]* 16 Tf/);
    expect(third).not.toMatch(/ (9|16) Tf/);
  });

  it("works for all kinds of fields", () => {
    const { pdf, page, next } = twoPages();
    const place = { ...WIDE, page: next };
    const options = ["a", { value: "b", label: "Bangkok" }];

    addFieldPlace(addDropdown(pdf, { name: "city", ...BOX, page, options }, { value: "b" }), place);
    addFieldPlace(addListBox(pdf, { name: "list", ...BOX, page, options }, { value: "a" }), place);
    addFieldPlace(addCheckbox(pdf, { name: "agree", ...BOX, page }, { value: true }), place);
    addFieldPlace(addCheckbox(pdf, { name: "news", ...BOX, page }), place);
    addFieldPlace(
      addButton(pdf, { name: "print", ...BOX, page }, { text: "Print", action: { type: "Print" } }),
      place,
    );

    const again = reload(pdf);

    expect(getFormValues(again)).toEqual({ city: "b", list: ["a"], agree: true, news: false });
    expect(getFields(again).map(({ places }) => places.length)).toEqual([2, 2, 2, 2, 2]);
    expect(textsIn(getField(again, "city")!)).toEqual(["Bangkok", "Bangkok"]);
    expect(textsIn(getField(again, "print")!)).toEqual(["Print", "Print"]);
    expect(getField(again, "print")!.places.map(({ dict }) => dict.dict("A")?.name("N"))).toEqual([
      "Print",
      "Print",
    ]);
    expect(statesOf(getField(again, "agree")!)).toEqual(["Yes", "Yes"]);
    expect(statesOf(getField(again, "news")!)).toEqual(["Off", "Off"]);

    updateField(getCheckbox(again, "agree"), { value: false });
    updateField(getCheckbox(again, "news"), { value: true });
    expect(statesOf(getField(again, "agree")!)).toEqual(["Off", "Off"]);
    expect(statesOf(getField(again, "news")!)).toEqual(["Yes", "Yes"]);

    const news = getField(again, "news")!.places;

    // As large as the place is
    expect(contentOf(news[0], "Yes")).not.toBe(contentOf(news[1], "Yes"));
  });

  it("is for one of the buttons of a radio group", () => {
    const { pdf, page, next } = twoPages();
    const button = { page, y: 10, width: 10, height: 10 };
    const group = addRadioGroup(
      pdf,
      {
        name: "delivery",
        options: [
          { ...button, x: 10, value: "post" },
          { ...button, x: 30, value: "pickup" },
        ],
      },
      { value: "pickup" },
    );

    addFieldPlace(group, { ...button, page: next, x: 30, value: "pickup" });
    addFieldPlace(group, { ...button, page: next, x: 10, value: "post" });

    const again = getRadioGroup(reload(pdf), "delivery");

    expect(again.options).toEqual([{ value: "post" }, { value: "pickup" }]);
    expect(again.value).toBe("pickup");
    expect(statesOf(again)).toEqual(["Off", "1", "1", "Off"]);
    updateField(again, { value: "post" });
    expect(statesOf(again)).toEqual(["0", "Off", "Off", "0"]);
    // Viewers would switch the other button with the same value off
    expect((again.dict.number("Ff") ?? 0) & (1 << 25)).toBe(1 << 25);
    expect(() => addFieldPlace(group, { ...button, page: next, x: 50, value: "drone" })).toThrow(
      'has no option "drone", only "post", "pickup"',
    );
    expect(group.places).toHaveLength(4);
  });

  it("shows the picture of a button upright, however the pages are turned", () => {
    const { pdf, page } = twoPages();
    const turned = addPage(pdf, { size: { width: 200, height: 100 }, rotation: 90 });
    const button = addButton(pdf, { name: "logo", ...BOX, page });
    const picture = createStamp(pdf, { width: 10, height: 10 });

    drawRectangle(picture, { x: 0, y: 0, width: 5, height: 5 }, { fill: "#f00" });
    updateField(button, { stamp: picture });
    addFieldPlace(button, { ...BOX, page: turned });

    const again = getButton(reload(pdf), "logo");
    const [first, second] = again.places.map(({ dict }) => dict.dict("AP")?.stream("N")?.dict);

    expect(boxesOf(again)).toEqual([
      [10, 20, 100, 20],
      [10, 20, 100, 20],
    ]);
    expect(first?.has("Matrix")).toBe(false);
    expect(second?.numbers("Matrix")?.map(Math.round)).toEqual([0, 1, -1, 0, 0, 0]);
    expect(second?.numbers("BBox")).toEqual(first?.numbers("BBox") ?? []);
    // The picture is in it as it is
    expect(contentOf(again.places[1])).toMatch(/100 0 0 -?20 0 \d+ cm|1 0 0 -?1 0 \d+ cm/);

    // The other way round, the drawing of the first place is a turned one
    const other = addButton(pdf, { name: "other", ...BOX, page: turned });

    updateField(other, { stamp: picture });

    const { dict } = addFieldPlace(other, { ...BOX, page });
    const [, a, b, c, d] =
      /(\S+) (\S+) (\S+) (\S+) \S+ \S+ cm\s+\/\S+ Do/.exec(contentOf({ ...other.places[1] })) ?? [];

    expect(dict.dict("AP")?.stream("N")?.dict.has("Matrix")).toBe(false);
    // Turned back
    expect([a, d].map(Number)).toEqual([0, 0]);
    expect([Math.abs(Number(b)), Math.abs(Number(c))]).toEqual([1, 1]);
  });

  it("takes part in pages that are removed, and in a form that is a part of the page", () => {
    const { pdf, page, next } = twoPages();
    const field = addTextField(pdf, { name: "a", ...BOX, page }, { value: "Mali" });

    addFieldPlace(field, { ...WIDE, page: next });
    addFieldPlace(addTextField(pdf, { name: "b", ...BOX, page, y: 60 }), { ...BOX, page: next });
    removeField(pdf, getField(pdf, "b")!);

    const flat = reload(pdf);

    flattenPdf(flat);
    expect(flat.pages.map(item => extractText(item).text.trim())).toEqual(["Mali", "Mali"]);
    removePage(pdf, page);
    expect(field.places.map(item => item.page)).toEqual([next]);

    const again = reload(pdf);

    expect(getFormValues(again)).toEqual({ a: "Mali" });
    expect(again.pages[0].dict.array("Annots")).toHaveLength(1);
  });

  // The whole field was gone, although the other page still shows it
  it("stays if a damaged file has it on another page as well", () => {
    const { pdf, page, next } = twoPages();

    addTextField(pdf, { name: "a", ...BOX, page }, { value: "Mali" });
    page.dict.set("Annots", next.dict.set("Annots", page.dict.array("Annots")).array("Annots"));

    const again = reload(pdf);

    removePage(again, again.pages[1]);
    expect(getFormValues(reload(again))).toEqual({ a: "Mali" });
    expect(getField(again, "a")?.places.map(item => item.page)).toEqual([...again.pages]);
    removePage(again, again.pages[0]);
    expect(getFields(again)).toEqual([]);
  });

  // The other one was gone, because both were taken for the same
  it("is another field if somebody gives it a name of its own", () => {
    const { pdf, page, next } = twoPages();
    const field = addTextField(pdf, { name: "a", ...BOX, page });
    const [first] = field.places;

    addFieldPlace(field, { ...WIDE, page: next });
    first.dict.set("T", PdfString.ofText("b"));

    const other = twoPages();

    addTextField(other.pdf, { name: "c", ...BOX, page: other.page });
    addPagesFrom(pdf, other.pdf);

    expect(getFields(pdf).map(({ name, places }) => [name, places[0].page])).toEqual([
      ["a", next],
      ["a.b", page],
      ["c", pdf.pages[2]],
    ]);
  });

  // It was another object each time, so nobody could find one in the list
  it("is the same object each time, and says where it is now", () => {
    const { pdf, page, next } = twoPages();
    const field = addTextField(pdf, { name: "a", ...BOX, page });
    const first = field.places[0];
    const place = addFieldPlace(field, { ...WIDE, page: next });

    expect(place).toEqual({ page: next, box: WIDE, dict: place.dict });
    // Not with toEqual(), which takes other objects with the same content as well
    expect(field.places.map(item => [first, place].indexOf(item))).toEqual([0, 1]);

    updatePage(next, { rotation: 180 });
    expect(place.box).toEqual({ x: 30, y: 20, width: 150, height: 30 });
    removePage(pdf, next);
    expect(field.places).toEqual([first]);
    expect(field.places.includes(place)).toBe(false);
    // Whoever still has it can ask where it was
    expect(place.page).toBe(next);

    const again = getField(reload(pdf), "a")!;

    expect(again.places[0]).toBe(again.places[0]);
  });

  it("is in the tags of its page", () => {
    const { pdf, page, next } = twoPages(true);
    const field = addTextField(pdf, { name: "a", ...BOX, page }, { label: "Name" });

    addFieldPlace(field, { ...WIDE, page: next });

    const numbers = getField(reload(pdf), "a")!.places.map(({ dict }) =>
      dict.number("StructParent"),
    );

    expect(new Set(numbers).size).toBe(2);
    expect(numbers).not.toContain(undefined);
  });

  it("leaves the scripts for the value to the field, and the order in that it is calculated", () => {
    const { pdf, page, next } = twoPages();
    const field = addTextField(pdf, { name: "sum.total", ...BOX, page });
    const script = (text: string) =>
      new PdfDict({ S: PdfName.of("JavaScript"), JS: PdfString.ofText(text) });
    const form = pdf.catalog.dict("AcroForm")!;
    const ref = pdf.objects.refOf(field.dict)!;

    field.dict.set("AA", new PdfDict({ C: script("sum"), E: script("enter") }));
    form.set("CO", [ref]);

    const { dict } = addFieldPlace(field, { ...WIDE, page: next });

    expect(form.array("CO")).toEqual([pdf.objects.refOf(field.dict)!]);
    expect(form.array("CO")).not.toContain(ref);
    expect(field.dict.dict("AA")?.keys()).toEqual(["C"]);
    expect(field.places.map(item => item.dict.dict("AA")?.keys())).toEqual([["E"], ["E"]]);
    expect(dict).toBe(field.places[1].dict);

    // Once is enough
    const own = field.dict;

    addFieldPlace(field, { ...WIDE, page: next, y: 5 });
    expect(field.dict).toBe(own);
    expect(field.places).toHaveLength(3);
    expect(getField(reload(pdf), "sum.total")?.places).toHaveLength(3);
  });

  it("does not change anything if it cannot be", () => {
    const { pdf, page, next } = twoPages();
    const place = { ...WIDE, page: next };
    const field = addTextField(pdf, { name: "a", ...BOX, page }, { value: "Mali" });
    const removed = addTextField(pdf, { name: "b", ...BOX, page });
    const signature = addSignatureField(pdf, { name: "c", page });
    const before = field.dict;

    removeField(pdf, removed);
    expect(() => addFieldPlace(removed, place)).toThrow(
      'The field "b" was removed from the document',
    );
    expect(() => addFieldPlace(signature as unknown as typeof field, place)).toThrow("one place");
    expect(() => addFieldPlace(field, { ...place, width: 0 })).toThrow("cannot be 0 × 30");
    expect(() => addFieldPlace(field, { ...place, page: twoPages().page })).toThrow(
      "belongs to another document",
    );
    before.set("V", PdfString.ofText("水"));
    expect(() => addFieldPlace(field, place)).toThrow("水");
    expect([field.dict, field.places.length]).toEqual([before, 1]);
    expect(next.dict.has("Annots")).toBe(false);
  });

  it("works for fields that a file has in an unusual way", () => {
    const widget = "/Type/Annot/Subtype/Widget/Rect[0 0 100 20]";
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R 7 0 R]/DA(/Helv 10 Tf 0 g)>>>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R 6 0 R]>>",
          // On the page itself, with a field below it
          4: `<</T(a)/FT/Tx/Ff 1/V(1)/Kids[5 0 R]${widget}>>`,
          5: "<</T(x)/Parent 4 0 R/V(2)>>",
          // Not in the list of fields
          6: `<</T(b)/FT/Tx/V(3)${widget}>>`,
          // On no page
          7: "<</T(c)/FT/Tx/V(4)>>",
        },
      }),
    );
    const [page] = pdf.pages;
    const values = { a: "1", "a.x": "2", b: "3", c: "4" };

    expect(getFormValues(pdf)).toEqual(values);

    for (const name of Object.keys(values)) {
      addFieldPlace(getTextField(pdf, name), { ...WIDE, page });
    }

    // It still has what is said for the field above it
    expect(getTextField(pdf, "a.x").readOnly).toBe(true);

    const again = reload(pdf);

    expect(getField(again, "a.x")?.dict.dict("Parent")).toBe(getField(again, "a")!.dict);
    // Other viewers find only what is in the list
    expect(topFields(again)).toHaveLength(3);
    expect(getFormValues(again)).toEqual(values);
    expect(Object.keys(values).map(name => [name, textsIn(getField(again, name)!).at(-1)])).toEqual(
      Object.entries(values),
    );
    expect(getFields(again).map(({ places }) => places.length)).toEqual([2, 1, 1, 2]);
  });
});
