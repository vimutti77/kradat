/**
 * What all functions with `update` have in common, see "Changing something" in API-DESIGN.md: what is not given stays,
 * what is given is replaced as a whole, and `null` takes it away. Properties are only for reading.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  addBookmark,
  addButton,
  addCheckbox,
  addDropdown,
  addLayer,
  addLink,
  addListBox,
  addNote,
  addPage,
  addRadioGroup,
  addTextField,
  createPdf,
  getAnnotations,
  getBookmarks,
  getField,
  getLayers,
  loadPdf,
  type PdfDocument,
  PdfError,
  type PdfPage,
  savePdf,
  updateAnnotation,
  updateBookmark,
  updateField,
  updateInfo,
  updateLayer,
  updatePage,
  updatePdf,
} from "kradat";

import { readTypes } from "./public-types";

const BOX = { x: 10, y: 20, width: 30, height: 40 };
const OTHER_BOX = { x: 11, y: 21, width: 31, height: 41 };
const MEDIA_BOX = { x: 0, y: 0, width: 200, height: 300 };

type Values = Record<string, unknown>;

interface Kind {
  /** The interface with what can be changed */
  type: string;
  /** Add one to a document, with a value for all that can be read */
  make: (page: PdfPage, pdf: PdfDocument) => object;
  /** Look for the same one in a file */
  find: (pdf: PdfDocument) => object;
  update: (target: never, changes: never) => void;
  /** Other values for all of it */
  changes: (page: PdfPage) => Values;
  /** What there is without them, if `null` can take them away */
  without: Values;
  /** One that cannot be, whose value is read by the same name */
  wrong: Values;
  /** What can only be changed, because files have it in too many ways */
  unread?: string[];
}

const field = (page: PdfPage) => ({ name: "a", page, ...BOX });
const find = (pdf: PdfDocument): object => getField(pdf, "a")!;
const FLAGS = { label: "New", readOnly: true, required: true };
const STYLE = { fontSize: 9, color: "#f00" };

