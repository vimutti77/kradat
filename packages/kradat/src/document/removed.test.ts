/** What is added to things that are not in the document anymore, and changed on them. Nobody heard that it was lost. */

import { makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { addNote } from "../annotations/add-comments";
import { addLink } from "../annotations/add-link";
import { getAnnotations, removeAnnotation } from "../annotations/annotation";
import { updateAnnotation } from "../annotations/update-annotation";
import {
  addButton,
  addCheckbox,
  addDropdown,
  addListBox,
  addRadioGroup,
  addTextField,
} from "../forms/add-field";
import { flattenField, flattenForm } from "../forms/flatten-form";
import { getSignatureField } from "../forms/get-fields";
import { removeField } from "../forms/remove-field";
import { updateField } from "../forms/update-field";
import { drawRectangle } from "../graphics/draw-shapes";
import { drawText } from "../graphics/draw-text";
import { createStamp } from "../graphics/stamp";
import type { PdfError } from "../syntax/errors";
import { PdfDict, PdfName } from "../syntax/values";
import { extractText } from "../text/extract-text";
import {
  addBookmark,
  getBookmarks,
  type PdfBookmark,
  removeBookmark,
  updateBookmark,
} from "./bookmarks";
import { createPdf, type CreatePdfOptions } from "./create";
import type { PdfDocument } from "./document";
import { drawPage } from "./draw-page";
import { flattenPdf } from "./flatten";
import { flattenLayers } from "./flatten-layers";
import { addLayer, updateLayer } from "./layers";
import { loadPdf } from "./load";
import type { PdfPage } from "./page";
import { addPage, removePage } from "./pages";
import { redact } from "./redact";
import { savePdf } from "./save";
import { updatePage } from "./update-page";

const AREA = { x: 10, y: 10, width: 20, height: 10 };
const PAGE_GONE = "The page was removed from the document, so nothing can be added to it";
const TARGET_GONE = "The page of the target was removed from the document";

const { warn } = console;
const { NODE_ENV } = process.env;
let warnings: string[] = [];

beforeEach(() => {
  warnings = [];
  console.warn = (text: string) => warnings.push(text);
});

afterEach(() => {
  console.warn = warn;
  process.env.NODE_ENV = NODE_ENV;
});

/** A document with one page, and one that was removed from it */
function withRemoved(options?: CreatePdfOptions): { pdf: PdfDocument; page: PdfPage } {
  const pdf = createPdf(options);

  addPage(pdf);

  const page = addPage(pdf);

  removePage(pdf, page);

  return { pdf, page };
}

const titlesIn = (bookmarks: readonly PdfBookmark[]): unknown[] =>
  bookmarks.map(({ title, children }) => [title, titlesIn(children)]);

/** An error while somebody develops, and a warning in the console otherwise */
function expectMistake(act: () => void, message: string, outcome: string): void {
  process.env.NODE_ENV = "development";
  expect(act).toThrow(message);
  process.env.NODE_ENV = "production";
  act();
  expect(warnings).toEqual([`kradat: ${message}${outcome}`]);
}

describe("a page that was removed", () => {
  it("gets no comments and links", () => {
    for (const add of [
      (page: PdfPage) => addNote(page, { x: 1, y: 1, contents: "Lost" }),
      (page: PdfPage) => addLink(page, { area: AREA, target: { url: "https://example.com" } }),
    ]) {
      const { page } = withRemoved();

      warnings = [];
      expectMistake(() => add(page), PAGE_GONE, ". Kradat leaves it out");
      expect(getAnnotations(page)).toEqual([]);
    }
  });

  it("is nothing to lead to", () => {
    const { pdf, page } = withRemoved();
    const [other] = pdf.pages;

    expectMistake(
      () => addBookmark(pdf, "Gone", { target: { page } }),
      TARGET_GONE,
      ". Kradat ignores it",
    );
    expect(getBookmarks(pdf).map(({ target }) => target)).toEqual([undefined]);
    expect(() => addLink(other, { area: AREA, target: { page } })).not.toThrow();
    expect(getAnnotations(other).map(({ dict }) => dict.has("Dest"))).toEqual([false]);
  });

  it("can still be drawn on, because drawPage() can draw it on others", () => {
    const heard: PdfError[] = [];
    const { pdf, page } = withRemoved({
      onError: error => {
        throw error;
      },
      onWarning: warning => heard.push(warning),
    });

    drawText(page, { text: "Template", x: 10, y: 10 });
    drawRectangle(page, AREA);
    drawRectangle(page.background, AREA);

    // Once for a page, and not for each drawing
    expect(heard.map(({ message }) => message)).toEqual([
      "The page was removed from the document, so changes to it are only visible where drawPage() draws the page",
    ]);

    drawPage(pdf.pages[0], { page, x: 0, y: 0 });
    expect(extractText(loadPdf(savePdf(pdf)).pages[0]).text).toBe("Template");
  });

  it("can be turned and cut for drawPage() as well", () => {
    for (const change of [
      (page: PdfPage) => updatePage(page, { rotation: 90 }),
      (page: PdfPage) => updatePage(page, { cropBox: AREA }),
    ]) {
      const { pdf, page } = withRemoved();

      warnings = [];
      change(page);
      change(page);
      expect(warnings).toEqual([
        "kradat: The page was removed from the document, so changes to it are only visible where drawPage() draws the page",
      ]);

      change(pdf.pages[0]);
      expect(warnings).toHaveLength(1);
    }
  });

  it("leaves no tags for what is drawn on it", () => {
    const { pdf, page } = withRemoved({ tagged: true, onWarning: () => {} });

    drawText(pdf.pages[0], { text: "Here", x: 10, y: 10 }, { tag: "P" });
    // The tags are brought up to date here. After that, those of a removed page stayed in the file
    savePdf(pdf);
    drawText(page, { text: "Gone", x: 10, y: 10 }, { tag: "H1" });

    expect(textOf(savePdf(pdf, { objectStreams: false })).match(/\/S ?\/(P|H1)\b/g)).toHaveLength(
      1,
    );
  });

  it("is still there if a damaged file has it twice", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          1: "<</Type/Catalog/Pages 2 0 R>>",
          2: "<</Type/Pages/Kids[3 0 R 3 0 R]/Count 2>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>",
        },
      }),
    );
    const [first, second] = pdf.pages;

    removePage(pdf, first);
    // In both ways, it is the same page of the file
    drawText(first, { text: "One", x: 10, y: 10 });
    expect(warnings).toEqual([]);

    removePage(pdf, second);
    drawText(second, { text: "Two", x: 10, y: 30 });
    expect(warnings).toHaveLength(1);
  });
});

