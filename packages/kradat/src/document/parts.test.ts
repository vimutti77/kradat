/** Attachments, bookmarks and layers, and how they get from one document to another. */

import { bytesOf, countCalls, makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addFileAnnotation } from "../annotations/add-comments";
import { addLink } from "../annotations/add-link";
import { getAnnotations, type PdfLink } from "../annotations/annotation";
import type { LinkTarget } from "../annotations/target";
import { addButton, addSignatureField, addTextField } from "../forms/add-field";
import { getFields } from "../forms/get-fields";
import { drawGroup } from "../graphics/draw-group";
import { drawText } from "../graphics/draw-text";
import { createStamp } from "../graphics/stamp";
import type { PdfError } from "../syntax/errors";
import {
  deref,
  PdfDict,
  PdfName,
  type PdfRef,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import { addPagesFrom } from "./add-pages-from";
import { addAttachment, getAttachment, getAttachments, removeAttachment } from "./attachments";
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
import { addLayer, getLayer, getLayers, type PdfLayer, updateLayer } from "./layers";
import { loadPdf } from "./load";
import { extractPages, mergePdfs } from "./merge";
import { pageContent } from "./page-content";
import { addPage, movePage } from "./pages";
import { savePdf } from "./save";
import { updatePage } from "./update-page";

const reload = (pdf: PdfDocument): PdfDocument => loadPdf(savePdf(pdf));

const pageSize = { width: 200, height: 100 };

function withPages(count: number, options?: CreatePdfOptions): PdfDocument {
  const pdf = createPdf(options);

  for (let i = 0; i < count; i++) {
    addPage(pdf, { size: pageSize });
  }

  return pdf;
}

describe("attachments", () => {
  // A copy of the object lost its data, which it only has when somebody asks for it
  it("can be given to another document as they are", () => {
    const [pdf, other] = [withPages(1), withPages(1)];
    const file = addAttachment(pdf, { name: "a.txt", data: bytesOf("Hello") });
    const comment = addFileAnnotation(other.pages[0], Object.assign(file, { x: 1, y: 1 }));

    expect(textOf(addAttachment(other, file).data)).toBe("Hello");
    expect(textOf(comment.file!.data)).toBe("Hello");
  });

  // The warning about them said to add the file alone, and then its description and relationship were gone
  it("are copied with all details as the warning about them says", () => {
    const told: string[] = [];
    const pdf = withPages(1);
    const details = {
      description: "The bill",
      mimeType: "text/xml",
      relationship: "Alternative",
    } as const;

    addPage(pdf, { size: pageSize });
    addAttachment(pdf, { name: "a.xml", data: bytesOf("<a/>") }, details);

    const part = extractPages(pdf, [0], { onWarning: ({ message }) => told.push(message) });

    expect(told.join()).toContain(
      "use addAttachment(pdf, file, file) for each file from getAttachments()",
    );
    getAttachments(pdf).forEach(file => addAttachment(part, file, file));

    const [{ name, description, mimeType, relationship }] = getAttachments(reload(part));

    expect({ name, description, mimeType, relationship }).toEqual({ name: "a.xml", ...details });
  });

  it("come back as they were", () => {
    const pdf = withPages(1);
    const date = new Date("2026-01-02T03:04:05Z");

    addAttachment(
      pdf,
      { name: "ข้อมูล.xml", data: bytesOf("<xml/>") },
      {
        description: "Data",
        mimeType: "text/xml",
        created: date,
        modified: date,
        relationship: "Data",
      },
    );
    addAttachment(pdf, { name: "empty", data: new Uint8Array(0) });

    const again = reload(pdf);
    const { catalog } = again;
    const file = getAttachment(again, "ข้อมูล.xml");

    expect(getAttachments(again).length).toBe(2);
    expect(getAttachments(again).map(({ name }) => name)).toEqual(["empty", "ข้อมูล.xml"]);
    expect(file && textOf(file.data)).toBe("<xml/>");
    expect(file?.description).toBe("Data");
    expect(file?.mimeType).toBe("text/xml");
    expect(file?.created).toEqual(date);
    expect(file?.modified).toEqual(date);
    expect(file?.relationship).toBe("Data");
    expect(catalog.array("AF")).toHaveLength(1);
    expect(getAttachment(again, "other")).toBeUndefined();
  });

  // It replaced the first one, and nobody heard of it
  it("get a new name if another file has theirs", () => {
    const errors: string[] = [];
    const pdf = createPdf({ onError: ({ message }) => errors.push(message) });

    addPage(pdf);

    const [first, second, third] = ["1", "2", "3"].map(text =>
      addAttachment(pdf, { name: "a.txt", data: bytesOf(text) }, { relationship: "Data" }),
    );

    expect([first.name, second.name, third.name]).toEqual(["a.txt", "a (2).txt", "a (3).txt"]);
    expect(errors).toEqual(Array(2).fill('The document already has a file "a.txt"'));

    const again = reload(pdf);

    expect(getAttachments(again).map(({ data }) => textOf(data))).toEqual(["2", "3", "1"]);
    expect(again.catalog.array("AF")).toHaveLength(3);
    expect(() => addAttachment(again, { name: "a.txt", data: bytesOf("4") })).toThrow("already");
    expect(getAttachments(again)).toHaveLength(3);
  });

  // The first one was the only one, and the others were gone after a change
  it("can have the same key in a damaged file, or a key that is no text", () => {
    const spec = (name: string) => `<</UF(${name}.txt)/EF<</F 4 0 R>>>>`;
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: `<</Pages 2 0 R/Names<</EmbeddedFiles<</Names[(a)${spec("one")}(a)${spec("two")}/b ${spec("three")}]>>>>>>`,
          4: streamSource("1"),
        },
      }),
    );
    const names = (from: PdfDocument) => getAttachments(from).map(({ name }) => name);

    expect(names(pdf)).toEqual(["one.txt", "two.txt", "three.txt"]);
    removeAttachment(pdf, "one.txt");
    expect(names(loadPdf(savePdf(pdf)))).toEqual(["two.txt", "three.txt"]);
  });

  // Table 44 has names for each system, which old programs wrote. The file was empty
  it("are read from the entries of old programs", () => {
    for (const key of ["Unix", "Mac", "DOS"]) {
      const pdf = loadPdf(
        makePdf({
          objects: {
            ...ONE_PAGE,
            1: `<</Pages 2 0 R/Names<</EmbeddedFiles<</Names[(key)<</${key}(old.txt)/EF<</${key} 4 0 R>>>>]>>>>>>`,
            4: streamSource("old"),
          },
        }),
      );
      const [{ name, data }] = getAttachments(pdf);

      expect([name, textOf(data)]).toEqual(["old.txt", "old"]);
    }
  });

  it("can be removed by what the list of them has, also if several have one name", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: `<</Pages 2 0 R/Names<</EmbeddedFiles<</Names[(1)<</UF(a)/EF<</F 5 0 R>>>>(2)<</UF(a)/EF<</F 6 0 R>>>>]>>>>>>`,
          5: streamSource("first"),
          6: streamSource("second"),
        },
      }),
    );
    const [first, second] = getAttachments(pdf);

    removeAttachment(pdf, second);
    removeAttachment(pdf, second);
    expect(getAttachments(reload(pdf)).map(({ data }) => textOf(data))).toEqual(["first"]);
    // The caller would believe that the file is gone
    expect(() => removeAttachment(withPages(1), first)).toThrow("belongs to another document");
    expect(getAttachments(pdf)).toHaveLength(1);
  });

  // Each call made new ones, although fields and comments were always the same
  it("are the same objects each time", () => {
    const pdf = withPages(1);
    const file = addAttachment(pdf, { name: "a.txt", data: bytesOf("1") });
    const comment = addFileAnnotation(pdf.pages[0], {
      name: "b.txt",
      data: bytesOf("2"),
      x: 0,
      y: 0,
    });

    expect(getAttachments(pdf).includes(file)).toBe(true);
    expect(getAttachment(pdf, "a.txt")).toBe(file);
    expect(comment.file).toBe(comment.file);

    // The name is that of the file, also if somebody changes it by hand
    file.dict.set("UF", PdfString.ofText("c.txt"));
    expect(getAttachment(pdf, "c.txt")).toBe(file);
    expect(file.name).toBe("c.txt");

    const nameless = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Pages 2 0 R/Names<</EmbeddedFiles<</Names[(1)5 0 R]>>>>>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[<</Subtype/FileAttachment/Rect[0 0 9 9]/FS 5 0 R>>]>>",
          5: "<</EF<</F 6 0 R>>>>",
          6: streamSource("x"),
        },
      }),
    );
    const [annotation] = getAnnotations(nameless.pages[0]);

    // Only the list of files knows what it is called
    expect(annotation.file?.name).toBe("");
    expect(getAttachments(nameless)).toEqual([annotation.file!]);
    expect(annotation.file?.name).toBe("1");
  });

  it("can be the content of an `ArrayBuffer`", () => {
    const pdf = withPages(1);
    const data = Uint8Array.of(1, 2, 3).buffer;

    addAttachment(pdf, { name: "a", data });
    new Uint8Array(data).fill(0);
    expect([...getAttachment(reload(pdf), "a")!.data]).toEqual([1, 2, 3]);
  });

  it("can be removed", () => {
    const pdf = withPages(1);

    addAttachment(pdf, { name: "a", data: bytesOf("1") }, { relationship: "Data" });
    expect(pdf.catalog.array("AF")).toHaveLength(1);

    expect(getAttachment(pdf, "a")).toBeDefined();
    expect(getAttachments(pdf).length).toBe(1);
    // This brings the objects up to date
    expect(pdf.objects).toBeDefined();
    expect(pdf.catalog.dict("Names")?.has("EmbeddedFiles")).toBe(true);
    removeAttachment(pdf, "a");
    removeAttachment(pdf, "a");
    expect(getAttachment(pdf, "a")).toBeUndefined();
    expect(pdf.objects).toBeDefined();
    expect(pdf.catalog.has("Names")).toBe(false);
    expect(pdf.catalog.has("AF")).toBe(false);
  });

  it("do not change when the caller uses the array again", () => {
    const pdf = withPages(1);
    const data = bytesOf("before");

    addAttachment(pdf, { name: "a", data });
    data.fill(0);

    expect(textOf(getAttachment(reload(pdf), "a")?.data ?? data)).toBe("before");
  });

  it("can be many", () => {
    const pdf = withPages(1);
    const names = Array.from({ length: 200 }, (_, i) => `file ${i}`);

    for (const name of names) {
      addAttachment(pdf, { name, data: bytesOf(name) });
    }

    const saved = reload(pdf);
    const tree = saved.catalog.dict("Names")?.dict("EmbeddedFiles");

    expect(tree?.array("Kids")).toHaveLength(4);
    expect(getAttachments(saved).length).toBe(200);
    expect(textOf(getAttachment(saved, "file 77")?.data ?? new Uint8Array(0))).toBe("file 77");
    expect(getAttachments(saved).map(({ name }) => name)).toEqual(names.toSorted());
  });

  it("have the name that the file says, not that of the tree", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Pages 2 0 R/Names<</EmbeddedFiles<</Names[(1)4 0 R(2)null]>>>>>>",
          4: "<</F(old.txt)/UF(new.txt)/EF<</F 5 0 R>>>>",
          5: streamSource("data"),
        },
      }),
    );

    expect(getAttachments(pdf).map(({ name, data }) => [name, textOf(data)])).toEqual([
      ["new.txt", "data"],
    ]);
    // Nobody found it by the name that it has
    expect(textOf(getAttachment(pdf, "new.txt")!.data)).toBe("data");
    expect(getAttachment(pdf, "old.txt")).toBeUndefined();
    // By the key as well, if no file is called that
    expect(getAttachment(pdf, "1")?.name).toBe("new.txt");
    removeAttachment(pdf, "new.txt");
    removeAttachment(pdf, "new.txt");
    expect(getAttachments(pdf)).toEqual([]);
  });
});