const KINDS: Record<string, Kind> = {
  "a document": {
    type: "PdfChanges",
    make: (_, pdf) => {
      updatePdf(pdf, { language: "en", direction: "ltr", pageLabels: [{ from: 0, prefix: "A" }] });

      return pdf;
    },
    find: pdf => pdf,
    update: updatePdf,
    changes: () => ({
      ...{ language: "th", direction: "rtl" },
      pageLabels: [{ from: 0, style: "Decimal", prefix: "B", start: 3 }],
    }),
    without: { language: undefined, direction: undefined, pageLabels: [] },
    wrong: { direction: "up" },
  },
  "what a document says about itself": {
    type: "InfoChanges",
    make: (_, pdf) => {
      updateInfo(pdf, {
        ...{ title: "a", author: "b", subject: "c", keywords: ["d", "e"] },
        ...{ creator: "f", producer: "g", created: new Date(0), modified: new Date(0) },
      });

      return pdf.info;
    },
    find: pdf => pdf.info,
    // The information is a part of the document, which is what it belongs to
    update: (info: object, changes: object) => updateInfo(ownerOf(info), changes),
    changes: () => ({
      ...{ title: "A", author: "B", subject: "C", keywords: ["D"], creator: "F", producer: "G" },
      ...{ created: new Date(1000), modified: new Date(2000) },
    }),
    without: {
      ...{ title: undefined, author: undefined, subject: undefined, keywords: [] },
      ...{ creator: undefined, producer: undefined, created: undefined, modified: undefined },
    },
    wrong: { created: new Date(Number.NaN) },
  },
  "a page": {
    type: "PageChanges",
    make: page => {
      const boxes = { cropBox: BOX, bleedBox: BOX, trimBox: BOX, artBox: BOX };

      updatePage(page, { rotation: 90, mediaBox: MEDIA_BOX, ...boxes });

      return page;
    },
    find: pdf => pdf.pages[0],
    update: updatePage,
    changes: () => ({
      ...{ rotation: 180, mediaBox: { ...MEDIA_BOX, height: 299 }, cropBox: OTHER_BOX },
      ...{ bleedBox: OTHER_BOX, trimBox: OTHER_BOX, artBox: OTHER_BOX },
    }),
    // What is inside goes back to the crop box, which is all of the page then
    without: { cropBox: MEDIA_BOX, bleedBox: MEDIA_BOX, trimBox: MEDIA_BOX, artBox: MEDIA_BOX },
    wrong: { rotation: 45 },
  },
  "a bookmark": {
    type: "BookmarkChanges",
    make: (page, pdf) => {
      const options = { target: { page }, bold: false, color: "#00f", open: true } as const;
      const bookmark = addBookmark(pdf, "a", options);

      // Without one, there is nothing to open
      addBookmark(bookmark, "b");

      return bookmark;
    },
    find: pdf => getBookmarks(pdf)[0],
    update: updateBookmark,
    changes: page => ({
      ...{ title: "b", target: { page, y: 5 }, bold: true, italic: true, open: false },
      color: { rgb: [1, 0, 0] },
    }),
    without: { target: undefined, color: undefined },
    wrong: { target: {} },
  },
  "a layer": {
    type: "LayerChanges",
    make: (_, pdf) => addLayer(pdf, "a", { visible: true, print: true, locked: false }),
    find: pdf => getLayers(pdf)[0],
    update: updateLayer,
    changes: () => ({ name: "b", visible: false, print: false, locked: true }),
    without: { print: undefined },
    wrong: { visible: "false" },
  },
  "a link": {
    type: "AnnotationChanges",
    make: page => {
      const link = addLink(page, { area: BOX, target: { url: "https://example.com" } });

      updateAnnotation(link, { contents: "a", author: "b" });

      return link;
    },
    find: ({ pages: [page] }) => getAnnotations(page)[0],
    update: updateAnnotation,
    changes: page => ({
      ...{ contents: "A", author: "B", visible: false, target: { page, y: 5 } },
    }),
    without: { contents: undefined, author: undefined },
    wrong: { target: {} },
  },
  "a comment": {
    type: "AnnotationChanges",
    make: page => addNote(page, { contents: "a", x: 1, y: 2 }, { author: "b" }),
    find: ({ pages: [page] }) => getAnnotations(page)[0],
    update: updateAnnotation,
    changes: () => ({ contents: "A", author: "B", visible: false }),
    without: { contents: undefined, author: undefined },
    wrong: { visible: "false" },
  },
  "a text field": {
    type: "FieldChanges",
    make: (page, pdf) => addTextField(pdf, field(page), { value: "a", label: "b" }),
    find,
    update: updateField,
    changes: () => ({ value: "New", ...FLAGS, ...STYLE, align: "right" }),
    without: { value: "", label: undefined },
    wrong: { readOnly: "false" },
    unread: ["fontSize", "color", "align"],
  },
  "a check box": {
    type: "FieldChanges",
    make: (page, pdf) => addCheckbox(pdf, field(page), { value: false, label: "b" }),
    find,
    update: updateField,
    changes: () => ({ value: true, ...FLAGS, ...STYLE }),
    without: { value: false, label: undefined },
    wrong: { required: "false" },
    unread: ["fontSize", "color"],
  },
  "a radio group": {
    type: "FieldChanges",
    make: (page, pdf) => {
      const options = ["a", "b"].map(value => ({ page, ...BOX, value }));

      return addRadioGroup(pdf, { name: "a", options }, { value: "a", label: "b" });
    },
    find,
    update: updateField,
    changes: () => ({ value: "b", ...FLAGS, ...STYLE }),
    without: { value: undefined, label: undefined },
    wrong: { required: "false" },
    unread: ["fontSize", "color"],
  },
  "a dropdown": {
    type: "FieldChanges",
    make: (page, pdf) =>
      addDropdown(pdf, { ...field(page), options: ["a", "b"] }, { value: "a", label: "b" }),
    find,
    update: updateField,
    changes: () => ({ value: "b", ...FLAGS, ...STYLE, align: "center" }),
    without: { value: undefined, label: undefined },
    wrong: { required: "false" },
    unread: ["fontSize", "color", "align"],
  },
  "a list box": {
    type: "FieldChanges",
    make: (page, pdf) =>
      addListBox(
        pdf,
        { ...field(page), options: ["a", "b", "c"] },
        { value: ["a"], label: "b", multiple: true },
      ),
    find,
    update: updateField,
    changes: () => ({ value: ["b", "c"], ...FLAGS, ...STYLE, align: "center" }),
    without: { value: [], label: undefined },
    wrong: { required: "false" },
    unread: ["fontSize", "color", "align"],
  },
  "a button": {
    type: "FieldChanges",
    make: (page, pdf) => addButton(pdf, field(page), { text: "a", label: "b" }),
    find,
    update: updateField,
    changes: () => ({ text: "New", ...FLAGS, ...STYLE, action: { type: "Print" } }),
    // Then a click does nothing
    without: { label: undefined, action: undefined },
    wrong: { required: "false" },
    unread: ["fontSize", "color", "action"],
  },
};