describe("a bookmark that was removed", () => {
  it("gets none below it", () => {
    const { pdf } = withRemoved();
    const [part, other] = [addBookmark(pdf, "Part"), addBookmark(pdf, "Other")];
    const chapter = addBookmark(part, "Chapter");

    removeBookmark(pdf, part);
    expectMistake(
      () => addBookmark(part, "Lost"),
      'The bookmark "Part" was removed from the document, so nothing can be added below it',
      ". The new bookmark is not in the document either",
    );
    warnings = [];
    // What was below it is gone, too
    expectMistake(
      () => addBookmark(chapter, "Lost"),
      'The bookmark "Chapter" was removed from the document, so nothing can be added below it',
      ". The new bookmark is not in the document either",
    );

    process.env.NODE_ENV = "development";
    addBookmark(other, "Below");
    expect(titlesIn(getBookmarks(pdf))).toEqual([["Other", [["Below", []]]]]);
  });

  it("is there if somebody moved it in the dictionaries", () => {
    const { pdf } = withRemoved();
    const [part, chapter] = [addBookmark(pdf, "Part"), addBookmark(pdf, "Chapter")];
    const top = pdf.catalog.dict("Outlines")!;
    const [partRef, chapterRef] = [part, chapter].map(({ dict }) => pdf.objects.refOf(dict));

    top.set("Last", partRef);
    part.dict.set("Next", undefined);
    part.dict.set("First", chapterRef);
    part.dict.set("Last", chapterRef);
    chapter.dict.set("Prev", undefined);
    chapter.dict.set("Parent", partRef);

    addBookmark(chapter, "Below");
    expect(titlesIn(getBookmarks(pdf))).toEqual([["Part", [["Chapter", [["Below", []]]]]]]);

    // All of them can be taken away like this, too
    pdf.catalog.set("Outlines", undefined);
    expect(() => addBookmark(chapter, "Lost")).toThrow("was removed from the document");
  });
});

