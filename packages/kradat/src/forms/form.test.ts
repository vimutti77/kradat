/** Reading, filling and flattening the forms of files. */

import { makePdf, makeTrueType, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addPagesFrom } from "../document/add-pages-from";
import { createPdf } from "../document/create";
import type { PdfDocument } from "../document/document";
import { flattenPdf } from "../document/flatten";
import { loadPdf, type LoadPdfOptions } from "../document/load";
import { pageContent } from "../document/page-content";
import { addPage, removePage } from "../document/pages";
import { savePdf } from "../document/save";
import { getStandardFont, loadFont } from "../fonts/font";
import { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { PdfName, PdfStream, PdfString } from "../syntax/values";
import { extractText } from "../text/extract-text";
import { addDropdown, addListBox, addRadioGroup } from "./add-field";
import { fillForm, getFormValues } from "./fill-form";
import { flattenField, flattenForm } from "./flatten-form";
import { setFormFonts } from "./form-fonts";
import {
  getCheckbox,
  getDropdown,
  getField,
  getFields,
  getListBox,
  getRadioGroup,
  getTextField,
} from "./get-fields";
import { removeField } from "./remove-field";
import type { PdfRadioGroup } from "./toggle-fields";
import { updateField } from "./update-field";

const WIDGET = "/Type/Annot/Subtype/Widget/Rect[10 60 110 80]";
const HELVETICA = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>";

/** A font with Thai letters, and none of the others */
const thai = loadFont(
  makeTrueType([
    { name: ".notdef", width: 500 },
    { chars: "กขน", width: 600, box: [50, 0, 550, 500] },
    { chars: "่้", width: 0, box: [-100, 600, -50, 700] },
  ]),
  { subset: false },
);

interface FormSource {
  /** More entries for the form */
  form?: string;
  /** Which objects are on the page. Defaults to all fields */
  onPage?: number[];
  /** More entries for the page */
  page?: string;
  objects?: Record<number, string>;
  load?: LoadPdfOptions;
}

/** A page of 200 × 100 with a form. Its fields are the objects from 10 on */
function withFields(fields: string[], options: FormSource = {}): PdfDocument {
  const { form = "", page = "", objects = {} } = options;
  const numbers = fields.map((_, i) => 10 + i);
  const refs = (nums: number[]) => nums.map(num => `${num} 0 R`).join(" ");

  return loadPdf(
    makePdf({
      objects: {
        ...ONE_PAGE,
        1: "<</Type/Catalog/Pages 2 0 R/AcroForm 4 0 R>>",
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[${refs(options.onPage ?? numbers)}]${page}>>`,
        4: `<</Fields[${refs(numbers)}]/DA(/Helv 0 Tf 0 g)/DR<</Font<</Helv ${HELVETICA}>>>>${form}>>`,
        ...Object.fromEntries(fields.map((source, i) => [10 + i, `<<${source}>>`])),
        ...objects,
      },
    }),
    options.load,
  );
}

const reload = (pdf: PdfDocument): PdfDocument => loadPdf(savePdf(pdf));

/** The drawing of a field in its first place */
function lookOf(pdf: PdfDocument, name: string, place = 0): PdfStream | undefined {
  // Fonts are complete only then
  savePdf(pdf);

  const look = getField(pdf, name)?.places[place].dict.dict("AP")?.get("N");

  return look instanceof PdfStream ? look : undefined;
}

function contentOf(pdf: PdfDocument, name: string, place = 0): string {
  const look = lookOf(pdf, name, place);

  return look ? textOf(decodeStream(look).data) : "";
}

/** The text that somebody sees on the first page, with that of the fields */
function shownIn(pdf: PdfDocument): string {
  const copy = reload(pdf);

  flattenPdf(copy);

  return extractText(reload(copy).pages[0]).text;
}

/** The names of the fonts that the drawing of a field uses */
function fontsOf(pdf: PdfDocument, name: string): Array<string | undefined> {
  const fonts = lookOf(pdf, name)?.dict.dict("Resources")?.dict("Font");

  return (fonts?.keys() ?? []).map(key => fonts?.dict(key)?.name("BaseFont"));
}

describe("reading a form", () => {
  it("finds the fields below others, with their full names", () => {
    const pdf = withFields(["/T(address)/FT/Tx/Ff 2/Kids[20 0 R 21 0 R]"], {
      onPage: [20, 21, 22],
      objects: {
        20: `<</T(city)/V(Trang)/Parent 10 0 R${WIDGET}>>`,
        21: `<</T(country)/Parent 10 0 R/Kids[22 0 R]>>`,
        22: `<</Parent 21 0 R${WIDGET}>>`,
      },
    });

    expect(getFields(pdf).length).toBe(2);
    expect(getFields(pdf).map(({ name }) => name)).toEqual(["address.city", "address.country"]);
    expect(getFormValues(pdf)).toEqual({ "address.city": "Trang", "address.country": "" });
    // From the field above
    expect(getTextField(pdf, "address.city").required).toBe(true);
    expect(getField(pdf, "address")).toBeUndefined();
    expect(getField(pdf, "address.country")?.places).toHaveLength(1);
  });

  it("tells the kinds of fields apart", () => {
    const states = "/AP<</N<</On 20 0 R/Off 20 0 R>>>>";
    const pdf = withFields(
      [
        `/T(text)/FT/Tx${WIDGET}`,
        `/T(checkbox)/FT/Btn${WIDGET}${states}`,
        `/T(radio)/FT/Btn/Ff 32768${WIDGET}${states}`,
        `/T(button)/FT/Btn/Ff 65536${WIDGET}`,
        `/T(dropdown)/FT/Ch/Ff 131072${WIDGET}`,
        `/T(list)/FT/Ch${WIDGET}`,
        `/T(signature)/FT/Sig${WIDGET}`,
        // Damaged, but there is something to fill in
        `/T(nothing)${WIDGET}`,
      ],
      { objects: { 20: streamSource("", "/BBox[0 0 1 1]") } },
    );

    expect(
      getFields(pdf)
        .map(({ type }) => type)
        .join(" "),
    ).toBe("text checkbox radio button dropdown list signature text");
    expect(getFormValues(pdf)).toEqual({
      ...{ text: "", checkbox: false, radio: null, dropdown: null, list: [] },
      nothing: "",
    });
  });

  it("says what is wrong with a name", () => {
    const pdf = withFields([`/T(a)/FT/Tx${WIDGET}`]);

    expect(() => getTextField(pdf, "b")).toThrow('There is no field "b", only "a"');
    expect(() => getCheckbox(pdf, "a")).toThrow('The field "a" is a text, not a checkbox');
    expect(() => getTextField(createPdf(), "a")).toThrow("The document has no form fields");
  });

  it("knows where a field is, and that it can be in several places", () => {
    const pdf = withFields(["/T(a)/FT/Tx/Kids[20 0 R 21 0 R]"], {
      onPage: [20, 21],
      page: "/Rotate 90",
      objects: {
        20: `<</Parent 10 0 R/Subtype/Widget/Rect[10 60 110 80]>>`,
        21: `<</Parent 10 0 R/Subtype/Widget/Rect[0 0 10 20]>>`,
      },
    });
    const { places } = getTextField(pdf, "a");

    expect(places.map(({ box }) => box)).toEqual([
      { x: 60, y: 10, width: 20, height: 100 },
      { x: 0, y: 0, width: 20, height: 10 },
    ]);
    expect(places[0].page).toBe(pdf.pages[0]);
  });

  it("finds fields that only a page knows", () => {
    // Some programs forget to list them in the form
    const pdf = withFields([], {
      onPage: [20, 21, 22],
      objects: {
        20: `<</T(a)/FT/Tx/V(1)${WIDGET}>>`,
        21: `<</Parent 23 0 R${WIDGET}>>`,
        22: `<</Parent 23 0 R${WIDGET}>>`,
        23: "<</T(b)/FT/Tx/V(2)/Kids[21 0 R 22 0 R]>>",
      },
    });

    expect(getFormValues(pdf)).toEqual({ a: "1", b: "2" });
    expect(getField(pdf, "b")?.places).toHaveLength(2);
  });

  // They were lost, and flattening the form left them on the page
  it("finds fields that those above them do not know", () => {
    const load = () =>
      withFields(["/T(a)/FT/Tx/V(1)/Parent 10 0 R" + WIDGET, "/T(b)/FT/Tx/V(2)/Kids[20 0 R]"], {
        onPage: [10, 20, 21, 22],
        objects: {
          20: `<</Parent 11 0 R${WIDGET}>>`,
          21: `<</Parent 11 0 R${WIDGET}>>`,
          22: `<</T(c)/FT/Tx/V(3)/Parent 10 0 R${WIDGET}>>`,
        },
      });
    const pdf = load();
    const expected = { a: "1", "a.c": "3", b: "2" };

    expect(getFormValues(pdf)).toEqual(expected);
    expect(getField(pdf, "b")?.places).toHaveLength(2);

    const copy = createPdf();

    addPagesFrom(copy, pdf);
    expect(getFormValues(reload(copy))).toEqual(expected);

    removeField(pdf, getField(pdf, "a.c")!);
    expect(getFormValues(reload(pdf))).toEqual({ a: "1", b: "2" });

    const flat = load();

    flattenPdf(flat);
    expect(getFields(reload(flat)).length).toBe(0);
  });

  it("reads each field once, also if fields contain themselves", () => {
    const pdf = withFields(["/T(a)/FT/Tx/Kids[10 0 R 20 0 R]", "/T(a)/FT/Tx/V(second)"], {
      onPage: [20],
      objects: { 20: `<</T(b)/Parent 10 0 R/Kids[10 0 R]${WIDGET}>>` },
    });

    expect(getFields(pdf).map(({ name }) => name)).toEqual(["a.b", "a"]);
  });

  it("reads values in all the ways that files write them", () => {
    const pdf = withFields(
      [
        `/T(stream)/FT/Tx/V 20 0 R${WIDGET}`,
        `/T(name)/FT/Tx/V/Hello${WIDGET}`,
        `/T(number)/FT/Tx/V 12${WIDGET}`,
        `/T(unicode)/FT/Tx/V<FEFF0E01>${WIDGET}`,
        `/T(choice)/FT/Ch/Opt[[(1)(One)][(2)(Two)](3)]/V[(1)(3)]${WIDGET}`,
      ],
      { objects: { 20: streamSource("Long text") } },
    );

    expect(getFormValues(pdf)).toEqual({
      ...{ stream: "Long text", name: "Hello", number: "12", unicode: "ก", choice: ["1", "3"] },
    });
    expect(getListBox(pdf, "choice").options).toEqual([
      { value: "1", label: "One" },
      { value: "2", label: "Two" },
      { value: "3", label: "3" },
    ]);
  });
});

describe("choosing from a list", () => {
  const list = (options: string) => withFields([`/T(a)/FT/Ch/Ff 2097152/Opt[${options}]${WIDGET}`]);

  it("goes by the values first, and then by what people see", () => {
    const pdf = list("[(1)(One)] [(2)(1)] [(3)(One)]");
    const field = getListBox(pdf, "a");

    updateField(field, { value: ["One", "1", "3"] });
    expect(field.value).toEqual(["1", "1", "3"]);
    expect(field.dict.numbers("I")).toEqual([0, 2]);
    expect(() => updateField(field, { value: ["1", "Two"] })).toThrow(
      'no option "Two", only "1", "2", "3"',
    );
    expect(field.value).toEqual(["1", "1", "3"]);
  });
});

describe("filling in text", () => {
  it("changes the value and what people see", () => {
    const pdf = withFields([`/T(a)/FT/Tx/V(before)/RV(<b>before</b>)${WIDGET}`]);

    updateField(getTextField(pdf, "a"), { value: "after" });

    const again = reload(pdf);

    expect(getTextField(again, "a").value).toBe("after");
    // Viewers would go on to show the text with its formatting
    expect(getTextField(again, "a").dict.has("RV")).toBe(false);
    expect(shownIn(again)).toBe("after");
  });

  it("fills in numbers as texts", () => {
    const pdf = withFields([
      `/T(a)/FT/Tx${WIDGET}`,
      `/T(b)/FT/Ch/Ff 131072/Opt[(1)(2.5)]${WIDGET}`,
      `/T(c)/FT/Ch/Opt[(1)(2.5)]${WIDGET}`,
    ]);

    fillForm(pdf, { a: 0, b: 1, c: 2.5 });
    expect(getFormValues(pdf)).toEqual({ a: "0", b: "1", c: ["2.5"] });

    // Nobody reads exponents, and `String()` writes them
    fillForm(pdf, { a: 1e21 });
    expect(getTextField(pdf, "a").value).toBe(`1${"0".repeat(21)}`);
    fillForm(pdf, { a: -1.5e-7 });
    expect(getTextField(pdf, "a").value).toBe("-0.00000015");
  });

  // The caller would save a form with the old number in it otherwise
  it("stops at a number that is none, before anything is filled in", () => {
    const pdf = withFields([`/T(a)/FT/Tx/V(1)${WIDGET}`, `/T(b)/FT/Tx${WIDGET}`], {
      load: { onError: () => {} },
    });

    for (const value of [Number.NaN, Infinity]) {
      expect(() => fillForm(pdf, { b: 2, a: value })).toThrow(`The field "a" cannot be ${value}`);
    }

    expect(getFormValues(pdf)).toEqual({ a: "1", b: "" });
  });

  it("fills in several fields, or none if a name is wrong", () => {
    const pdf = withFields([
      `/T(a)/FT/Tx${WIDGET}`,
      `/T(b)/FT/Btn${WIDGET}`,
      `/T(c)/FT/Ch/Opt[(x)(y)]/V(x)${WIDGET}`,
      `/T(d)/FT/Btn/Ff 65536${WIDGET}`,
    ]);

    expect(() => fillForm(pdf, { a: "1", e: "2" })).toThrow('There is no field "e"');
    expect(getTextField(pdf, "a").value).toBe("");

    // The fields in front of the wrong one were filled in
    for (const wrong of [{ b: "yes" }, { c: "z" }, { c: ["x", "y"] }, { d: "1" }]) {
      expect(() => fillForm(pdf, { a: "1", ...wrong })).toThrow(PdfError);
      expect(getFormValues(pdf)).toEqual({ a: "", b: false, c: ["x"] });
    }

    fillForm(pdf, { a: "1", b: true, c: ["y"] });
    expect(getFormValues(pdf)).toEqual({ a: "1", b: true, c: ["y"] });
    // Such as `customer.city` of data that does not have it. That emptied the fields
    fillForm(pdf, { a: undefined, b: undefined, c: undefined, e: undefined });
    expect(getFormValues(pdf)).toEqual({ a: "1", b: true, c: ["y"] });
    // As databases and JSON say it
    fillForm(pdf, { a: null, b: null, c: null });
    expect(getFormValues(pdf)).toEqual({ a: "", b: false, c: [] });

    expect(() => fillForm(pdf, { a: true })).toThrow(
      'The field "a" is a text. Its value has to be a text',
    );
    expect(() => fillForm(pdf, { b: 1 })).toThrow("has to be true or false");
    expect(() => fillForm(pdf, { b: "yes" })).toThrow("has to be true or false");
    expect(() => fillForm(pdf, { c: true })).toThrow("has to be a text or a list of texts");
    expect(() => fillForm(pdf, { d: "1" })).toThrow('The field "d" cannot have a value');
  });

  // The letters were only looked at when a field was drawn, and those before it had their new values then
  it("fills in nothing if the caller stops at letters without a font", () => {
    const pdf = withFields(["a", "b", "c"].map(name => `/T(${name})/FT/Tx/V(old)${WIDGET}`));

    expect(() => fillForm(pdf, { a: "one", b: "ไทย", c: "3" })).toThrow("no glyph");
    expect(getFormValues(pdf)).toEqual({ a: "old", b: "old", c: "old" });
    expect(contentOf(pdf, "a")).toBe("");
  });

  // Whoever copied all values lost what was bold
  it("keeps the formatting of a text that stays the same", () => {
    const pdf = withFields(
      [`/T(a)/FT/Tx/Ff 33554432/V(old)/RV(<b>old</b>)${WIDGET}/AP<</N 5 0 R>>`],
      { objects: { 5: streamSource("0 0 1 1 re f", "/Subtype/Form/BBox[0 0 100 20]") } },
    );

    fillForm(pdf, getFormValues(pdf));
    expect(getTextField(pdf, "a").dict.text("RV")).toBe("<b>old</b>");
    expect(contentOf(pdf, "a")).toBe("0 0 1 1 re f");
    fillForm(pdf, { a: "new" });
    expect(getTextField(pdf, "a").dict.has("RV")).toBe(false);
  });

  it("does not take what only looks like an object with values", () => {
    const pdf = withFields([`/T(a)/FT/Tx${WIDGET}`]);
    const data = new FormData();

    data.set("a", "1");

    // They have no properties, so nothing was filled in, and nobody heard of it
    for (const values of [data, new Map([["a", "1"]]), new URLSearchParams("a=1"), [["a", "1"]]]) {
      expect(() => fillForm(pdf, values as unknown as Record<string, string>)).toThrow(
        "Object.fromEntries()",
      );
    }

    fillForm(pdf, Object.fromEntries(new URLSearchParams("a=1")));
    expect(getFormValues(pdf)).toEqual({ a: "1" });
  });

  it("gives values that JSON can have", () => {
    const pdf = withFields([
      `/T(a)/FT/Ch/Ff 131072/Opt[(x)(y)]${WIDGET}`,
      `/T(b)/FT/Ch/Ff 131072/Opt[(x)(y)]/V(y)${WIDGET}`,
    ]);
    const saved = JSON.stringify(getFormValues(pdf));

    // Nothing was said about `a`, which is not the same
    expect(JSON.parse(saved)).toEqual({ a: null, b: "y" });
    fillForm(pdf, { a: "x", b: "x" });
    fillForm(pdf, JSON.parse(saved));
    expect(JSON.stringify(getFormValues(pdf))).toBe(saved);
  });

  it("writes in every place of the field", () => {
    const pdf = withFields(["/T(a)/FT/Tx/Kids[20 0 R 21 0 R]"], {
      onPage: [20, 21],
      objects: {
        20: `<</Parent 10 0 R/Subtype/Widget/Rect[0 80 100 100]/DA(/Helv 9 Tf 1 0 0 rg)>>`,
        21: `<</Parent 10 0 R/Subtype/Widget/Rect[0 0 100 20]/DA(/Helv 7 Tf 0 0 1 rg)>>`,
      },
    });

    updateField(getTextField(pdf, "a"), { value: "Hi" });

    expect(contentOf(pdf, "a", 0)).toContain("/F1 9 Tf");
    expect(contentOf(pdf, "a", 0)).toContain("1 0 0 rg");
    expect(contentOf(pdf, "a", 1)).toContain("/F1 7 Tf");
    expect(contentOf(pdf, "a", 1)).toContain("0 0 1 rg");
  });

  it("chooses a size that fits if the field has none", () => {
    const sizes = (["x", "A text that is far too long for its field"] as const).map(text => {
      const pdf = withFields([`/T(a)/FT/Tx${WIDGET}`]);

      updateField(getTextField(pdf, "a"), { value: text });

      return Number(/([\d.]+) Tf/.exec(contentOf(pdf, "a"))?.[1]);
    });

    expect(sizes[0]).toBeGreaterThan(12);
    expect(sizes[1]).toBeLessThan(7);
  });

  it("leaves room for the descenders in a low field", () => {
    // The text was in the middle of its capitals, and lost everything below the line
    const pdf = withFields([
      "/T(a)/FT/Tx/DA(/Helv 10 Tf)/Type/Annot/Subtype/Widget/Rect[0 0 100 11]",
    ]);

    updateField(getTextField(pdf, "a"), { value: "gypsy" });

    const [, baseline] = /1 0 0 -1 [\d.]+ ([\d.]+) Tm/.exec(contentOf(pdf, "a")) ?? [];

    expect(11 - Number(baseline)).toBeGreaterThan(2);
  });

  it("puts text where Acrobat does, so that lines end at the same words", () => {
    /** The size, and where the first line begins, from the bottom */
    const firstOf = (size: string, more: string, value: string) => {
      const type = more.includes("/Opt") ? "/Ch" : "/Tx";
      const pdf = withFields([
        `/T(a)/FT${type}/Type/Annot/Subtype/Widget/Rect[0 0 ${size}]${more}`,
      ]);

      fillForm(pdf, { a: value });

      const [, x, y, points] =
        /1 0 0 -1 ([\d.]+) ([\d.]+) Tm\s+\S+ ([\d.]+) Tf/.exec(contentOf(pdf, "a")) ?? [];

      return [Number(points), Number(x), Number(size.split(" ")[1]) - Number(y)];
    };
    const near = (actual: number[], expected: number[]) =>
      expect(actual.every((value, i) => Math.abs(value - expected[i]) < 0.4)).toBe(true);

    // All of these are what Acrobat writes
    near(firstOf("150 22", "/DA(/Helv 12 Tf)", "test value"), [12, 2, 6.548]);
    near(firstOf("290.27 37.446", "/DA(/Helv 0 Tf)", "Hello World"), [26.267, 2, 8.978]);
    near(firstOf("299.93 733.62", "/DA(/Helv 12 Tf)/Ff 4096", "tx\nLine2"), [12, 2, 717.749]);
    near(firstOf("100 72", "/DA(/Helv 12 Tf)/Opt[(D)(E)]", "E"), [12, 2, 59.612]);

    expect(firstOf("272.58 49.32", "/DA(/Helv 18 Tf)/BS<</W 3>>", "This").slice(0, 2)).toEqual([
      ...[18, 6],
    ]);

    // Without enough room for that, the text begins further up instead of losing its last line
    const [, , low] = firstOf("100 32", "/DA(/Helv 12 Tf)/Ff 4096", "one\ntwo");

    expect(low).toBeGreaterThan(19);
    expect(low).toBeLessThan(20.1);
  });

  it("puts text to the right, in several lines, and into cells", () => {
    const pdf = withFields([
      `/T(right)/FT/Tx/Q 2/DA(/Helv 10 Tf)${WIDGET}`,
      `/T(lines)/FT/Tx/Ff 4096/DA(/Helv 6 Tf)${WIDGET}`,
      `/T(cells)/FT/Tx/Ff 16777216/MaxLen 4/DA(/Helv 10 Tf)${WIDGET}`,
      `/T(password)/FT/Tx/Ff 8192${WIDGET}`,
    ]);
    const starts = (name: string) =>
      [...contentOf(pdf, name).matchAll(/1 0 0 -1 ([\d.]+) ([\d.]+) Tm/g)].map(([, x, y]) => [
        Number(x),
        Number(y),
      ]);

    setFormFonts(pdf, [thai]);
    fillForm(pdf, { right: "1.00", lines: "one\ntwo", cells: "ก่ab", password: "secret" });

    // "1.00" is 19.46 wide, and there are 2 points beside it
    expect(starts("right")[0][0]).toBeCloseTo(98 - 19.46, 1);
    expect(contentOf(pdf, "lines")).toContain("(one)");
    expect(contentOf(pdf, "lines")).toContain("(two)");
    // A letter with its tone mark is in one cell
    expect(starts("cells")).toHaveLength(3);
    expect(contentOf(pdf, "password")).toContain("(******)");
    expect(getTextField(pdf, "password").value).toBe("secret");
  });
});

describe("the look of a filled field", () => {
  /** A field that has a look already, with a green area that no entry of the field knows */
  const drawn = (more: string, look = "0 1 0 rg 0 0 100 20 re f /Tx BMC (old) Tj EMC") =>
    [
      [`/T(a)/FT/Tx/DA(/Helv 10 Tf)/AP<</N 20 0 R>>${WIDGET}${more}`],
      { objects: { 20: streamSource(look, "/BBox[0 0 100 20]") } },
    ] as const;

  it("keeps what the file draws around the text", () => {
    const pdf = withFields([...drawn("")[0]], drawn("")[1]);

    updateField(getTextField(pdf, "a"), { value: "new" });

    const look = lookOf(pdf, "a");
    const parts = look?.dict.dict("Resources")?.dict("XObject");
    const background = parts?.stream(parts.keys()[0]);

    expect(background && textOf(decodeStream(background).data).trim()).toBe(
      "0 1 0 rg 0 0 100 20 re f",
    );
    expect(contentOf(pdf, "a")).not.toContain("old");
    expect(shownIn(pdf)).toBe("new");

    // It stays the same however often the field is filled in
    updateField(getTextField(pdf, "a"), { value: "newer" });
    expect(shownIn(pdf)).toBe("newer");
    expect(lookOf(pdf, "a")?.dict.dict("Resources")?.dict("XObject")?.keys()).toHaveLength(1);
  });

  // The background got one more drawing around it each time, and Chrome did not show it anymore after about 40
  it("keeps it as it is, however often the field changes", () => {
    const nested = {
      20: streamSource(
        "q 1 0 0 1 0 0 cm /X Do Q /Tx BMC EMC",
        "/BBox[0 0 100 20]/Resources<</XObject<</X 21 0 R>>>>",
      ),
      21: streamSource(
        "/X Do",
        "/BBox[0 0 100 20]/Subtype/Form/Resources<</XObject<</X 22 0 R>>>>",
      ),
      22: streamSource("0 1 0 rg 0 0 100 20 re f", "/BBox[0 0 100 20]/Subtype/Form"),
    };
    const smaller = {
      20: streamSource(
        "q .5 0 0 1 0 0 cm /X Do Q /Tx BMC EMC",
        "/BBox[0 0 100 20]/Resources<</XObject<</X 22 0 R>>>>",
      ),
      22: nested[22],
    };

    for (const [objects, depth] of [
      [drawn("")[1].objects, 1],
      // As Kradat 0.5 saved it
      [nested, 1],
      // Without what is around it, it would be larger
      [smaller, 2],
    ] as const) {
      const pdf = withFields([...drawn("")[0]], { objects });

      for (let i = 0; i < 5; i++) {
        updateField(getTextField(pdf, "a"), { value: `${i}` });
      }

      const inside = ({ dict }: PdfStream) => {
        const drawings = dict.dict("Resources")?.dict("XObject");

        return drawings?.stream(drawings.keys()[0]);
      };
      const parts: PdfStream[] = [];

      for (let part = lookOf(pdf, "a"); part; part = inside(part)) {
        parts.push(part);
      }

      expect(parts).toHaveLength(depth + 1);
      expect(textOf(decodeStream(parts.at(-1)!).data).trim()).toBe("0 1 0 rg 0 0 100 20 re f");
    }
  });

  it("keeps it also if the field changes twice before the document is saved", () => {
    // The first change was not written yet, so that the second one saw an empty field
    const pdf = withFields([...drawn("")[0]], drawn("")[1]);

    updateField(getTextField(pdf, "a"), { value: "new" });
    updateField(getTextField(pdf, "a"), { value: "newer" });
    expect(contentOf(pdf, "a")).toContain(" Do");
  });

  it("is drawn anew if the text of the file has no mark, or the file says it is outdated", () => {
    const entries = "/MK<</BG[1 1 0]/BC[1 0 0]>>/BS<</W 2>>";
    const withoutMark = "0 1 0 rg 0 0 100 20 re f (old) Tj";

    for (const [fields, options] of [
      drawn(entries, withoutMark),
      drawn(entries, `${withoutMark} /Tx BMC EMC`),
      // What the file draws is wrong there: keeping it lost the area behind the text
      [drawn(entries)[0], { ...drawn(entries)[1], form: "/NeedAppearances true" }] as const,
    ]) {
      const pdf = withFields([...fields], options);

      updateField(getTextField(pdf, "a"), { value: "new" });

      const content = contentOf(pdf, "a");

      expect(content).toContain("1 1 0 rg\n0 0 100 20 re");
      expect(content).toContain("1 0 0 RG\n2 w\n1 1 98 18 re");
      expect(content).not.toContain(" Do");
      expect(shownIn(pdf)).toBe("new");
    }
  });

  it("is drawn for all fields if the file leaves that to the viewer", () => {
    const pdf = withFields(
      [`/T(a)/FT/Tx/V(first)${WIDGET}`, `/T(b)/FT/Tx${WIDGET.replace("60 110 80", "20 110 40")}`],
      { form: "/NeedAppearances true" },
    );

    updateField(getTextField(pdf, "b"), { value: "second" });

    const form = reload(pdf).catalog.dict("AcroForm");

    // Otherwise viewers draw all fields again, with fonts that may lack letters
    expect(form?.has("NeedAppearances")).toBe(false);
    expect(shownIn(pdf)).toBe("first\nsecond");
  });

  it("stays with the viewer if another field has letters without a font", () => {
    const pdf = withFields([`/T(a)/FT/Tx/V<FEFF0E01>${WIDGET}`, `/T(b)/FT/Tx${WIDGET}`], {
      form: "/NeedAppearances true",
    });

    updateField(getTextField(pdf, "b"), { value: "second" });
    expect(getTextField(pdf, "b").value).toBe("second");
    expect(pdf.catalog.dict("AcroForm")?.bool("NeedAppearances")).toBe(true);
  });

  // One letter without a font was enough: all fields kept their old drawings, and these came on the page. The values were
  // gone without a word
  it("is that of its value when it gets a part of the page, also if the viewer had to draw it", () => {
    const OLD = streamSource("/Tx BMC (old) Tj EMC", "/BBox[0 0 100 20]");
    const [THAI, LATIN] = [
      "/T(a)/FT/Tx/V<FEFF0E01>/AP<</N 20 0 R>>",
      "/T(b)/FT/Tx/V(new)/AP<</N 20 0 R>>",
    ];
    const at = (y: number) => WIDGET.replace("60 110 80", `${y} 110 ${y + 20}`);
    const flatten: Record<string, (pdf: PdfDocument) => void> = {
      flattenForm,
      flattenPdf,
      flattenField: pdf => getFields(pdf).forEach(field => flattenField(pdf, field)),
      "flattenForm after a change": pdf => {
        fillForm(pdf, { b: "newer" });
        fillForm(pdf, { b: "new" });
        flattenForm(pdf);
      },
    };

    for (const [name, call] of Object.entries(flatten)) {
      const missing: string[] = [];
      const load = { onError: ({ text }: PdfError) => missing.push(text!) };
      const source = { form: "/NeedAppearances true", objects: { 20: OLD } };
      const pdf = withFields([THAI + at(60), LATIN + at(20)], { ...source, load });

      call(pdf);
      expect([name, shownIn(pdf), missing]).toEqual([name, "ก\nnew", ["ก"]]);

      const other = withFields([THAI + at(60), LATIN + at(20)], source);

      // During development, this is an error, as with all other text
      expect(() => call(other)).toThrow("ก (U+0E01)");
      setFormFonts(other, [thai]);
      call(other);
      expect([name, shownIn(other)]).toEqual([name, "ก\nnew"]);
    }
  });

  it("stays with the viewer only as long as there is a field that cannot be drawn", () => {
    const isLeft = (pdf: PdfDocument) => pdf.catalog.dict("AcroForm")!.has("NeedAppearances");

    for (const change of [
      pdf => setFormFonts(pdf, [thai]),
      pdf => updateField(getTextField(pdf, "a"), { value: "Latin" }),
      pdf => removeField(pdf, getField(pdf, "a")!),
    ] satisfies Array<(pdf: PdfDocument) => void>) {
      const pdf = withFields(
        [`/T(a)/FT/Tx/V<FEFF0E01>${WIDGET}`, `/T(b)/FT/Tx/V(first)${WIDGET}`],
        { form: "/NeedAppearances true" },
      );

      fillForm(pdf, { b: "second" });
      expect(isLeft(pdf)).toBe(true);
      change(pdf);
      expect(isLeft(pdf)).toBe(false);
    }
  });

  it("does not take the formatting from fields that are only drawn again", () => {
    const pdf = withFields(
      [`/T(a)/FT/Tx/Ff 33554432/V(x)/RV(<p><b>x</b></p>)${WIDGET}`, `/T(b)/FT/Tx${WIDGET}`],
      { form: "/NeedAppearances true" },
    );
    const hasFormatting = () => getTextField(pdf, "a").dict.has("RV");

    fillForm(pdf, { b: "new" });
    expect(hasFormatting()).toBe(true);
    // Viewers would go on to show the old text
    fillForm(pdf, { a: "new" });
    expect(hasFormatting()).toBe(false);
  });

  it("has edges of all kinds", () => {
    const edge = (style: string) => {
      const pdf = withFields([`/T(a)/FT/Tx/MK<</BC[1 0 0]>>/BS<</W 1${style}>>${WIDGET}`]);

      updateField(getTextField(pdf, "a"), { value: "x" });

      return contentOf(pdf, "a").split("/Tx BMC")[0];
    };

    expect(edge("")).toContain("0.5 0.5 99 19 re\nS");
    expect(edge("/S/D/D[4 2]")).toContain("[4 2] 0 d");
    expect(edge("/S/U")).toContain("0 19.5 m\n100 19.5 l\nS");
    expect(edge("/S/B")).toContain("0.6 g");
    expect(edge("/S/I")).toContain("0.75 g");
  });

  it("is turned with the field", () => {
    const pdf = withFields(
      ["/T(a)/FT/Tx/MK<</R 90>>/Type/Annot/Subtype/Widget/Rect[100 0 120 100]"],
      { page: "/Rotate 90" },
    );

    updateField(getTextField(pdf, "a"), { value: "Upright" });

    const look = lookOf(pdf, "a");

    expect(look?.dict.numbers("BBox")).toEqual([0, 0, 100, 20]);
    expect(look?.dict.numbers("Matrix")).toEqual([0, 1, -1, 0, 0, 0]);

    flattenPdf(pdf);

    const [line] = extractText(reload(pdf).pages[0]).lines;

    expect(line.text).toBe("Upright");
    expect(line.box.width).toBeGreaterThan(line.box.height);
  });

  it("is missing for a field without a size, which only keeps a value", () => {
    const pdf = withFields(["/T(a)/FT/Tx/Type/Annot/Subtype/Widget/Rect[0 0 0 0]"]);

    updateField(getTextField(pdf, "a"), { value: "kept" });
    expect(getTextField(reload(pdf), "a").value).toBe("kept");
    expect(lookOf(pdf, "a")).toBeUndefined();
    flattenPdf(pdf);
    expect(getFields(pdf).length).toBe(0);
  });
});

describe("the font of a field", () => {
  /** The font of the form shows A to C, with codes from 1 on, as fonts in files can */
  const own = (more = "") =>
    "<</Type/Font/Subtype/TrueType/BaseFont/Own/FirstChar 1/LastChar 3/Widths[700 700 700]" +
    `/Encoding<</Differences[1/A/B/C]>>${more}>>`;
  const withOwn = (font: string) =>
    withFields([`/T(a)/FT/Tx/DA(/Own 10 Tf)${WIDGET}`], {
      form: `/DR<</Font<</Own ${font}/Helv ${HELVETICA}>>>>`,
    });

  it("is the one of the file, with its codes", () => {
    // It has other codes for A to C as well, but does not say how wide their letters are
    const pdf = withOwn(own());

    updateField(getTextField(pdf, "a"), { value: "CAB" });
    expect(fontsOf(pdf, "a")).toEqual(["Own"]);
    expect(contentOf(pdf, "a")).toContain("(\u0003\u0001\u0002) Tj");
    expect(shownIn(pdf)).toBe("CAB");
  });

  it("is another one for the whole text if it has only a part of the letters", () => {
    const pdf = withOwn(own());

    // "CAB" would stand out between the others
    updateField(getTextField(pdf, "a"), { value: "CABLE" });
    expect(fontsOf(pdf, "a")).toEqual(["Helvetica"]);
    expect(shownIn(pdf)).toBe("CABLE");
  });

  // Nobody heard that the text of a filled form looked different
  it("is a warning if it is another one that nobody asked for", () => {
    const told: string[] = [];
    const onWarning = ({ message }: PdfError) => told.push(message);
    const fill = (value: string, prepare: (pdf: PdfDocument) => void = () => {}) => {
      const pdf = loadPdf(savePdf(withOwn(own())), { onWarning });

      prepare(pdf);
      fillForm(pdf, { a: value });

      return told.splice(0);
    };

    expect(fill("CAB")).toEqual([]);
    expect(fill("CABLE")).toEqual([
      'The field "a" has another font now, because the font Own in the file does not have all letters of its text. ' +
        "To choose the font, use setFormFonts()",
    ]);
    expect(fill("CABLE", pdf => setFormFonts(pdf, [getStandardFont("Courier")]))).toEqual([]);
  });

  it("is followed by the fonts of the form for letters that it lacks", () => {
    const pdf = withFields([`/T(a)/FT/Tx${WIDGET}`]);

    expect(() => {
      updateField(getTextField(pdf, "a"), { value: "ก 1" });
    }).toThrow("ก (U+0E01)");
    // Nothing of it was done
    expect(getTextField(pdf, "a").value).toBe("");
    expect(getTextField(pdf, "a").dict.has("AP")).toBe(false);

    setFormFonts(pdf, [thai]);
    updateField(getTextField(pdf, "a"), { value: "ก 1" });
    expect(shownIn(pdf)).toBe("ก 1");
    expect(fontsOf(pdf, "a")).toHaveLength(2);
  });

  // The field already had a font with all letters, because it was filled in before. This font only had what the file knows
  // of it, so that signs above Thai letters were at the wrong place, and what somebody chose for the form was not used
  it("is one that was chosen for the form, also if what the field shows now has all letters", () => {
    const pdf = withOwn(own());

    setFormFonts(pdf, [getStandardFont("Courier")]);
    fillForm(pdf, { a: "CABLE" });

    for (const [fonts, name] of [
      [[], "Courier"],
      [[getStandardFont("Times-Roman")], "Times-Roman"],
    ] as const) {
      const loaded = loadPdf(savePdf(pdf));

      setFormFonts(loaded, fonts);
      fillForm(loaded, { a: "CABEL" });
      expect(fontsOf(loaded, "a")).toEqual([name]);
    }
  });

  it("does not have to have all letters, if the document goes on without them", () => {
    const seen: string[] = [];
    const pdf = withFields([`/T(a)/FT/Tx${WIDGET}`], {
      load: { onError: ({ text }) => seen.push(text!) },
    });

    updateField(getTextField(pdf, "a"), { value: "ก 1" });
    expect(getTextField(pdf, "a").value).toBe("ก 1");
    expect(seen).toEqual(["ก"]);
  });

  it("changes nothing if the caller stops at letters that it lacks", () => {
    const kinds = {
      line: "/FT/Tx",
      lines: "/FT/Tx/Ff 4096",
      cells: "/FT/Tx/Ff 16777216/MaxLen 5",
    };

    for (const kind of Object.values(kinds)) {
      const pdf = withFields([`/T(a)/V(old)${kind}${WIDGET}`], {
        load: {
          onError: error => {
            throw new Error("mine", { cause: error });
          },
        },
      });
      const field = getTextField(pdf, "a");

      expect(() => {
        updateField(field, { value: "ก 1" });
      }).toThrow("mine");
      expect(field.value).toBe("old");
      expect(field.dict.has("AP")).toBe(false);
    }
  });

  it("leaves letters that it lacks to a viewer that draws all fields itself", () => {
    // Boxes would take the place of letters that the viewer may know
    const pdf = withFields([`/T(a)/FT/Tx/V<FEFF0E01>${WIDGET}`, `/T(b)/FT/Tx${WIDGET}`], {
      form: "/NeedAppearances true",
      load: { onError: () => undefined },
    });

    updateField(getTextField(pdf, "b"), { value: "x" });
    expect(pdf.catalog.dict("AcroForm")?.bool("NeedAppearances")).toBe(true);
  });

  it("can be known by its usual name, or only to the look that the field has", () => {
    const pdf = withFields(
      [
        `/T(a)/FT/Tx/DA(/TiBo 10 Tf)${WIDGET}`,
        `/T(b)/FT/Tx/DA(/F9 10 Tf)/AP<</N 20 0 R>>${WIDGET}`,
      ],
      {
        objects: {
          20: streamSource("", `/BBox[0 0 100 20]/Resources<</Font<</F9 ${own()}>>>>`),
        },
      },
    );

    fillForm(pdf, { a: "x", b: "ABC" });
    expect(fontsOf(pdf, "a")).toEqual(["Times-Bold"]);
    expect(fontsOf(pdf, "b")).toEqual(["Own"]);
  });

  it("can be changed, with the size, the color and the side", () => {
    const pdf = withFields([`/T(a)/FT/Tx/V(1)${WIDGET}`]);

    updateField(getTextField(pdf, "a"), {
      font: "Courier",
      fontSize: 8,
      color: "#ff0000",
      align: "right",
    });

    const again = reload(pdf);

    expect(contentOf(again, "a")).toContain("1 0 0 rg");
    expect(fontsOf(again, "a")).toEqual(["Courier"]);

    // Also for what comes later, and in other programs
    updateField(getTextField(again, "a"), { value: "2" });
    expect(getTextField(again, "a").dict.text("DA")).toBe("/Cour 8 Tf 1 0 0 rg");
    expect(getTextField(again, "a").dict.number("Q")).toBe(2);
    expect(fontsOf(again, "a")).toEqual(["Courier"]);

    updateField(getTextField(again, "a"), { fontSize: "auto" });
    expect(getTextField(again, "a").dict.text("DA")).toBe("/Cour 0 Tf 1 0 0 rg");
  });
});

describe("filling in choices", () => {
  const button = (state: string, more = "") =>
    `<</Parent 10 0 R/AP<</N<</${state} 30 0 R/Off 31 0 R>>>>${more}${WIDGET}>>`;
  const looks = {
    30: streamSource("1 g", "/BBox[0 0 1 1]"),
    31: streamSource("0 g", "/BBox[0 0 1 1]"),
  };
  const radio = (more = "", second = "") =>
    withFields([`/T(a)/FT/Btn/Ff 32768/Kids[20 0 R 21 0 R]${more}`], {
      onPage: [20, 21],
      objects: { ...looks, 20: button("0"), 21: button("1", second) },
    });
  const statesOf = (field: PdfRadioGroup) => field.places.map(({ dict }) => dict.name("AS"));

  it("checks a box with the state that the file has for it", () => {
    const pdf = withFields(
      [`/T(a)/FT/Btn/V/Off/AS/Off/AP<</N<</Ja 30 0 R/Off 31 0 R>>>>${WIDGET}`],
      { objects: looks },
    );
    const field = getCheckbox(pdf, "a");

    updateField(field, { value: true });
    expect(field.dict.name("V")).toBe("Ja");
    expect(field.dict.name("AS")).toBe("Ja");
    // The file has its own look for it
    expect(field.dict.dict("AP")?.dict("N")?.ref("Ja")?.num).toBe(30);
    expect(getCheckbox(reload(pdf), "a").value).toBe(true);

    updateField(field, { value: false });
    expect(field.dict.name("AS")).toBe("Off");
    expect(field.value).toBe(false);
  });

  it("draws a box for which the file has nothing", () => {
    const pdf = withFields([`/T(a)/FT/Btn/MK<</CA(8)/BC[0]>>${WIDGET}`]);

    updateField(getCheckbox(pdf, "a"), { value: true });
    expect(getCheckbox(pdf, "a").dict.name("AS")).toBe("Yes");

    // A cross, as the file asks for. It has 12 corners, and needs no font
    const looks = getCheckbox(pdf, "a").dict.dict("AP")!.dict("N")!;
    const [on, off] = ["Yes", "Off"].map(state => textOf(decodeStream(looks.stream(state)!).data));

    expect(on.match(/ l$/gm)).toHaveLength(11);
    expect(on).not.toContain("Tf");
    expect(off).not.toContain(" l");
  });

  // What was read can be written back. It was an error, so nobody could copy the values of such a file
  // Copying a form with `fillForm(pdf, getFormValues(pdf))` was an error, or lost what people saw
  it("takes back all that a file has, also what nobody could fill in", () => {
    const thaiText = "<FEFF0E2A0E27>";
    const look = "/AP<</N 5 0 R>>";
    const pdf = withFields(
      [
        `/T(long)/FT/Tx/MaxLen 3/V(12345)${WIDGET}`,
        `/T(list)/FT/Ch/Opt[(x)(y)]/V[(x)(y)]${WIDGET}`,
        `/T(text)/FT/Tx/V${thaiText}${WIDGET}${look}`,
        `/T(one)/FT/Ch/Ff 131072/Opt[${thaiText}]/V${thaiText}${WIDGET}${look}`,
        `/T(many)/FT/Ch/Opt[${thaiText}]/V${thaiText}${WIDGET}${look}`,
      ],
      { objects: { 5: streamSource("0 0 1 1 re f", "/Subtype/Form/BBox[0 0 100 20]") } },
    );
    const values = getFormValues(pdf);

    expect(values).toEqual({
      ...{ long: "12345", list: ["x", "y"], text: "สว", one: "สว", many: ["สว"] },
    });
    fillForm(pdf, values);
    expect(getFormValues(reload(pdf))).toEqual(values);
    expect(shownIn(pdf)).toContain("12345");

    for (const name of ["text", "one", "many"]) {
      expect(contentOf(pdf, name)).toBe("0 0 1 1 re f");
    }

    expect(() => fillForm(pdf, { long: "1234" })).toThrow("can have up to 3 characters");
    expect(() => fillForm(pdf, { list: ["y", "x"] })).toThrow("can have only one option");
  });

  it("keeps a value that is none of the options, but takes no other", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const place = { page, x: 10, y: 10, width: 80, height: 40 };
    const options = ["a", "b"];

    addDropdown(pdf, { ...place, name: "one", options }).dict.set("V", PdfString.ofText("old"));
    addListBox(pdf, { ...place, name: "many", options }, { multiple: true }).dict.set("V", [
      ...[PdfString.ofText("old"), PdfString.ofText("a")],
    ]);
    addRadioGroup(pdf, { name: "radio", options: [{ ...place, value: "a" }] }).dict.set(
      "V",
      PdfName.of("old"),
    );

    const values = getFormValues(pdf);

    expect(values).toEqual({ one: "old", many: ["old", "a"], radio: "old" });
    fillForm(pdf, values);
    expect(getFormValues(reload(pdf))).toEqual(values);
    expect(() => fillForm(pdf, { one: "new" })).toThrow('has no option "new"');
    expect(() => fillForm(pdf, { many: ["new"] })).toThrow('has no option "new"');
    expect(() => fillForm(pdf, { radio: "new" })).toThrow('has no option "new"');
  });

  it("switches on one of the buttons, and the others off", () => {
    const pdf = radio();
    const field = getRadioGroup(pdf, "a");

    expect(field.options).toEqual([{ value: "0" }, { value: "1" }]);
    expect(field.value).toBeUndefined();
    updateField(field, { value: "1" });
    expect(statesOf(field)).toEqual(["Off", "1"]);
    updateField(field, { value: "0" });
    expect(statesOf(field)).toEqual(["0", "Off"]);
    expect(getRadioGroup(reload(pdf), "a").value).toBe("0");
    expect(() => {
      updateField(field, { value: "2" });
    }).toThrow('The field "a" has no option "2", only "0", "1"');
    updateField(field, { value: null });
    expect(statesOf(field)).toEqual(["Off", "Off"]);
  });

  it("knows the values of buttons whose states are only numbers", () => {
    const pdf = radio("/Opt[(Small)(Large)]/V/1");
    const field = getRadioGroup(pdf, "a");

    expect(field.options).toEqual([{ value: "Small" }, { value: "Large" }]);
    expect(field.value).toBe("Large");
    updateField(field, { value: "Small" });
    expect(field.dict.name("V")).toBe("0");
    expect(statesOf(field)).toEqual(["0", "Off"]);
  });

  it("gives buttons without a look different states", () => {
    // Both were "Yes", so that they could only be on together
    const pdf = withFields(["/T(a)/FT/Btn/Ff 32768/Kids[20 0 R 21 0 R]"], {
      onPage: [20, 21],
      objects: { 20: `<</Parent 10 0 R${WIDGET}>>`, 21: `<</Parent 10 0 R${WIDGET}>>` },
    });
    const field = getRadioGroup(pdf, "a");

    updateField(field, { value: "1" });
    expect(statesOf(field)).toEqual(["Off", "1"]);
  });

  it("trusts what can be seen if there is no value", () => {
    const pdf = radio("", "/AS/1");

    expect(getRadioGroup(pdf, "a").value).toBe("1");
  });

  it("chooses options by their value or by what people see", () => {
    const pdf = withFields([
      `/T(one)/FT/Ch/Ff 131072/Opt[[(TH)(Thailand)][(LA)(Laos)]]${WIDGET}`,
      `/T(free)/FT/Ch/Ff 393216/Opt[(a)]${WIDGET}`,
      `/T(many)/FT/Ch/Ff 2097152/Opt[(a)(b)(c)]${WIDGET}`,
      `/T(list)/FT/Ch/Opt[(a)(b)]/TI 1${WIDGET}`,
    ]);

    fillForm(pdf, { one: "Thailand", free: "other", many: ["c", "a"], list: "b" });
    expect(getFormValues(pdf)).toEqual({
      one: "TH",
      free: "other",
      many: ["c", "a"],
      list: ["b"],
    });
    expect(getField(pdf, "one")?.dict.numbers("I")).toEqual([0]);
    expect(getField(pdf, "free")?.dict.has("I")).toBe(false);
    expect(getField(pdf, "many")?.dict.numbers("I")).toEqual([0, 2]);
    // People see the name, not the value
    expect(contentOf(pdf, "one")).toContain("(Thailand)");
    // This list was scrolled down by one line
    expect(contentOf(pdf, "list")).not.toContain("(a)");

    fillForm(pdf, { one: "LA" });
    expect(getFormValues(pdf).one).toBe("LA");
    expect(() => fillForm(pdf, { one: "XX" })).toThrow('has no option "XX", only "TH", "LA"');
    expect(() => fillForm(pdf, { list: ["a", "b"] })).toThrow("can have only one option");
    expect(() => fillForm(pdf, { many: ["d"] })).toThrow('has no option "d"');
    updateField(getDropdown(pdf, "one"), { value: null });
    expect(getDropdown(pdf, "one").value).toBeUndefined();
  });
});

describe("limits and flags", () => {
  it("lets no text be longer than the field allows", () => {
    const pdf = withFields([`/T(a)/FT/Tx/MaxLen 3/V(old)${WIDGET}`]);

    expect(() => {
      updateField(getTextField(pdf, "a"), { value: "1234" });
    }).toThrow('The field "a" can have up to 3 characters, not 4');
    expect(getTextField(pdf, "a").value).toBe("old");
  });

  it("can be changed", () => {
    const pdf = withFields([`/T(a)/FT/Tx/Ff 4097/TU(Label)/F 68${WIDGET}`]);
    const field = getTextField(pdf, "a");

    expect([field.readOnly, field.required, field.multiline]).toEqual([true, false, true]);
    expect(field.label).toBe("Label");
    updateField(field, { readOnly: false });
    updateField(field, { required: true });
    updateField(field, { label: "ชื่อ" });

    const again = getTextField(reload(pdf), "a");

    expect([again.readOnly, again.required, again.multiline]).toEqual([false, true, true]);
    expect(again.label).toBe("ชื่อ");
    // Some viewers look only at the flags of the place
    expect(again.dict.number("F")).toBe(4);
  });
});

describe("files with more than a form", () => {
  it("lose the form in the old format when something changes", () => {
    // Some viewers show that one, with the old values
    const source = () =>
      withFields([`/T(a)/FT/Tx${WIDGET}`], {
        form: "/XFA 20 0 R",
        objects: { 20: streamSource("<xdp/>") },
      });
    const pdf = source();

    expect(getFormValues(pdf)).toEqual({ a: "" });
    expect(reload(pdf).catalog.dict("AcroForm")?.has("XFA")).toBe(true);
    updateField(getTextField(pdf, "a"), { value: "1" });
    expect(reload(pdf).catalog.dict("AcroForm")?.has("XFA")).toBe(false);
  });

  it("can be saved with only the changes at the end", () => {
    const pdf = withFields([`/T(a)/FT/Tx${WIDGET}`, `/T(b)/FT/Tx/V(same)${WIDGET}`]);
    const before = savePdf(pdf);
    const again = loadPdf(before);

    updateField(getTextField(again, "a"), { value: "new" });

    const after = savePdf(again, { incremental: true });

    expect(textOf(after.subarray(0, before.length))).toBe(textOf(before));
    expect(getFormValues(loadPdf(after))).toEqual({ a: "new", b: "same" });
  });
});

/** What the first page draws one after the other, each with the drawing that it uses */
function drawnOn(pdf: PdfDocument): string[] {
  const [page] = reload(pdf).pages;
  const parts = page.dict.dict("Resources")?.dict("XObject");

  return [...textOf(pageContent(page.dict)).matchAll(/\/(\S+) Do/g)].map(([, name]) => {
    const part = parts?.stream(name);

    return part ? textOf(decodeStream(part).data) : "";
  });
}

describe("removing and flattening", () => {
  it("removes a field from the form and the page, with names that have nothing left", () => {
    const pdf = withFields(["/T(a)/Kids[20 0 R]", `/T(b)/FT/Tx${WIDGET}`], {
      onPage: [20, 11],
      form: "/CO[20 0 R 11 0 R]",
      objects: { 20: `<</T(c)/Parent 10 0 R/FT/Tx${WIDGET}>>` },
    });

    removeField(pdf, getTextField(pdf, "a.c"));
    expect(getFormValues(pdf)).toEqual({ b: "" });

    const form = reload(pdf).catalog.dict("AcroForm");

    expect(form?.array("Fields")).toHaveLength(1);
    expect(form?.array("CO")).toHaveLength(1);
    expect(pdf.pages[0].dict.array("Annots")).toHaveLength(1);
  });

  it("makes what the fields look like a part of the page", () => {
    const pdf = withFields(
      [
        `/T(a)/FT/Tx/V(Drawn by us)${WIDGET}`,
        `/T(b)/FT/Btn/V/Yes/AS/Yes/AP<</N<</Yes 20 0 R/Off 21 0 R>>>>${WIDGET}`,
        `/T(c)/FT/Tx/V(hidden)/F 2${WIDGET}`,
        "/T(d)/FT/Sig/AP<</N 22 0 R>>/Type/Annot/Subtype/Widget/Rect[0 0 100 10]",
      ],
      {
        objects: {
          20: streamSource("0 g", "/BBox[0 0 1 1]"),
          21: streamSource("1 g", "/BBox[0 0 1 1]"),
          // Its font is only in the resources of the form
          22: streamSource("BT /Helv 8 Tf (Signed) Tj ET", "/BBox[0 0 100 10]"),
        },
      },
    );

    flattenPdf(pdf);

    const again = reload(pdf);
    const [page] = again.pages;
    const parts = page.dict.dict("Resources")?.dict("XObject");
    const contents = (parts?.keys() ?? []).map(key => {
      const part = parts?.stream(key);

      return part ? textOf(decodeStream(part).data) : "";
    });

    expect(extractText(page).text).toBe("Drawn by us\nSigned");
    expect(
      (parts?.keys() ?? []).filter(key =>
        parts?.stream(key)?.dict.dict("Resources")?.dict("Font")?.has("Helv"),
      ),
    ).toHaveLength(1);
    expect(contents).toContain("0 g");
    expect(contents).not.toContain("1 g");
    expect(page.dict.has("Annots")).toBe(false);
    expect(again.catalog.has("AcroForm")).toBe(false);
    expect(getFields(again).length).toBe(0);
  });

  it("has fields above comments, and otherwise the order of the page", () => {
    // A square that was made to stand behind the fields covered them afterwards
    const box = (num: number) => `/AP<</N ${num} 0 R>>${WIDGET}`;
    const pdf = withFields([`/T(a)/FT/Tx${box(20)}`, `/T(b)/FT/Tx${box(21)}`], {
      onPage: [11, 12, 10],
      objects: {
        12: "<</Type/Annot/Subtype/Square/Rect[0 0 200 100]/AP<</N 22 0 R>>>>",
        20: streamSource("0 g", "/BBox[0 0 100 20]"),
        21: streamSource("0.5 g", "/BBox[0 0 100 20]"),
        22: streamSource("1 g", "/BBox[0 0 200 100]"),
      },
    });

    flattenPdf(pdf);
    expect(drawnOn(pdf)).toEqual(["1 g", "0.5 g", "0 g"]);
  });

  it("draws the box around a mark if the file leaves that to the viewer", () => {
    // TCPDF writes them like this. Only the mark was left of a box that is on, and nothing of others
    const box = (state: string) =>
      `/FT/Btn/V/${state}/AS/${state}/MK<</BG[1 1 0]/BC[1 0 0]>>/BS<</W 2>>/AP<</N<</Yes 20 0 R/Off/Off>>>>${WIDGET}`;
    const fields = [`/T(a)${box("Yes")}`, `/T(b)${box("Off")}`];
    const objects = { 20: streamSource("0 g", "/BBox[0 0 100 20]") };
    const pdf = withFields(fields, { form: "/NeedAppearances true", objects });

    flattenPdf(pdf);

    const looks = drawnOn(pdf);

    expect(looks).toHaveLength(2);

    for (const look of looks) {
      expect(look).toContain("1 1 0 rg\n0 0 100 20 re");
      expect(look).toContain("1 0 0 RG\n2 w\n1 1 98 18 re");
    }

    // The others say with it that there is nothing to see
    const complete = withFields(fields, { objects });

    flattenPdf(complete);
    expect(drawnOn(complete)).toEqual(["0 g"]);
  });

  it("flattens one field, and leaves the others", () => {
    const pdf = withFields([
      `/T(a)/FT/Tx/V(fixed)${WIDGET}`,
      `/T(b)/FT/Tx/V(free)${WIDGET.replace("60 110 80", "20 110 40")}`,
    ]);

    flattenField(pdf, getTextField(pdf, "a"));
    expect(getFormValues(pdf)).toEqual({ b: "free" });
    expect(extractText(reload(pdf).pages[0]).text).toBe("fixed");
  });

  it("removes and flattens a field once, and only in its own document", () => {
    const load = () => withFields([`/T(a)/FT/Tx/V(fixed)${WIDGET}`]);
    const [pdf, other] = [load(), load()];
    const field = getTextField(pdf, "a");

    for (const change of [removeField, flattenField]) {
      // It was gone from its own document, which the caller did not name
      expect(() => change(other, field)).toThrow("belongs to another document");
      expect(getFormValues(pdf)).toEqual({ a: "fixed" });
    }

    flattenField(pdf, field);
    // Nothing is left to draw or to remove
    flattenField(pdf, field);
    removeField(pdf, field);
    expect(extractText(reload(pdf).pages[0]).lines.map(({ text }) => text)).toEqual(["fixed"]);
    expect(textOf(pageContent(pdf.pages[0].dict)).match(/ Do$/gm)).toHaveLength(1);
  });

  it("takes the fields of a removed page out of the form", () => {
    const pdf = withFields(["/T(a)/FT/Tx/V(both)/Kids[20 0 R 21 0 R]", `/T(b)/FT/Tx${WIDGET}`], {
      onPage: [20, 11],
      objects: {
        2: "<</Type/Pages/Kids[3 0 R 5 0 R]/Count 2>>",
        5: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[21 0 R]>>",
        20: `<</Parent 10 0 R${WIDGET}>>`,
        21: `<</Parent 10 0 R${WIDGET}>>`,
      },
    });
    const field = getTextField(pdf, "a");

    expect(field.places).toHaveLength(2);
    removePage(pdf, pdf.pages[0]);
    expect(getFormValues(pdf)).toEqual({ a: "both" });
    expect(field.places).toHaveLength(1);
    expect(getTextField(reload(pdf), "a").dict.array("Kids")).toHaveLength(1);
    removePage(pdf, pdf.pages[0]);
    expect(getFields(pdf).length).toBe(0);
  });
});