const owners = new WeakMap<object, PdfDocument>();
const ownerOf = (info: object): PdfDocument => owners.get(info)!;

/** What can be read, without what differs between two files that are the same */
const read = (target: object, names: readonly string[]): string =>
  JSON.stringify(
    names.map(name => [name, (target as Values)[name]]),
    (key, value: unknown) => (key === "page" ? "a page" : value),
  );

function start({ make, update }: Kind, options?: Parameters<typeof createPdf>[0]) {
  const pdf = createPdf(options);
  const page = addPage(pdf);

  owners.set(pdf.info, pdf);

  const target = make(page, pdf);
  const change = (changes: Values): void => update(target as never, changes as never);
  const fileOf = (): string =>
    Buffer.from(savePdf(pdf))
      .toString("latin1")
      .replace(/\/ID ?\[.*?\]/s, "");

  return { pdf, page, target, change, fileOf };
}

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

describe("functions with update", () => {
  const { functions, setters, types } = readTypes();

  it("are the only way to change something", () => {
    const changes = functions
      .filter(({ name }) => name.startsWith("update") && name !== "updateXmpProperties")
      .map(({ signature }) => signature!.parameters[1].type);

    expect(setters).toEqual([]);
    expect([...new Set(Object.values(KINDS).map(({ type }) => type))].toSorted()).toEqual(
      changes.toSorted(),
    );
  });

  it("are all tried here, with everything that they can change", () => {
    const tried = new Map<string, Set<string>>();

    for (const { type, make, changes } of Object.values(KINDS)) {
      const pdf = createPdf();
      const page = addPage(pdf);
      const names = tried.get(type) ?? new Set();

      make(page, pdf);
      Object.keys(changes(page)).forEach(name => names.add(name));
      tried.set(type, names);
    }

    for (const [type, names] of tried) {
      const members = types.membersOf(type)!.map(({ name }) => name);

      // These have tests of their own, because they need a font file and a drawing
      expect([type, members.filter(name => !names.has(name))]).toEqual([
        type,
        type === "FieldChanges" ? ["font", "stamp"] : [],
      ]);
    }
  });

  for (const [name, kind] of Object.entries(KINDS)) {
    const { changes, find, without, wrong, unread = [] } = kind;
    const readable = (all: Values): string[] =>
      Object.keys(all).filter(name => !unread.includes(name));

    describe(`for ${name}`, () => {
      it("leave what is not given as it is", () => {
        const { change, fileOf, page } = start(kind);
        const before = fileOf();

        change({});
        change(Object.fromEntries(Object.keys(changes(page)).map(name => [name, undefined])));
        expect(fileOf()).toBe(before);
      });

      it("change each value alone, which can be read by the same name", () => {
        const all = readable(changes(start(kind).page));

        expect(all.length).toBeGreaterThan(0);

        for (const name of all) {
          const { change, page, pdf, target } = start(kind);
          const wanted = changes(page);
          const others = all.filter(other => other !== name);
          const before = read(target, others);

          expect(read(target, [name])).not.toBe(read(wanted, [name]));
          change({ [name]: wanted[name] });
          expect(read(target, [name])).toBe(read(wanted, [name]));
          expect(read(target, others)).toBe(before);

          const saved = find(loadPdf(savePdf(pdf)));

          expect(read(saved, [name])).toBe(read(wanted, [name]));
          expect(read(saved, others)).toBe(before);
        }
      });

      // Several authors became one, a hidden comment was hidden in another way, and buttons lost their drawing
      it("change nothing with what was read", () => {
        const { change, fileOf, target } = start(kind);
        const before = fileOf();
        // The value of a field is drawn anew, because not all files show the one that they have
        const names = readable({ ...without, ...changes(start(kind).page) }).filter(
          name => name !== "value",
        );
        const all = Object.fromEntries(names.map(name => [name, (target as Values)[name]]));

        change(all);
        expect(fileOf()).toBe(before);
      });

      it("change several values at once, as one after the other", () => {
        const once = start(kind);
        const each = start(kind);

        once.change(changes(once.page));

        for (const [name, value] of Object.entries(changes(each.page))) {
          each.change({ [name]: value });
        }

        const names = readable(changes(once.page));

        expect(read(once.target, names)).toBe(read(changes(once.page), names));
        expect(read(each.target, names)).toBe(read(changes(once.page), names));
      });

      it("take away what is null", () => {
        const { change, pdf, target } = start(kind);
        const names = Object.keys(without);

        change(Object.fromEntries(names.map(name => [name, null])));
        expect(read(target, names)).toBe(read(without, names));
        expect(read(find(loadPdf(savePdf(pdf))), names)).toBe(read(without, names));

        // Nothing else can be
        const { page, change: other } = start(kind);

        for (const name of Object.keys(changes(page)).filter(name => !names.includes(name))) {
          expect(() => other({ [name]: null })).toThrow(PdfError);
        }
      });

      // The first values were changed already when a later one was wrong
      it("change nothing during development if a value is wrong", () => {
        for (const isFirst of [true, false]) {
          const { change, fileOf, page } = start(kind);
          const before = fileOf();
          const right = Object.entries(changes(page)).filter(([name]) => !(name in wrong));
          const all = isFirst
            ? [...Object.entries(wrong), ...right]
            : [...right, ...Object.entries(wrong)];

          expect(() => change(Object.fromEntries(all))).toThrow(PdfError);
          expect(fileOf()).toBe(before);
        }
      });

      // They did nothing without a word, as if they were not there
      it("say that nothing can be `false` or an empty text instead of its value", () => {
        const { change, fileOf, page } = start(kind);
        const before = fileOf();

        for (const [name, value] of Object.entries(changes(page))) {
          // The values of fields have rules of their own
          if (name !== "value") {
            expect(() => change({ [name]: typeof value === "boolean" ? "" : false })).toThrow(
              PdfError,
            );
          }
        }

        expect(fileOf()).toBe(before);
      });

      it("say in production what is wrong, and change the rest", () => {
        process.env.NODE_ENV = "production";

        const { change, page, target } = start(kind);
        const [name] = Object.keys(wrong);
        const before = read(target, [name]);
        const right = Object.fromEntries(
          Object.entries(changes(page)).filter(([other]) => other !== name),
        );

        change({ ...right, ...wrong });
        expect(warnings).toHaveLength(1);
        expect(read(target, [name])).toBe(before);
        expect(read(target, readable(right))).toBe(read(right, readable(right)));
      });

      it("are needed, because properties cannot be set", () => {
        const { page, target } = start(kind);

        for (const name of readable(changes(page))) {
          expect(() => {
            (target as Values)[name] = "a";
          }).toThrow(TypeError);
        }
      });

      it("need an object with the changes", () => {
        process.env.NODE_ENV = "production";

        const { changes: make } = kind;
        const map = new Map(Object.entries(make(start(kind).page)));

        // A map looks like one, but nothing would happen
        for (const none of [null, undefined, "a", 5, map, [...map]]) {
          expect(() => start(kind).change(none as never)).toThrow("changes of");
        }
      });
    });
  }
});