// Most signatures have nothing to see, and are on the first page: nobody knew that they went along
describe("a signature", () => {
  const FIELD = "/Type/Annot/Subtype/Widget/FT/Sig/T(ceo)/Rect[10 10 60 30]/P 3 0 R/AP<</N 5 0 R>>";

  /** What is told if something happens to a document with a signature field */
  function toldBy(act: (pdf: PdfDocument) => void, value = "/V<</Contents<00>>>"): string[] {
    const told: string[] = [];
    const objects = {
      ...ONE_PAGE,
      1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[4 0 R]>>>>",
      3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[4 0 R]>>",
      4: `<<${FIELD}${value}>>`,
      5: streamSource("", "/Subtype/Form/BBox[0 0 50 20]"),
    };

    act(loadPdf(makePdf({ objects }), { onWarning: ({ message }) => told.push(message) }));

    return told;
  }

  const removeOthers = [
    (pdf: PdfDocument) => {
      addPage(pdf);
      removePage(pdf, pdf.pages[0]);
    },
    flattenForm,
    (pdf: PdfDocument) => flattenPdf(pdf),
    (pdf: PdfDocument) => flattenField(pdf, getSignatureField(pdf, "ceo")),
    (pdf: PdfDocument) => redact(pdf.pages[0], { x: 0, y: 60, width: 100, height: 40 }),
  ];

  it("is told if it goes with something else", () => {
    for (const remove of removeOthers) {
      expect(toldBy(remove)).toEqual([
        'The signature in the field "ceo" was removed together with the field',
      ]);
    }
  });

  it("is not told if there is none, or if somebody removes the field itself", () => {
    for (const remove of removeOthers) {
      expect(toldBy(remove, "")).toEqual([]);
    }

    expect(toldBy(pdf => removeField(pdf, getSignatureField(pdf, "ceo")))).toEqual([]);
  });
});

describe("a change to what was removed", () => {
  const PLACE = { x: 10, y: 10, width: 60, height: 20 };
  let told: string[] = [];
  const onError = ({ message }: PdfError) => told.push(message);

  /** Each change is a mistake after something was removed, and none before */
  function expectLost(
    changes: ReadonlyArray<() => void>,
    remove: () => void,
    message: string,
  ): void {
    told = [];
    changes.forEach(change => change());
    remove();
    expect(told).toEqual([]);
    changes.forEach(change => change());
    expect(told).toEqual(changes.map(() => message));
  }

  it("is told for bookmarks", () => {
    const { pdf } = withRemoved({ onError });
    const [page] = pdf.pages;
    const part = addBookmark(pdf, "Part");
    const chapter = addBookmark(part, "Chapter");

    for (const bookmark of [chapter, part]) {
      expectLost(
        [
          () => updateBookmark(bookmark, { title: "New" }),
          () => updateBookmark(bookmark, { bold: true }),
          () => updateBookmark(bookmark, { italic: true }),
          () => updateBookmark(bookmark, { color: "#f00" }),
          () => updateBookmark(bookmark, { open: false }),
          () => updateBookmark(bookmark, { target: { page } }),
        ],
        () => removeBookmark(pdf, bookmark),
        'The bookmark "New" was removed from the document',
      );
    }
  });

  it("is told for links and comments", () => {
    const { pdf } = withRemoved({ onError });
    const [page] = pdf.pages;
    const second = addPage(pdf);
    const target = { url: "https://example.com" };

    for (const from of [page, second]) {
      const link = addLink(from, { area: AREA, target });

      expectLost(
        [
          () => updateAnnotation(link, { target }),
          () => updateAnnotation(link, { contents: "Words" }),
          () => updateAnnotation(link, { author: "Ann" }),
          () => updateAnnotation(link, { visible: true }),
        ],
        // With its page, it is gone as well
        () => (from === page ? removeAnnotation(from, link) : removePage(pdf, from)),
        "The Link is not on a page of the document",
      );
    }
  });

  it("is told for layers", () => {
    const { pdf } = withRemoved();
    const layer = addLayer(pdf, "Prices");

    updateLayer(layer, { name: "Costs" });
    flattenLayers(pdf);
    expectMistake(
      () => updateLayer(layer, { name: "Prices" }),
      "The layer was removed from the document",
      ". Kradat changes nothing",
    );
    expect(layer.name).toBe("Costs");
  });

  it("does not stop an app", () => {
    const { pdf } = withRemoved();
    const field = addTextField(pdf, { name: "field", page: pdf.pages[0], ...PLACE });

    removeField(pdf, field);
    expectMistake(
      () => updateField(field, { value: "New" }),
      'The field "field" was removed from the document',
      ". Nobody will see the change",
    );
  });

  it("is told for fields", () => {
    const removeFirst = (pdf: PdfDocument) => removePage(pdf, pdf.pages[0]);

    for (const remove of [removeField, flattenForm, removeFirst]) {
      const { pdf } = withRemoved({ onError });
      const [page] = pdf.pages;
      const options = ["a", "b"];
      const text = addTextField(pdf, { name: "field", page, ...PLACE });
      const stamp = createStamp(pdf, PLACE);

      expectLost(
        [
          () => updateField(text, { value: "New" }),
          () => updateField(text, { label: "Label" }),
          () => updateField(text, { readOnly: false }),
          () => updateField(text, { required: true }),
          () => updateField(text, { fontSize: 8 }),
        ],
        () => remove(pdf, text),
        'The field "field" was removed from the document',
      );

      if (remove !== removeField) {
        continue;
      }

      const place = { name: "field", page, ...PLACE };
      const button = addButton(pdf, { ...place, name: "button" });

      expectLost(
        [
          () => updateField(button, { text: "New" }),
          () => updateField(button, { stamp }),
          () => updateField(button, { action: null }),
        ],
        () => remove(pdf, button),
        'The field "button" was removed from the document',
      );

      for (const [field, value] of [
        [addCheckbox(pdf, place), true],
        [addDropdown(pdf, { ...place, name: "dropdown", options }), "a"],
        [addListBox(pdf, { ...place, name: "list", options }), ["a"]],
        [
          addRadioGroup(pdf, {
            name: "radio",
            options: options.map(option => ({ value: option, page, ...PLACE })),
          }),
          "a",
        ],
      ] as const) {
        expectLost(
          [() => updateField(field, { value: value as never })],
          () => remove(pdf, field),
          `The field "${field.name}" was removed from the document`,
        );
      }
    }
  });
});