/** Titles with those below them, closed ones in brackets */
const titles = (list: readonly PdfBookmark[]): string =>
  [...list]
    .map(item => {
      const below = titles(item.children);

      return item.title + (below === "" ? "" : item.open ? `(${below})` : `[${below}]`);
    })
    .join(" ");

describe("bookmarks", () => {
  // It led to the page, or to the web address after a change. Without its page, a place was nothing at all
  it("lead to one thing, and say what is none", () => {
    const told: string[] = [];
    const pdf = withPages(2, { onError: ({ message }) => told.push(message) });
    const [page] = pdf.pages;
    const url = "https://example.com";
    const BOTH = "A target cannot have both a url and a page";
    const NONE = "This is not a target. Use";
    const wrong: Array<[target: object, message: string]> = [
      [{ url, page }, BOTH],
      [{ y: 20, zoom: 2 }, NONE],
      [page, NONE],
    ];

    for (const [target, message] of wrong) {
      told.length = 0;

      const bookmark = addBookmark(pdf, "One", { target: target as LinkTarget });

      expect(told).toHaveLength(1);
      expect(told[0]).toContain(message);
      expect(bookmark.target).toBeUndefined();
    }

    told.length = 0;

    const both = { url, page } as unknown as LinkTarget;

    updateBookmark(addBookmark(pdf, "Two"), { target: both });
    expect(told).toEqual([BOTH]);

    // Only undefined says that something is not given
    told.length = 0;
    expect(addBookmark(pdf, "Three", { target: { page, url: undefined } }).target?.page).toBe(page);
    expect(addBookmark(pdf, "Four", { target: { page: undefined, url } }).target?.url).toBe(url);
    expect(addBookmark(pdf, "Five", { bold: true }).target).toBeUndefined();
    expect(told).toEqual([]);
  });

  // TypeScript does not look at options that come in a variable, and the bookmark would lead to nowhere
  it("say where their page belongs, if it is where version 0.4 had it", () => {
    const told: string[] = [];
    const pdf = withPages(1, { onError: ({ message }) => told.push(message) });
    const [page] = pdf.pages;

    addBookmark(pdf, "One", { page, y: 5 } as object);
    addBookmark(pdf, "Two", { url: "https://example.com" } as object);
    addBookmark(pdf, "Three", { page: undefined } as object);
    expect(told).toEqual([
      'The "page" of a bookmark belongs in its "target", such as { target: { page } }',
      'The "url" of a bookmark belongs in its "target", such as { target: { url } }',
    ]);
  });

  it("cannot lead to pages of other documents", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const foreign = addPage(createPdf());

    // It was an error only when the document was saved, without a word about where it comes from
    expect(() => addBookmark(pdf, "Page", { target: { page: foreign } })).toThrow(
      "The page of the target",
    );
    expect(() =>
      addLink(page, { area: { x: 0, y: 0, width: 9, height: 9 }, target: { page: foreign } }),
    ).toThrow("The page of the target");
    expect([getBookmarks(pdf).length, getAnnotations(page).length]).toEqual([0, 0]);
    savePdf(pdf);
  });

  // It came into the list of the other document, without a word
  it("cannot be in front of those of other documents", () => {
    const [pdf, other] = [createPdf(), createPdf()];
    const before = addBookmark(other, "Other");

    expect(() => addBookmark(pdf, "Mine", { before })).toThrow("belongs to another document");
    expect([titles(getBookmarks(pdf)), titles(getBookmarks(other))]).toEqual(["", "Other"]);
  });

  it("lead to places and web addresses", () => {
    const pdf = withPages(2);
    const [, second] = pdf.pages;

    updatePage(second, { rotation: 90 });
    addBookmark(pdf, "Page", { target: { page: second } });
    addBookmark(pdf, "Place", { target: { page: second, x: 10, y: 20, zoom: 2 } });
    addBookmark(pdf, "Width", { target: { page: pdf.pages[0], y: 30, fit: "FitH" } });
    addBookmark(pdf, "Whole", { target: { page: pdf.pages[0], fit: "Fit" } });
    addBookmark(pdf, "Web", { target: { url: "https://example.com/" } });
    addBookmark(pdf, "Nothing");

    const saved = reload(pdf);
    const [first, last] = saved.pages;
    const [page, place, width, whole, web, nothing] = getBookmarks(saved);

    expect(page.target).toEqual({ page: last, y: 0 });
    expect(place.target).toEqual({ page: last, x: 10, y: 20, zoom: 2 });
    expect(width.target).toEqual({ page: first, y: 30, fit: "FitH" });
    expect(whole.target).toEqual({ page: first, fit: "Fit" });
    expect(web.target).toEqual({ url: "https://example.com/" });
    expect(nothing.target).toBeUndefined();
  });

  it("can fit all kinds of parts into the window", () => {
    const pdf = withPages(2);
    const [straight, turned] = pdf.pages;
    const area = { x: 10, y: 20, width: 30, height: 40 };

    updatePage(turned, { rotation: 90 });

    const places: LinkTarget[] = [straight, turned].flatMap(page => [
      { page, fit: "FitB" as const },
      { page, y: 30, x: page === turned ? 5 : undefined, fit: "FitBH" as const },
      { page, x: 10, y: page === turned ? 5 : undefined, fit: "FitV" as const },
      { page, x: 10, y: page === turned ? 5 : undefined, fit: "FitBV" as const },
      { page, ...area, fit: "FitR" as const },
      { page, x: 10, y: 20, fit: "FitR" as const },
    ]);

    for (const place of places) {
      addBookmark(pdf, "x", { target: place });
    }

    const written = getBookmarks(pdf).map(({ dict }) =>
      (dict.array("Dest") ?? [])
        .slice(1)
        .map(value => (value instanceof PdfName ? value.text : value)),
    );
    const read = getBookmarks(reload(pdf)).map(({ target }) => {
      const { page, ...place } = target!;

      return place;
    });

    // The file counts from the bottom left corner of the page
    expect(written.slice(0, 6)).toEqual([
      ["FitB"],
      ["FitBH", 70],
      ["FitV", 10],
      ["FitBV", 10],
      ["FitR", 10, 40, 40, 80],
      ["FitR", 10, 0, 200, 80],
    ]);
    expect(read.slice(0, 6)).toEqual([
      { fit: "FitB" },
      { y: 30, fit: "FitBH" },
      { x: 10, fit: "FitV" },
      { x: 10, fit: "FitBV" },
      { ...area, fit: "FitR" },
      { x: 10, y: 20, width: 190, height: 80, fit: "FitR" },
    ]);
    // What is at the left edge of a page that lies on its side is at its bottom in the file
    expect(written.slice(6)).toEqual([
      ["FitB"],
      ["FitBH", 5],
      ["FitV", 5],
      ["FitBV", 5],
      ["FitR", 20, 10, 60, 40],
      ["FitR", 20, 10, 200, 100],
    ]);
    expect(read.slice(6)).toEqual([
      { fit: "FitB" },
      { x: 5, fit: "FitBH" },
      { y: 5, fit: "FitV" },
      { y: 5, fit: "FitBV" },
      { ...area, fit: "FitR" },
      { x: 10, y: 20, width: 90, height: 180, fit: "FitR" },
    ]);
  });

  // Viewers take 0 for no zoom at all, and what they do with less nobody knows
  it("have a zoom of more than 0", () => {
    const pdf = withPages(1);
    const [page] = pdf.pages;

    for (const zoom of [0, -1]) {
      expect(() => addBookmark(pdf, "a", { target: { page, zoom } })).toThrow(
        `The zoom of a target cannot be ${zoom}`,
      );
    }
  });

  it("tell what a file cannot say about a place", () => {
    const [errors, warnings]: [string[], string[]] = [[], []];
    const pdf = withPages(2, {
      onError: ({ message }) => errors.push(message),
      onWarning: ({ message }) => warnings.push(message),
    });
    const [page, turned] = pdf.pages;
    const add = (target: LinkTarget) => addBookmark(pdf, "x", { target }).target;

    updatePage(turned, { rotation: 270 });
    // All of the width can be seen anyway, so nothing is lost
    expect(add({ page, x: 10, y: 20, fit: "FitH" })).toEqual({ page, y: 20, fit: "FitH" });
    expect(add({ page: turned, x: 10, fit: "FitH" })).toEqual({ page: turned, x: 10, fit: "FitH" });
    expect(add({ page: turned, y: 10, fit: "FitV" })).toEqual({ page: turned, y: 10, fit: "FitV" });
    expect([errors, warnings]).toEqual([[], []]);

    expect(add({ page: turned, y: 20, fit: "FitH" })).toEqual({ page: turned, fit: "FitH" });
    expect(add({ page: turned, x: 20, fit: "FitBV" })).toEqual({
      page: turned,
      y: 0,
      fit: "FitBV",
    });
    expect(warnings).toEqual([
      'On a page that is rotated by 270 degrees, a target with the fit "FitH" cannot have a y',
      'On a page that is rotated by 270 degrees, a target with the fit "FitBV" cannot have an x',
    ]);

    expect(add({ page, y: 20, zoom: 2, fit: "FitH" })).toEqual({ page, y: 20 });
    expect(errors).toEqual(['A target cannot have both the fit "FitH" and a zoom']);
  });

  it("have a look", () => {
    const pdf = withPages(1);
    const bookmark = addBookmark(pdf, "x", { bold: true, italic: true, color: "#f00" });

    updateBookmark(bookmark, { italic: false });
    updateBookmark(bookmark, { title: "หัวข้อ" });

    const [saved] = getBookmarks(reload(pdf));

    expect([saved.title, saved.bold, saved.italic]).toEqual(["หัวข้อ", true, false]);
    expect(saved.color).toEqual({ rgb: [1, 0, 0] });

    // TypeScript takes for granted that a property is what was written to it
    const color = (): unknown => bookmark.color;

    updateBookmark(bookmark, { color: { gray: 0.5 } });
    expect(color()).toEqual({ rgb: [0.5, 0.5, 0.5] });
    updateBookmark(bookmark, { color: { cmyk: [1, 0, 0, 0] } });
    expect(color()).toEqual({ rgb: [0, 1, 1] });
    expect(() => updateBookmark(bookmark, { color: "#12" })).toThrow("This is not a color");
    expect(color()).toEqual({ rgb: [0, 1, 1] });
    expect(() => updateBookmark(bookmark, { color: { gray: 2 } })).toThrow("from 0 to 1");

    updateBookmark(bookmark, { color: null });
    updateBookmark(bookmark, { bold: false });
    expect([color(), bookmark.bold, bookmark.italic]).toEqual([undefined, false, false]);
    // Nothing is left of it in the file
    expect(["F", "C"].filter(key => bookmark.dict.has(key))).toEqual([]);
  });

  it("keep their color if somebody sets one that is none", () => {
    const errors: string[] = [];
    const pdf = createPdf({ onError: ({ message }) => errors.push(message) });
    const bookmark = addBookmark(pdf, "x", { color: "#f00" });

    updateBookmark(bookmark, { color: "#12" });
    expect(getBookmarks(pdf)[0].color).toEqual({ rgb: [1, 0, 0] });
    expect(errors).toEqual(["This is not a color: #12. Write #rgb or #rrggbb"]);
  });

  it("can lead to somewhere else later", () => {
    const pdf = withPages(2);
    const bookmark = addBookmark(pdf, "x", { target: { url: "https://example.com/" } });

    updateBookmark(bookmark, { target: { page: pdf.pages[1], y: 20 } });
    expect(bookmark.target).toEqual({ page: pdf.pages[1], y: 20 });
    updateBookmark(bookmark, { target: { url: "https://example.org/" } });
    expect(bookmark.target).toEqual({ url: "https://example.org/" });
    updateBookmark(bookmark, { target: null });
    expect(getBookmarks(reload(pdf))[0].target).toBeUndefined();
  });

  // Each call made new ones, although fields and comments were always the same
  it("are the same objects each time", () => {
    const pdf = withPages(1);
    const a = addBookmark(pdf, "a", { open: false });
    const inside = addBookmark(a, "b");

    expect(getBookmarks(pdf)).toEqual([a]);
    expect(getBookmarks(pdf).includes(a)).toBe(true);
    expect(getBookmarks(pdf)[0].children.includes(inside)).toBe(true);

    removeBookmark(pdf, inside);
    // What it is like without others below it was forgotten
    expect(getBookmarks(pdf)[0].open).toBe(false);
    removeBookmark(pdf, a);
    expect(getBookmarks(pdf)).toEqual([]);
  });

  it("form a tree, with the count of those that can be seen", () => {
    const pdf = withPages(1);
    const a = addBookmark(pdf, "a");
    const b = addBookmark(pdf, "b", { open: false });

    addBookmark(a, "a2");
    addBookmark(a, "a1", { before: a.children[0] });
    addBookmark(addBookmark(b, "b1"), "b11");
    addBookmark(pdf, "0", { before: a });

    const count = (): number | undefined => pdf.catalog.dict("Outlines")?.number("Count");

    expect(titles(getBookmarks(reload(pdf)))).toBe("0 a(a1 a2) b[b1(b11)]");
    expect(count()).toBe(5);
    expect(b.dict.number("Count")).toBe(-2);

    updateBookmark(b, { open: true });
    expect(count()).toBe(7);

    updateBookmark(a, { open: false });
    expect(count()).toBe(5);

    removeBookmark(pdf, a);
    expect(titles(getBookmarks(reload(pdf)))).toBe("0 b(b1(b11))");
    expect(count()).toBe(4);

    removeBookmark(pdf, b.children[0]);
    removeBookmark(pdf, b);
    removeBookmark(pdf, getBookmarks(pdf)[0]);
    expect(titles(getBookmarks(reload(pdf)))).toBe("");
    expect(count()).toBeUndefined();
  });

  // It took those beside it out of the list as well, and counted what nobody saw anymore
  it("can be removed again without a change, but only from their own document", () => {
    const told: string[] = [];
    const pdf = withPages(1, { onError: ({ message }) => told.push(message) });
    const [a, b, c] = ["a", "b", "c"].map(title => addBookmark(pdf, title));
    const inside = addBookmark(b, "b1");
    const tree = () => titles(getBookmarks(reload(pdf)));
    const count = (): number | undefined => pdf.catalog.dict("Outlines")?.number("Count");

    removeBookmark(pdf, b);
    addBookmark(pdf, "d", { before: c });
    expect([tree(), count()]).toEqual(["a d c", 3]);

    removeBookmark(pdf, b);
    removeBookmark(pdf, inside);
    addBookmark(b, "b2");
    updateBookmark(b, { open: false });
    expect([tree(), count()]).toEqual(["a d c", 3]);
    expect(told).toEqual([
      'The bookmark "b" was removed from the document, so nothing can be added below it',
      'The bookmark "b" was removed from the document',
    ]);

    const other = withPages(1);

    addBookmark(other, "a");
    expect(() => removeBookmark(other, a)).toThrow("belongs to another document");
    expect(titles(getBookmarks(other))).toBe("a");
    expect(tree()).toBe("a d c");
  });

  // Those in front of it were gone as well
  it("can be removed if the file does not say what is in front of them", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Pages 2 0 R/Outlines 4 0 R>>",
          4: "<</First 5 0 R/Last 7 0 R/Count 3>>",
          5: "<</Title(a)/Next 6 0 R>>",
          6: "<</Title(b)/Next 7 0 R>>",
          7: "<</Title(c)>>",
        },
      }),
    );

    removeBookmark(pdf, getBookmarks(pdf)[1]);
    expect(titles(getBookmarks(reload(pdf)))).toBe("a c");
    expect(pdf.catalog.dict("Outlines")?.number("Count")).toBe(2);
  });

  // Without the number, nothing changed
  it("can be closed and opened if the file does not say how many are below", () => {
    const outline = (count: string) =>
      loadPdf(
        makePdf({
          objects: {
            ...ONE_PAGE,
            1: "<</Pages 2 0 R/Outlines 4 0 R>>",
            4: `<</First 5 0 R/Last 5 0 R${count}>>`,
            5: "<</Title(a)/Parent 4 0 R/First 6 0 R/Last 7 0 R>>",
            6: "<</Title(b)/Parent 5 0 R/Next 7 0 R>>",
            7: "<</Title(c)/Parent 5 0 R/Prev 6 0 R>>",
          },
        }),
      );

    for (const [count, before, after] of [
      ["/Count 3", 1, 3],
      ["", 1, 3],
    ] as const) {
      const pdf = outline(count);
      const [bookmark] = getBookmarks(pdf);
      const countOf = () => pdf.catalog.dict("Outlines")!.number("Count");

      expect(bookmark.open).toBe(true);
      updateBookmark(bookmark, { open: true });
      expect(bookmark.dict.has("Count")).toBe(false);
      updateBookmark(bookmark, { open: false });
      expect([bookmark.dict.number("Count"), countOf()]).toEqual([-2, before]);
      expect(getBookmarks(reload(pdf))[0].open).toBe(false);
      updateBookmark(bookmark, { open: true });
      expect([bookmark.dict.number("Count"), countOf()]).toEqual([2, after]);
    }
  });

  /** Four of them, and the file does not say what is in front of each */
  const withoutPrevious = (): PdfDocument =>
    loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Pages 2 0 R/Outlines 4 0 R>>",
          4: "<</First 5 0 R/Last 8 0 R>>",
          5: "<</Title(a)/Parent 4 0 R/Next 6 0 R>>",
          6: "<</Title(b)/Parent 4 0 R/Next 7 0 R>>",
          7: "<</Title(c)/Parent 4 0 R/Next 8 0 R>>",
          8: "<</Title(d)/Parent 4 0 R>>",
        },
      }),
    );

  // A new one was the only one that counted, so that viewers showed too few of them
  it("are counted when one is added or removed in a file that does not say how many there are", () => {
    const pdf = withoutPrevious();
    const [a, b] = getBookmarks(pdf);
    const countOf = () => pdf.catalog.dict("Outlines")!.number("Count");

    addBookmark(pdf, "new");
    expect(countOf()).toBe(5);
    addBookmark(a, "one");
    addBookmark(a, "two");
    expect([a.dict.number("Count"), countOf()]).toEqual([2, 7]);
    removeBookmark(pdf, a);
    removeBookmark(pdf, b);
    expect(countOf()).toBe(3);
  });

  // Those further below did not count, so that one of them took all with it, and viewers showed the others again
  it("stay closed when one further below is removed, or all of them", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Pages 2 0 R/Outlines 4 0 R>>",
          4: "<</First 5 0 R/Last 5 0 R>>",
          5: "<</Title(a)/Parent 4 0 R/First 6 0 R/Last 6 0 R>>",
          6: "<</Title(b)/Parent 5 0 R/First 7 0 R/Last 8 0 R>>",
          7: "<</Title(c)/Parent 6 0 R/Next 8 0 R>>",
          8: "<</Title(d)/Parent 6 0 R/Prev 7 0 R>>",
        },
      }),
    );
    const [a] = getBookmarks(pdf);
    const [b] = a.children;

    updateBookmark(a, { open: false });
    expect(a.dict.number("Count")).toBe(-3);
    removeBookmark(pdf, b.children[0]);
    expect([a.dict.number("Count"), b.dict.number("Count")]).toEqual([-2, 1]);
    expect(getBookmarks(reload(pdf))[0].open).toBe(false);

    removeBookmark(pdf, b);
    addBookmark(a, "new");
    expect([a.open, getBookmarks(reload(pdf))[0].open]).toEqual([false, false]);
  });

  // What was remembered about the next one still led to the one that was gone. The others stayed, or a new one was lost
  it("can be removed one by one in any order, and get others in front of them", () => {
    const orders = (left: readonly number[]): number[][] =>
      left.length === 0
        ? [[]]
        : left.flatMap(i => orders(left.filter(j => j !== i)).map(rest => [i, ...rest]));

    for (const make of [
      withoutPrevious,
      () => {
        const pdf = createPdf();

        addPage(pdf);
        ["a", "b", "c", "d"].forEach(title => addBookmark(pdf, title));

        return pdf;
      },
    ]) {
      for (const order of orders([0, 1, 2, 3])) {
        for (const isAdded of [false, true]) {
          const pdf = make();
          const all = getBookmarks(pdf);

          removeBookmark(pdf, all[order[0]]);
          // Nothing happens with one that is gone
          removeBookmark(pdf, all[order[0]]);
          removeBookmark(pdf, all[order[1]]);

          const left = all.filter((_, i) => i === order[2] || i === order[3]);

          if (isAdded) {
            left.unshift(addBookmark(pdf, "new", { before: left[0] }));
          }

          const names = titles(left);

          expect(titles(getBookmarks(pdf))).toBe(names);
          expect(titles(getBookmarks(reload(pdf)))).toBe(names);
          left.forEach(bookmark => removeBookmark(pdf, bookmark));
          expect(getBookmarks(pdf)).toEqual([]);
          expect(getBookmarks(reload(pdf))).toEqual([]);
        }
      }
    }
  });

  it("say when something is gone that a target cannot say", () => {
    const told: string[] = [];
    const pdf = createPdf({ onWarning: ({ message }) => told.push(message) });

    addPage(pdf);

    for (const target of [null, { url: "https://example.com" }]) {
      const bookmark = addBookmark(pdf, "Annex");

      bookmark.dict.set(
        "A",
        new PdfDict({ S: PdfName.of("GoToR"), F: PdfString.ofText("annex.pdf"), D: [0] }),
      );
      expect(bookmark.target).toBe(undefined);
      updateBookmark(bookmark, { title: "The annex" });
      expect(told).toEqual([]);
      updateBookmark(bookmark, { target });
      expect(told.splice(0).join()).toContain('"GoToR"');
      expect(bookmark.target).toEqual(target ?? undefined);
      updateBookmark(bookmark, { target: null });
      expect(told).toEqual([]);
    }
  });

  // Only the place was there afterwards, although what was read had been written back
  it("keep what comes after their target", () => {
    const told: string[] = [];
    const pdf = createPdf({ onWarning: ({ message }) => told.push(message) });
    const page = addPage(pdf);
    const next = new PdfDict({ S: PdfName.of("Named"), N: PdfName.of("Print") });
    const bookmark = addBookmark(pdf, "Print");
    const actionOf = () => bookmark.dict.dict("A");
    const url = "https://example.com";

    bookmark.dict.set(
      "A",
      new PdfDict({ S: PdfName.of("URI"), URI: PdfString.ofText(url), IsMap: true, Next: next }),
    );

    for (const target of [{ url }, { page }, { page, fit: "FitB" }, { url }] as const) {
      updateBookmark(bookmark, { target });

      const now = new Map<string, unknown>(Object.entries(bookmark.target ?? {}));

      expect(Object.keys(target).map(key => now.get(key))).toEqual(Object.values(target));
      expect(actionOf()?.dict("Next")).toBe(next);
      expect(bookmark.dict.has("Dest")).toBe(false);
      expect(told).toEqual([]);
    }

    // It is only for addresses
    expect(actionOf()?.has("IsMap")).toBe(false);
    actionOf()!.set("IsMap", true);
    updateBookmark(bookmark, { target: { url: `${url}/2` } });
    expect(actionOf()?.bool("IsMap")).toBe(true);
    // Nothing happens anymore, which is more than what the target said
    updateBookmark(bookmark, { target: null });
    expect(actionOf()).toBeUndefined();
    expect(told.join()).toContain("has several actions");
  });

  it("are only in the first list that has them", () => {
    const outline = (objects: Record<number, string>) =>
      makePdf({ objects: { ...ONE_PAGE, 1: "<</Pages 2 0 R/Outlines 4 0 R>>", ...objects } });
    const endless = outline({
      4: "<</First 5 0 R>>",
      5: "<</Title(a)/First 4 0 R/Next 6 0 R>>",
      6: "<</Title(b)/First 6 0 R/Next 7 0 R>>",
      7: "<</Title(c)/First 8 0 R/Next 5 0 R>>",
      8: "<</Title(d)/First 5 0 R/Next 9 0 R>>",
      9: "<</Title(e)>>",
    });

    expect(titles(getBookmarks(loadPdf(endless)))).toBe("a b c(d e)");

    const pdf = loadPdf(endless);
    let steps = 0;
    const walk = (bookmarks: readonly PdfBookmark[]): void => {
      for (const { children } of bookmarks) {
        steps++;
        // This begins anew, and those that are held already must not lose what they are in
        getBookmarks(pdf);

        if (steps < 100) {
          walk(children);
        }
      }
    };

    walk(getBookmarks(pdf));
    expect(steps).toBe(5);

    // Each is below the one before it, and also next to that. So each doubled the work
    const nodes = Array.from({ length: 23 }, (_, i) => i + 5);
    const shared = outline({
      4: "<</First 5 0 R>>",
      ...Object.fromEntries(
        nodes.map(i => [i, `<</Title(${i})/First ${i + 1} 0 R/Next ${i + 1} 0 R>>`]),
      ),
    });
    const merged = mergePdfs([shared]);

    expect(titles(getBookmarks(merged)).split(/\D+/)).toHaveLength(nodes.length);
  });

  it("are where they are now when they are read again", () => {
    const pdf = withPages(1);
    const [a, b] = ["a", "b"].map(title => addBookmark(pdf, title));

    addBookmark(a, "x");
    expect(titles(getBookmarks(pdf))).toBe("a(x) b");

    // By hand, because there is no function for it
    b.dict.set("First", a.dict.raw("First"));
    a.dict.set("First", undefined);
    expect(titles(getBookmarks(pdf))).toBe("a b(x)");

    // It is the same object as before, but no longer where it was
    removeBookmark(pdf, b.children[0]);
    expect(titles(getBookmarks(pdf))).toBe("a b");
  });

  it("add nothing to a document that is only read", () => {
    const pdf = loadPdf(makePdf({ objects: ONE_PAGE }));

    expect(getBookmarks(pdf)).toEqual([]);
    expect(pdf.objects.changes().size).toBe(0);
  });

  it("are read in all their forms", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: `<</Pages 2 0 R/Outlines 4 0 R/Dests<</Old[3 0 R/Fit]>>
            /Names<</Dests<</Kids[<</Names[(new)<</D[3 0 R/XYZ 0 100 0]>>]>>]>>>>>>`,
          4: "<</First 5 0 R/Last 12 0 R>>",
          5: "<</Title(action)/A<</S/GoTo/D[3 0 R/XYZ null 90 null]>>/Next 6 0 R>>",
          6: "<</Title(string)/Dest(new)/Next 7 0 R>>",
          7: "<</Title(name)/Dest/Old/Next 8 0 R>>",
          8: "<</Title(number)/Dest[0/FitH 80]/Next 9 0 R>>",
          9: "<</Title(area)/Dest[3 0 R/FitR 30 90 10 40]/Next 10 0 R>>",
          10: "<</Title(damaged)/Dest[3 0 R/FitR 30 null 10 40]/Next 11 0 R>>",
          11: "<</Title(unknown)/Dest[3 0 R/Other 30]/Next 12 0 R>>",
          12: "<</Title(circle)/Dest[99 0 R/Fit]/Next 5 0 R>>",
        },
      }),
    );
    const [page] = pdf.pages;

    expect(getBookmarks(pdf).map(({ title, target }) => [title, target])).toEqual([
      ["action", { page, y: 10 }],
      ["string", { page, x: 0, y: 0 }],
      ["name", { page, fit: "Fit" }],
      ["number", { page, y: 20, fit: "FitH" }],
      ["area", { page, x: 10, y: 10, width: 20, height: 50, fit: "FitR" }],
      ["damaged", { page, fit: "Fit" }],
      ["unknown", { page, fit: "Fit" }],
      ["circle", undefined],
    ]);
  });
});

