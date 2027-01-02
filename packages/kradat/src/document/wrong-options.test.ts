/** Options that come from data, and have something else than the type says. TypeScript does not see that. */

import { textOf } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { addNote, addTextBoxAnnotation } from "../annotations/add-comments";
import { addLineAnnotation, addRectangleAnnotation } from "../annotations/add-shapes";
import { addButton, addDropdown, addSignatureField, addTextField } from "../forms/add-field";
import { addTag } from "../graphics/tags";
import { drawSvg } from "../svg/draw-svg";
import { PdfError } from "../syntax/errors";
import { PdfString } from "../syntax/values";
import { addAttachment, getAttachments } from "./attachments";
import { addBookmark } from "./bookmarks";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { loadPdf } from "./load";
import type { PdfPage } from "./page";
import { addPage } from "./pages";
import { protectPdf } from "./protect";
import { savePdf } from "./save";

const PLACE = { x: 10, y: 20, width: 100, height: 40 };
const DATA = new Uint8Array(1);
const { NODE_ENV } = process.env;
const { warn } = console;
let warnings: string[] = [];

beforeEach(() => {
  warnings = [];
  console.warn = (text: string) => warnings.push(text);
  process.env.NODE_ENV = "production";
});

afterEach(() => {
  console.warn = warn;
  process.env.NODE_ENV = NODE_ENV;
});

/** An option with this value, whatever its type says */
const having = (name: string, value: unknown): object => ({ [name]: value });

const start = (tagged = false): [PdfDocument, PdfPage] => {
  const pdf = createPdf({ tagged });

  return [pdf, addPage(pdf)];
};