// Viewers do nothing with a click on them, and nobody heard that. `extractPages()` always told it for links
describe("what leads to a page that was removed", () => {
  it("is told when the document is saved, because it can still change until then", () => {
    const pdf = createPdf();
    const [first, second, third] = [1, 2, 3].map(() => addPage(pdf));

    addLink(first, { area: AREA, target: { page: second } });
    addLink(first, { area: AREA, target: { page: third } });
    addLink(first, { area: AREA, target: { url: "https://example.com" } });
    addLink(second, { area: AREA, target: { page: second } });
    addButton(
      pdf,
      { name: "button", page: first, ...AREA },
      { text: "Go", action: { page: second } },
    );
    addBookmark(addBookmark(pdf, "One", { target: { page: first } }), "Two", {
      target: { page: second },
    });

    const file = savePdf(pdf);

    expect(warnings).toEqual([]);
    removePage(pdf, second);
    expect(warnings).toEqual([]);

    for (const incremental of [false, true]) {
      // By its name, as many programs write it
      const again = loadPdf(file);
      const [link] = getAnnotations(again.pages[0]);

      again.catalog.set("Dests", new PdfDict({ two: link.dict.raw("Dest") }));
      link.dict.set("Dest", PdfName.of("two"));
      removePage(again, again.pages[1]);
      savePdf(again, { incremental });
    }

    savePdf(pdf);
    expect(warnings).toEqual(
      Array(3).fill(
        "kradat: 1 link, 1 button and 1 bookmark lead to pages that were removed, so nothing happens when somebody clicks on them",
      ),
    );
  });

  it("is not told if it leads to somewhere else by then, or led to nowhere before", () => {
    const pdf = createPdf();
    const [first, second] = [addPage(pdf), addPage(pdf)];
    const link = addLink(first, { area: AREA, target: { page: second } });
    const bookmark = addBookmark(pdf, "Two", { target: { page: second } });

    addLink(first, { area: AREA, target: { page: second } }).dict.set(
      "Dest",
      PdfName.of("nowhere"),
    );
    removePage(pdf, second);
    updateAnnotation(link, { target: { page: first } });
    updateBookmark(bookmark, { target: null });
    savePdf(pdf);
    expect(warnings).toEqual([]);
  });
});