describe("layers", () => {
  // Pages and stamps have a `ref` as well. Viewers ignore it there, so everyone saw what was to be hidden
  it("are only what is one", () => {
    const told: string[] = [];
    const pdf = withPages(1, { onError: ({ message }) => told.push(message) });
    const [page] = pdf.pages;
    const layer = addLayer(pdf, "Notes");
    // A rule: only if the other layer cannot be seen
    const rule = pdf.objects.add(
      new PdfDict({ Type: PdfName.of("OCMD"), OCGs: [layer.ref], P: PdfName.of("AllOff") }),
    );
    const draw = (given: unknown, text: string): void =>
      drawGroup(page, { layer: given as PdfLayer }, () => drawText(page, { text, x: 10, y: 10 }));

    [page, createStamp(pdf, pageSize), "Notes", {}].forEach(given => draw(given, "hidden"));
    expect(told).toHaveLength(4);
    expect(new Set(told)).toEqual(
      new Set(["This is not a layer. Pass what addLayer() or getLayer() returns"]),
    );
    draw(layer, "one");
    draw({ ref: rule }, "two");
    expect(told).toHaveLength(4);

    const content = textOf(pageContent(reload(pdf).pages[0].dict));

    expect(content).not.toContain("hidden");
    expect(content.split("BDC")).toHaveLength(3);
  });

  // Each call made new ones, although fields and comments were always the same
  it("are the same objects each time", () => {
    const pdf = withPages(1);
    const layer = addLayer(pdf, "a");

    addLayer(pdf, "b");
    expect(getLayers(pdf).includes(layer)).toBe(true);
    expect(getLayer(pdf, "a")).toBe(layer);
    expect(getLayers(pdf)[1]).toBe(getLayers(pdf)[1]);
  });

  it("are shown, hidden, locked and printed", () => {
    const pdf = withPages(1);

    addLayer(pdf, "shown");
    addLayer(pdf, "hidden", { visible: false, print: true, locked: true });

    const again = reload(pdf);
    const { catalog } = again;
    const hidden = getLayer(again, "hidden");

    expect(
      getLayers(again).map(({ name, visible, print, locked }) => [name, visible, print, locked]),
    ).toEqual([
      ["shown", true, undefined, false],
      ["hidden", false, true, true],
    ]);
    expect(catalog.dict("OCProperties")?.dict("D")?.array("Order")).toHaveLength(2);

    if (hidden) {
      updateLayer(hidden, { visible: true });
      updateLayer(hidden, { locked: false });
      updateLayer(hidden, { print: null });
      updateLayer(hidden, { name: "renamed" });
    }

    expect(getLayers(again).length).toBe(2);
    expect(getLayer(again, "renamed")?.visible).toBe(true);
    expect(getLayer(again, "renamed")?.locked).toBe(false);
    expect(getLayer(again, "renamed")?.print).toBeUndefined();
  });

  // As Acrobat writes watermarks that are only for the screen, or only for paper
  // There was an entry for printing that listed no layer
  it("have no rule for printing if somebody takes back what was not there", () => {
    const pdf = createPdf();
    const layer = addLayer(pdf, "Notes");
    const rules = () => pdf.catalog.dict("OCProperties")?.dict("D")?.get("AS");

    updateLayer(layer, { print: null });
    expect(rules()).toBeUndefined();
    updateLayer(layer, { print: false });
    expect(rules()).toHaveLength(1);
  });

  it("can decide themselves whether they are shown", () => {
    const usage = (view: string, print: string): string =>
      `/Usage<</View<</ViewState/${view}>>/Print<</PrintState/${print}>>>>`;
    const load = (events: string): PdfDocument =>
      loadPdf(
        makePdf({
          objects: {
            ...ONE_PAGE,
            1: `<</Pages 2 0 R/OCProperties<</OCGs[4 0 R 5 0 R]/D<</OFF[5 0 R]/AS[${events}]>>>>>>`,
            4: `<</Type/OCG/Name(paper)${usage("OFF", "ON")}>>`,
            5: `<</Type/OCG/Name(screen)${usage("ON", "OFF")}>>`,
          },
        }),
      );
    const visible = (pdf: PdfDocument): boolean[] => getLayers(pdf).map(layer => layer.visible);
    const event = (name: string): string =>
      `<</Event/${name}/Category[/${name}]/OCGs[4 0 R 5 0 R]>>`;
    const pdf = load(event("Print") + event("View"));

    expect(visible(pdf)).toEqual([false, true]);
    // Nothing asks the second one, but browsers hide the first one anyway
    expect(visible(load(event("Print")))).toEqual([false, false]);

    for (const layer of getLayers(pdf)) {
      updateLayer(layer, { visible: !layer.visible });
    }

    expect(visible(pdf)).toEqual([true, false]);
    expect(visible(reload(pdf))).toEqual([true, false]);
    expect(getLayers(pdf).map(({ print }) => print)).toEqual([true, false]);
  });

  it("can be hidden unless the document says otherwise", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Pages 2 0 R/OCProperties<</OCGs[4 0 R 5 0 R]/D<</BaseState/OFF/ON[5 0 R]>>>>>>",
          4: "<</Type/OCG/Name(off)>>",
          5: "<</Type/OCG/Name(on)>>",
        },
      }),
    );
    const visible = (): boolean[] => getLayers(pdf).map(layer => layer.visible);

    expect(visible()).toEqual([false, true]);

    for (const layer of getLayers(pdf)) {
      updateLayer(layer, { visible: !layer.visible });
    }

    expect(visible()).toEqual([true, false]);
  });

  // Firefox does not print a layer that is off, so that such a layer was nowhere to be seen
  it("are on if they are only printed, and say themselves that they are not for the screen", () => {
    const pdf = withPages(1);
    const added = addLayer(pdf, "added", { visible: false, print: true });
    const changed = addLayer(pdf, "changed", { visible: false });
    const layers = [added, changed];
    const config = pdf.catalog.dict("OCProperties")!.dict("D")!;
    const events = (name: string): PdfValue[] =>
      config
        .array("AS")!
        .map(toDict)
        .find(event => event?.name("Event") === name)
        ?.array("OCGs") ?? [];

    expect(config.array("OFF")).toEqual([changed.ref]);
    updateLayer(changed, { print: true });
    expect(config.array("OFF")).toEqual([]);
    expect([events("View"), events("Print")]).toEqual(
      [layers, layers].map(all => all.map(({ ref }) => ref)),
    );

    for (const { dict, visible, print } of layers) {
      expect(dict.dict("Usage")?.dict("View")?.name("ViewState")).toBe("OFF");
      expect([visible, print]).toEqual([false, true]);
    }

    updateLayer(added, { print: null });
    updateLayer(changed, { visible: true });
    expect(config.array("OFF")).toEqual([added.ref]);
    expect(layers.map(({ visible, print }) => [visible, print])).toEqual([
      [false, undefined],
      [true, true],
    ]);
  });

  // The names of all layers were in one list, and people could switch on both languages at once
  it("are below the same headings in a copy, and as visible as before", () => {
    const layer = (name: string, usage = "") => `<</Type/OCG/Name(${name})${usage}>>`;
    const using = (...layers: number[]) =>
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]/Resources<</Properties<<${layers
        .map(num => `/L${num} ${num} 0 R`)
        .join("")}>>>>/Contents ${layers[0] + 10} 0 R>>`;
    const marks = (...layers: number[]) =>
      streamSource(layers.map(num => `/OC /L${num} BDC EMC`).join(" "));
    const load = () =>
      loadPdf(
        makePdf({
          objects: {
            1: `<</Type/Catalog/Pages 2 0 R/OCProperties<</OCGs[10 0 R 11 0 R 12 0 R 13 0 R 14 0 R 15 0 R]/D<<
              /Order[[(Languages) 10 0 R 11 0 R] 12 0 R [13 0 R 14 0 R]]/RBGroups[[10 0 R 11 0 R]]/OFF[11 0 R]
              /Locked[12 0 R]/AS[<</Event/Print/Category[/Print]/OCGs[12 0 R 13 0 R]>>]>>>>>>`,
            2: "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>",
            3: using(10, 13, 15),
            4: using(11, 12, 14),
            10: layer("en"),
            11: layer("de"),
            12: layer("Plan"),
            13: layer("Pipes", "/Usage<</Print<</PrintState/OFF>>>>"),
            14: layer("Wires"),
            15: layer("Not listed", "/Usage<</View<</ViewState/OFF>>>>"),
            20: marks(10, 13, 15),
            21: marks(11, 12, 14),
          },
        }),
      );
    const namesIn = (value: PdfValue | undefined): unknown => {
      const item = deref(value ?? null);

      return Array.isArray(item)
        ? item.map(namesIn)
        : item instanceof PdfDict
          ? item.text("Name")
          : item instanceof PdfString
            ? `# ${item.text}`
            : item;
    };
    const listsOf = (pdf: PdfDocument) => {
      const config = reload(pdf).catalog.dict("OCProperties")!.dict("D")!;
      const lists = ["Order", "RBGroups", "OFF", "Locked"].map(key => namesIn(config.get(key)));
      const events = config.array("AS")?.map(event => namesIn(toDict(event)?.get("OCGs")));

      return [...lists, events];
    };
    const both = [
      [["# Languages", "en", "de"], "Plan", ["Pipes", "Wires"]],
      [["en", "de"]],
      ["de"],
      ["Plan"],
    ];

    expect(listsOf(extractPages(load(), [0, 1]))).toEqual([...both, [["Plan", "Pipes"]]]);
    // The layer above it stays behind
    expect(listsOf(extractPages(load(), [0]))).toEqual([
      [["# Languages", "en"], "Pipes"],
      null,
      null,
      null,
      [["Pipes"]],
    ]);

    // Two copies in turn. Each had the heading twice
    const shared = load();
    const targets = [createPdf(), createPdf()];

    for (const page of [0, 1]) {
      targets.forEach(target => addPagesFrom(target, shared, { pages: [page] }));
    }

    for (const target of targets) {
      expect(listsOf(target)[0]).toEqual([["# Languages", "en", "de"], "Pipes", "Plan", ["Wires"]]);
    }

    // Page by page, and once more
    const source = load();
    const pdf = createPdf();

    for (const page of [1, 0, 1]) {
      addPagesFrom(pdf, source, { pages: [page] });
    }

    expect(listsOf(pdf)).toEqual([
      [["# Languages", "de", "en"], "Plan", ["Wires", "Pipes"]],
      ...both.slice(1),
      [["Plan", "Pipes"]],
    ]);
    expect(getLayers(pdf).map(({ name, visible, print }) => [name, visible, print])).toEqual([
      ["de", false, undefined],
      ["Plan", true, undefined],
      ["Wires", true, undefined],
      ["en", true, undefined],
      ["Pipes", true, false],
      ["Not listed", false, undefined],
    ]);
  });

  it("come along with a page that is drawn on another one", () => {
    // What was hidden in the other document could be seen here
    const source = withPages(2);
    const [first, second] = source.pages;
    const layer = addLayer(source, "draft", { visible: false, print: true });

    addLayer(source, "not used");
    drawGroup(first, { layer }, group => drawText(group, { text: "draft", x: 0, y: 20 }));
    drawPage(second, { page: first, x: 0, y: 0 });

    const pdf = createPdf();
    const page = addPage(pdf);

    drawPage(page, { page: first, x: 0, y: 0 });
    drawPage(page, { page: first, x: 0, y: 200 });
    drawPage(page, { page: second, x: 0, y: 400 });

    expect(
      getLayers(reload(pdf)).map(({ name, visible, print }) => [name, visible, print]),
    ).toEqual([["draft", false, true]]);
    // The page that is already in the document has them there
    expect(getLayers(source).length).toBe(2);
  });
});