/** What it is in development. In production, the document can be saved */
function check(
  act: (pdf: PdfDocument, page: PdfPage) => unknown,
  message: string,
  outcome: string,
): void {
  const [pdf, page] = start();

  warnings = [];
  process.env.NODE_ENV = "production";
  act(pdf, page);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain(`${message}. ${outcome}`);
  expect(textOf(savePdf(pdf))).not.toMatch(/NaN|Infinity|undefined|\[object/);

  process.env.NODE_ENV = "development";

  let error: unknown;

  try {
    act(...start());
  } catch (caught) {
    error = caught;
  }

  expect(error).toBeInstanceOf(PdfError);
  expect(String(error)).toBe(`PdfError: ${message}`);
}

// A number stopped production with a TypeError that said nothing about it. Before, it was an empty text
describe("a number where a text belongs", () => {
  const field = { name: "a", ...PLACE };
  const CALLS: Record<
    string,
    [string, (value: object, pdf: PdfDocument, page: PdfPage) => unknown]
  > = {
    "the label of a field": [
      "label",
      (options, pdf, page) => addTextField(pdf, { ...field, page }, options).label,
    ],
    "the text of a button": [
      "text",
      (options, pdf, page) => addButton(pdf, { ...field, page }, options).text,
    ],
    "the author of a comment": [
      "author",
      (options, _, page) => addNote(page, { x: 0, y: 0, contents: "a" }, options).author,
    ],
    "the contents of a shape": [
      "contents",
      (options, _, page) => addRectangleAnnotation(page, PLACE, options).contents,
    ],
    "the description of a file": [
      "description",
      (options, pdf) => addAttachment(pdf, { name: "a", data: DATA }, options).description,
    ],
    "the type of a file": [
      "mimeType",
      (options, pdf) => addAttachment(pdf, { name: "a", data: DATA }, options).mimeType,
    ],
  };

  for (const [what, [name, act]] of Object.entries(CALLS)) {
    it(`is written as a text: ${what}`, () => {
      expect(act(having(name, 2026), ...start())).toBe("2026");
      check(
        (pdf, page) => act(having(name, 2026), pdf, page),
        `The ${name} has to be a text, and cannot be of the type number`,
        'Kradat uses "2026" instead',
      );
    });

    it(`is left out if it cannot be written: ${what}`, () => {
      const without = act({}, ...start());

      for (const value of [Number.NaN, {}, () => {}]) {
        expect(act(having(name, value), ...start())).toBe(without);
      }

      expect(warnings.every(warning => warning.endsWith("Kradat ignores it"))).toBe(true);
    });
  }

  it("is written as a text: the language and the alternative text of tags", () => {
    const [pdf, page] = start(true);
    const tag = addTag(pdf.tags, { name: "P", ...having("language", 5) });

    drawSvg(
      page,
      { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>', x: 0, y: 0 },
      having("alt", 2026),
    );

    expect(tag.dict.text("Lang")).toBe("5");
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toContain("The alt has to be a text, and cannot be of the type number");
  });

  it("is a text in the files themselves", () => {
    expect(PdfString.ofText(2026 as never).text).toBe("2026");
    expect(PdfString.ofText(undefined as never).text).toBe("");
    expect(warnings).toHaveLength(2);
  });

  // It was not possible to open the document with it, and the error said nothing about it
  it("opens a document, and is in no log", () => {
    const [pdf] = start();

    protectPdf(pdf, { userPassword: "1234" });

    const file = savePdf(pdf);

    expect(loadPdf(file, having("password", 1234)).pages).toHaveLength(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("The password has to be a text");
    expect(warnings[0]).not.toContain("1234");
  });

  // The file was new, but the second error said that there is one with this name already
  it("is no name that is taken", () => {
    const [pdf] = start();

    addAttachment(pdf, { name: 2026 as never, data: DATA });

    expect(getAttachments(pdf).map(({ name }) => name)).toEqual(["2026"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("The name of a file has to be a text");
  });

  it("is named in the error about the options of a field", () => {
    const [pdf, page] = start();

    expect(() => addDropdown(pdf, { ...field, page, options: [2025, 2026] as never })).toThrow(
      "has to be a text, or an object with a value and a label, and cannot be of the type number",
    );
  });
});

// Nobody heard of it until savePdf(), which said only that a file cannot contain NaN
describe("a number that is none", () => {
  const field = { name: "a", ...PLACE };

  for (const [what, name, act] of [
    ...(["fill", "stroke", "label"] as const).map(
      name =>
        [
          `the ${name} of a field`,
          name,
          (options: object, pdf: PdfDocument, page: PdfPage) =>
            addTextField(pdf, { ...field, page }, options),
        ] as const,
    ),
    [
      "the action of a button",
      "action",
      (options: object, pdf: PdfDocument, page: PdfPage) =>
        addButton(pdf, { ...field, page }, options),
    ],
    [
      "the fill of a shape",
      "fill",
      (options: object, _: PdfDocument, page: PdfPage) =>
        addRectangleAnnotation(page, PLACE, options),
    ],
    [
      "the stroke of a line",
      "stroke",
      (options: object, _: PdfDocument, page: PdfPage) =>
        addLineAnnotation(
          page,
          { from: { x: 0, y: 0 }, to: { x: 9, y: 9 } },
          { end: "OpenArrow", ...options },
        ),
    ],
    [
      "the fill of a text box",
      "fill",
      (options: object, _: PdfDocument, page: PdfPage) =>
        addTextBoxAnnotation(page, { text: "a", x: 0, y: 0 }, { width: 50, ...options }),
    ],
    [
      "the color of a bookmark",
      "color",
      (options: object, pdf: PdfDocument) => addBookmark(pdf, "a", options),
    ],
  ] as const) {
    it(`is ignored: ${what}`, () => {
      check(
        (pdf, page) => act(having(name, Number.NaN), pdf, page),
        name === "label"
          ? "The label has to be a text, and cannot be of the type number"
          : `"${name}" cannot be NaN`,
        "Kradat ignores it",
      );
    });
  }

  it("is no width of a line that never ends", () => {
    const wrong = { strokeWidth: Infinity, stroke: "#f00" } as const;
    const told = ["The strokeWidth of a line cannot be Infinity", "Kradat uses 1 instead"] as const;

    check((pdf, page) => addTextField(pdf, { ...field, page }, wrong), ...told);
    check((_, page) => addRectangleAnnotation(page, PLACE, wrong), ...told);
  });

  it("is no place of a field", () => {
    for (const wrong of [Number.NaN, Infinity]) {
      const [pdf, page] = start();

      for (const name of ["x", "y"]) {
        const place = { ...PLACE, [name]: wrong };

        // The error about the size of the text came first, although nobody had given one
        expect(() => addTextField(pdf, { name: "a", page, ...place })).toThrow(
          `A position or a size cannot be ${wrong}`,
        );
        expect(() => addSignatureField(pdf, { name: "a", page }, place)).toThrow(
          `A position or a size cannot be ${wrong}`,
        );
      }

      expect(warnings).toEqual([]);
      expect(pdf.pages[0].dict.has("Annots")).toBe(false);
      savePdf(pdf);
    }
  });

  it("is no font of an SVG file", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><text>a</text></svg>';

    check(
      (_, page) => drawSvg(page, { svg, x: 0, y: 20 }, having("font", 5)),
      "This is not a font. Pass the result of loadFont(), or the name of a standard font",
      "Kradat uses the others",
    );
  });
});