describe("attachments whose keys are other names", () => {
  /** The key of each file, with its name */
  const withFiles = (files: Record<string, string>): PdfDocument =>
    loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: `<</Pages 2 0 R/Names<</EmbeddedFiles<</Names[${Object.entries(files)
            .map(([key, name]) => `(${key})<</UF(${name})/EF<</F 5 0 R>>>>`)
            .join("")}]>>>>>>`,
          5: streamSource("before"),
        },
      }),
    );
  const filesIn = (pdf: PdfDocument): string[] =>
    getAttachments(reload(pdf)).map(({ name, data }) => `${name}: ${textOf(data)}`);
  const added = bytesOf("added");

  // It took the place of the other one, which was gone
  it("are not replaced by a file with the name of the key", () => {
    const pdf = withFiles({ "a.txt": "b.txt" });

    addAttachment(pdf, { name: "a.txt", data: added });
    expect(textOf(getAttachment(pdf, "a.txt")!.data)).toBe("added");
    expect(textOf(getAttachment(pdf, "b.txt")!.data)).toBe("before");
    expect(filesIn(pdf)).toEqual(["a.txt: added", "b.txt: before"]);
  });

  // There were two of them
  it("keep their name for themselves", () => {
    const pdf = withFiles({ 1: "a.txt", 2: "b.txt" });

    expect(() => addAttachment(pdf, { name: "a.txt", data: added })).toThrow("already");
    removeAttachment(pdf, "a.txt");
    addAttachment(pdf, { name: "a.txt", data: added });
    expect(filesIn(pdf)).toEqual(["b.txt: before", "a.txt: added"]);
  });

  it("are the first one if several have the name, before and after the file is written", () => {
    const pdf = withFiles({ 1: "a.txt", 2: "a.txt" });
    const [first] = getAttachments(pdf);

    expect(getAttachment(pdf, "a.txt")?.dict).toBe(first.dict);
    first.dict.set("Desc", PdfString.ofText("first"));
    expect(getAttachment(reload(pdf), "a.txt")?.description).toBe("first");
    removeAttachment(pdf, "a.txt");
    expect(getAttachment(pdf, "a.txt")?.description).toBeUndefined();
    expect(filesIn(pdf)).toEqual(["a.txt: before"]);
  });

  it("have the name that a caller gives them in their dictionary", () => {
    const pdf = withPages(1);

    addAttachment(pdf, { name: "a.txt", data: added }).dict.set("UF", PdfString.ofText("b.txt"));
    expect(getAttachment(pdf, "b.txt")?.name).toBe("b.txt");
    expect(() => addAttachment(pdf, { name: "b.txt", data: added })).toThrow("already");
    addAttachment(pdf, { name: "a.txt", data: bytesOf("new") });
    expect(filesIn(pdf)).toEqual(["a.txt: new", "b.txt: added"]);
  });

  // Both were called "a.txt" after that, so nobody could tell them apart
  it("have the new name when documents are merged", () => {
    const pdf = withPages(1);

    addAttachment(pdf, { name: "a.txt", data: added });

    const { renamedAttachments } = addPagesFrom(pdf, withFiles({ 1: "a.txt", 2: "a.txt" }));

    expect(renamedAttachments.map(({ to }) => to)).toEqual(["a (2).txt", "a (3).txt"]);
    expect(filesIn(pdf)).toEqual(["a (2).txt: before", "a (3).txt: before", "a.txt: added"]);
  });
});

describe("addPagesFrom", () => {
  function source(): PdfDocument {
    const pdf = withPages(3);
    const [first, second, third] = pdf.pages;
    const layer = addLayer(pdf, "layer", { visible: false });

    addLayer(pdf, "not used");
    first.dict.dict("Resources")?.set("Properties", new PdfDict({ L: layer.ref }));
    addAttachment(pdf, { name: "data.xml", data: bytesOf("data") });

    const chapter = addBookmark(pdf, "1", { target: { page: first }, bold: true });

    addBookmark(chapter, "1.1", { target: { page: second, y: 50 } });
    addBookmark(addBookmark(pdf, "2", { open: false }), "2.1", { target: { page: third } });
    addBookmark(pdf, "web", { target: { url: "https://example.com/" } });

    // A link by name
    pdf.catalog.set(
      "Names",
      (pdf.catalog.dict("Names") ?? new PdfDict()).set(
        "Dests",
        new PdfDict({ Names: [PdfString.ofText("place"), [second.ref, null]] }),
      ),
    );
    first.dict.set("Annots", [new PdfDict({ Dest: PdfString.ofText("place") })]);

    return pdf;
  }

  // Pages that came along before counted as lost, and so did all others of the document that a page is copied in
  it("knows the pages that were copied before", () => {
    const told: string[] = [];
    const onWarning = ({ message }: PdfError) => told.push(message);
    const area = { x: 10, y: 10, width: 20, height: 10 };
    const targets = (pdf: PdfDocument) =>
      pdf.pages.map(page =>
        getAnnotations(page).map(link => pdf.pages.indexOf((link as PdfLink).target!.page!)),
      );
    const pdf = withPages(3);
    const [first, second] = pdf.pages;

    addLink(second, { area, target: { page: first } });
    addLink(second, { area, target: { page: second } });

    const other = createPdf({ onWarning });

    pdf.pages.forEach((_, i) => addPagesFrom(other, pdf, { pages: [i] }));
    expect(told).toEqual([]);
    expect(targets(reload(other))).toEqual([[], [0, 1], []]);

    // Any change of the source in between was enough to forget them
    const changed = createPdf({ onWarning });

    for (const [i, page] of pdf.pages.entries()) {
      addPagesFrom(changed, pdf, { pages: [i] });
      drawText(page, { text: "Copied", x: 10, y: 50 });
    }

    expect(told).toEqual([]);
    expect(targets(reload(changed))).toEqual([[], [0, 1], []]);

    const again = loadPdf(savePdf(pdf), { onWarning });

    addPagesFrom(again, again, { pages: [1] });
    expect(told).toEqual([]);
    expect(targets(reload(again))).toEqual([[], [0, 1], [], [0, 3]]);
  });

  // The copy was on a layer of its own with the same name, so that turning off one of them did not hide both
  it("keeps the layers of pages that are copied in their document", () => {
    const pdf = withPages(1);
    const layer = addLayer(pdf, "Notes");

    drawGroup(pdf.pages[0], { layer }, group => {
      drawText(group, { text: "Note", x: 10, y: 10 });
    });

    const saved = reload(pdf);

    addPagesFrom(saved, saved);
    expect(getLayers(saved).map(({ name }) => name)).toEqual(["Notes"]);
    expect(getLayers(reload(saved))).toHaveLength(1);
  });

  /** Two pages with a text on the layer "Notes", which has another one below it */
  function withNotes(): PdfDocument {
    const pdf = withPages(2);
    const layers = ["Notes", "Prices"].map(name => addLayer(pdf, name));
    const [notes, prices] = layers.map(({ ref }) => ref);

    pdf.catalog
      .dict("OCProperties")!
      .dict("D")!
      .set("Order", [notes, [prices]]);

    for (const page of pdf.pages) {
      layers.forEach((layer, i) =>
        drawGroup(page, { layer }, group => {
          drawText(group, { text: layer.name, x: 10, y: 10 + i * 20 });
        }),
      );
    }

    return pdf;
  }

  const orderOf = (pdf: PdfDocument): unknown => {
    const read = (value: PdfValue): unknown => {
      const item = deref(value);

      return Array.isArray(item)
        ? item.map(read)
        : item instanceof PdfString
          ? item.text
          : (item as PdfDict).text("Name");
    };

    return read(reload(pdf).catalog.dict("OCProperties")!.dict("D")!.get("Order") ?? []);
  };

  // Any change of the source in between was enough for a second layer with the same name, and each hid only its pages
  it("brings a layer only once, also if something else has changed since then", () => {
    const [source, target] = [withNotes(), createPdf()];

    for (const page of [0, 1]) {
      addPagesFrom(target, source, { pages: [page] });
      drawText(source.pages[1], { text: "More", x: 10, y: 70 });
    }

    drawPage(target.pages[0], { page: source.pages[1], x: 0, y: 0 });
    expect(getLayers(target).map(({ name }) => name)).toEqual(["Notes", "Prices"]);
    expect(orderOf(target)).toEqual(["Notes", ["Prices"]]);
  });

  // With the first one, people could see on the new page what is hidden in the source
  it("brings a layer again if the layer itself has changed since then", () => {
    const [source, target] = [withNotes(), createPdf()];

    addPagesFrom(target, source, { pages: [0] });
    getLayers(source).forEach(layer => updateLayer(layer, { visible: false }));
    addPagesFrom(target, source, { pages: [1] });
    expect(getLayers(target).map(({ name, visible }) => [name, visible])).toEqual([
      ["Notes", true],
      ["Prices", true],
      ["Notes", false],
      ["Prices", false],
    ]);
    // The second one below was in the list of the first
    expect(orderOf(target)).toEqual(["Notes", ["Prices"], "Notes", ["Prices"]]);
    addPagesFrom(target, source, { pages: [1] });
    expect(getLayers(target)).toHaveLength(4);
  });

  // The list was only the same below the same layer. But the first page did not have the one in front of it
  it("brings the heading of a list only once if pages come one by one", () => {
    const pdf = withNotes();
    const [notes, prices] = getLayers(pdf);
    const doors = addLayer(pdf, "Doors");

    pdf.catalog
      .dict("OCProperties")!
      .dict("D")!
      .set("Order", [notes.ref, [PdfString.ofText("Floor 1"), prices.ref, doors.ref]]);

    const [first, second] = [addPage(pdf), addPage(pdf)];

    drawGroup(first, { layer: prices }, group => drawText(group, { text: "a", x: 0, y: 0 }));

    for (const layer of [notes, doors]) {
      drawGroup(second, { layer }, group => drawText(group, { text: "b", x: 0, y: 0 }));
    }

    const copy = createPdf();

    addPagesFrom(copy, pdf, { pages: [2] });
    addPagesFrom(copy, pdf, { pages: [3] });
    expect(orderOf(copy)).toEqual([["Floor 1", "Prices", "Doors"], "Notes"]);
  });

  // Each copy looked at all of them. With 2000 layers, a page that is drawn 1000 times took 2.4 seconds
  it("looks at the layers only once if nothing has changed", () => {
    const [source, target] = [withNotes(), createPdf()];
    const page = addPage(target);
    const calls = countCalls(JSON, "stringify", () => {
      for (let i = 0; i < 20; i++) {
        addPagesFrom(target, source, { pages: [i % 2] });
        drawPage(page, { page: source.pages[0], x: i, y: 0 });
      }
    });

    expect(calls).toBeLessThan(3);
    expect(getLayers(target)).toHaveLength(2);
  });

  // They came without it, so that nothing happened when somebody clicked on them
  it("copies what bookmarks do besides leading to a page", () => {
    const pdf = withPages(2);
    const actions: Record<string, PdfDict> = {
      "Another file": new PdfDict({ S: PdfName.of("GoToR"), F: PdfString.ofText("b.pdf"), D: [0] }),
      Print: new PdfDict({ S: PdfName.of("Named"), N: PdfName.of("Print") }),
    };

    for (const [title, action] of Object.entries(actions)) {
      addBookmark(pdf, title).dict.set("A", action);
    }

    addBookmark(pdf, "Page", { target: { page: pdf.pages[1] } });

    const copy = createPdf();

    addPagesFrom(copy, reload(pdf));

    const [file, print, page] = getBookmarks(reload(copy));

    expect(file.dict.dict("A")?.text("F")).toBe("b.pdf");
    expect(print.dict.dict("A")?.name("N")).toBe("Print");
    expect(page.target?.page).toBeDefined();
  });

  // Nobody heard that the links of a table of contents did nothing anymore
  it("tells how many links lost their page", () => {
    const told: string[] = [];
    const onWarning = ({ message }: PdfError) => told.push(message);
    const pdf = source();
    const [first, second, third] = pdf.pages;
    const area = { x: 10, y: 10, width: 20, height: 10 };

    first.dict.delete("Annots");
    addLink(first, { area, target: { page: second } });
    addLink(first, { area, target: { page: third } });
    addLink(first, { area, target: { page: first } });
    addLink(first, { area, target: { url: "https://example.com" } });
    // It led nowhere before
    first.dict.set("Annots", [
      ...first.dict.array("Annots")!,
      new PdfDict({ Subtype: PdfName.of("Link"), Dest: PdfString.ofText("nowhere") }),
    ]);

    mergePdfs([pdf, pdf], { onWarning });
    expect(told.filter(message => message.includes("lead"))).toEqual([]);

    extractPages(pdf, [0, 1], { onWarning });
    addPagesFrom(createPdf({ onWarning }), pdf, { pages: [0] });
    expect(told.filter(message => message.includes("lead"))).toEqual([
      "1 link leads to pages that were not copied, so nothing happens when somebody clicks on it",
      "2 links lead to pages that were not copied, so nothing happens when somebody clicks on them",
    ]);

    // The same goes for buttons, which nobody heard
    addButton(pdf, { name: "go", page: first, ...area }, { text: "Go", action: { page: third } });
    addButton(pdf, { name: "web", page: first, ...area }, { action: { url: "https://a.example" } });
    told.length = 0;
    extractPages(pdf, [0], { onWarning });
    mergePdfs([pdf], { onWarning });
    expect(told.filter(message => message.includes("lead"))).toEqual([
      "2 links and 1 button lead to pages that were not copied, so nothing happens when somebody clicks on them",
    ]);
  });

  it("tells that attachments and signatures stay behind", () => {
    const told: string[] = [];
    const onWarning = ({ message }: PdfError) => told.push(message.slice(0, 11));
    const pdf = withPages(2);

    extractPages(pdf, [0], { onWarning });
    addAttachment(pdf, { name: "data.xml", data: bytesOf("mine") });
    extractPages(pdf, [0, 1], { onWarning });
    expect(told).toEqual([]);
    extractPages(pdf, [0], { onWarning });
    expect(told.splice(0)).toEqual(["Attachments"]);

    addSignatureField(pdf, { name: "ceo", page: pdf.pages[0] }).dict.set(
      "V",
      new PdfDict({ ByteRange: [0, 1, 2, 3], Contents: PdfString.ofText("signed") }),
    );
    pdf.catalog.dict("AcroForm")!.set("SigFlags", 1);
    mergePdfs([pdf, pdf], { onWarning });
    // Once for both, and the others are about the names
    expect(told).toEqual(["Signatures ", "Form fields", "Attachments"]);
  });

  // Bookmarks to an area of a page showed the whole page after documents were merged
  it("keeps what bookmarks show of a page", () => {
    const other = withPages(1);
    const place = { page: other.pages[0], x: 10, y: 20, width: 30, height: 40 };

    addBookmark(other, "area", { target: { ...place, fit: "FitR" } });
    addBookmark(other, "height", { target: { page: other.pages[0], x: 10, fit: "FitV" } });

    const pdf = createPdf();

    addPagesFrom(pdf, other);

    const [page] = pdf.pages;

    expect(getBookmarks(pdf).map(({ target }) => target)).toEqual([
      { ...place, page, fit: "FitR" },
      { page, x: 10, fit: "FitV" },
    ]);
  });

  it("brings everything of a whole document", () => {
    const pdf = withPages(1);

    addAttachment(pdf, { name: "data.xml", data: bytesOf("mine") });
    addBookmark(pdf, "0", { target: { page: pdf.pages[0] } });

    const { pages, renamedAttachments } = addPagesFrom(pdf, source());
    const saved = reload(pdf);
    const [, first, second] = saved.pages;

    expect(pages).toHaveLength(3);
    expect(titles(getBookmarks(saved))).toBe("0 1(1.1) 2[2.1] web");
    expect(getBookmarks(saved)[1].children[0].target).toEqual({ page: second, y: 50 });
    expect(getBookmarks(saved)[1].bold).toBe(true);
    expect(getLayer(saved, "layer")?.visible).toBe(false);
    expect(getLayer(saved, "layer")?.ref).toBe(
      first.dict.dict("Resources")?.dict("Properties")?.raw("L") as PdfRef,
    );
    expect(renamedAttachments).toEqual([{ from: "data.xml", to: "data (2).xml" }]);
    expect(textOf(getAttachment(saved, "data (2).xml")?.data ?? new Uint8Array(0))).toBe("data");
  });

  it("brings only what belongs to the pages", () => {
    const pdf = createPdf();

    addPagesFrom(pdf, source(), { pages: [2] });

    const saved = reload(pdf);

    expect(titles(getBookmarks(saved))).toBe("2[2.1]");
    expect(getLayers(saved).length).toBe(0);
    expect(getAttachments(saved).length).toBe(0);
  });

  // The files were lost if somebody had listed all pages, such as to turn their order around
  it("brings everything as well if all pages are listed", () => {
    const all = reload(extractPages(source(), [2, 1, 0]));

    expect(titles(getBookmarks(all))).toBe(titles(getBookmarks(source())));
    expect(getAttachments(all).map(({ name }) => name)).toEqual(["data.xml"]);
    // A page that is there twice is not another one
    expect(getAttachments(extractPages(source(), [0, 1, 1]))).toEqual([]);
  });

  it("can leave out the bookmarks", () => {
    const pdf = createPdf();

    addPagesFrom(pdf, source(), { keepBookmarks: false });
    expect(titles(getBookmarks(pdf))).toBe("");
  });

  it("lets links by name lead to the copy", () => {
    const pdf = withPages(1);

    addPagesFrom(pdf, source(), { pages: [1, 0] });

    const link = deref(pdf.pages[2].dict.array("Annots")?.[0]) as PdfDict;

    expect(link.array("Dest")?.[0]).toBe(pdf.pages[1].ref);
  });
});

// Kradat remembers where the fields and the names of a document are, because apps take all pages one by one
describe("extractPages", () => {
  it("sees what an app has changed since the last page", () => {
    const pdf = withPages(3);
    const [first, second, third] = pdf.pages;
    const names = () => getFields(extractPages(pdf, [1])).map(({ name }) => name);
    const field = addTextField(pdf, { name: "a", page: second, x: 1, y: 1, width: 9, height: 9 });
    const link = addLink(second, {
      area: { x: 1, y: 1, width: 9, height: 9 },
      target: { page: first },
    });
    const bookmark = addBookmark(pdf, "bookmark", { target: { page: first } });
    const marks = () => titles(getBookmarks(extractPages(pdf, [1])));

    expect(names()).toEqual(["a"]);
    expect(marks()).toBe("");

    field.dict.set("T", PdfString.ofText("b"));
    bookmark.dict.set("Dest", [second.ref, PdfName.of("Fit")]);
    expect(names()).toEqual(["b"]);
    expect(marks()).toBe("bookmark");

    // A page in front of the others, so that all of them have another number
    movePage(pdf, { page: third, to: 0 });
    expect(link.target?.page).toBe(first);

    const { pages } = extractPages(pdf, [1, 2]);
    const [copy] = getAnnotations(pages[1]) as PdfLink[];

    expect(copy.target?.page).toBe(pages[0]);
  });
});

describe("merge", () => {
  it("makes one document of several, open or not", () => {
    const pdf = mergePdfs([withPages(2), savePdf(withPages(1))]);

    expect(reload(pdf).pages).toHaveLength(3);
  });
});
