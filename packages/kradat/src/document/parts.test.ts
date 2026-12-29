/** Attachments, bookmarks and layers, and how they get from one document to another. */

import { bytesOf, makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import type { Destination } from "../annotations/destination";
import { drawGroup } from "../graphics/draw-group";
import { drawText } from "../graphics/draw-text";
import { deref, PdfDict, PdfName, type PdfRef, PdfString } from "../syntax/values";
import { addPagesFrom } from "./add-pages-from";
import type { PdfBookmark, PdfBookmarks } from "./bookmarks";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { drawPage } from "./draw-page";
import { loadPdf } from "./load";
import { mergePdfs } from "./merge";
import { addPage } from "./pages";
import { savePdf } from "./save";

const reload = (pdf: PdfDocument): PdfDocument => loadPdf(savePdf(pdf));

const pageSize = { width: 200, height: 100 };

function withPages(count: number): PdfDocument {
  const pdf = createPdf();

  for (let i = 0; i < count; i++) {
    addPage(pdf, { size: pageSize });
  }

  return pdf;
}

describe("attachments", () => {
  it("come back as they were", () => {
    const pdf = withPages(1);
    const date = new Date("2026-01-02T03:04:05Z");

    pdf.attachments.add("ข้อมูล.xml", bytesOf("<xml/>"), {
      description: "Data",
      mimeType: "text/xml",
      created: date,
      modified: date,
      relationship: "Data",
    });
    pdf.attachments.add("empty", new Uint8Array(0));

    const { attachments, catalog } = reload(pdf);
    const file = attachments.get("ข้อมูล.xml");

    expect(attachments.size).toBe(2);
    expect([...attachments].map(({ name }) => name)).toEqual(["empty", "ข้อมูล.xml"]);
    expect(file && textOf(file.data)).toBe("<xml/>");
    expect(file?.description).toBe("Data");
    expect(file?.mimeType).toBe("text/xml");
    expect(file?.created).toEqual(date);
    expect(file?.modified).toEqual(date);
    expect(file?.relationship).toBe("Data");
    expect(catalog.array("AF")).toHaveLength(1);
    expect(attachments.get("other")).toBeUndefined();
  });

  it("replace one with the same name, and can be removed", () => {
    const pdf = withPages(1);

    pdf.attachments.add("a", bytesOf("1"), { relationship: "Data" });
    pdf.attachments.add("a", bytesOf("2"), { relationship: "Data" });
    expect(textOf(pdf.attachments.get("a")?.data ?? new Uint8Array(0))).toBe("2");
    expect(pdf.catalog.array("AF")).toHaveLength(1);

    expect(pdf.attachments.has("a")).toBe(true);
    expect(pdf.attachments.size).toBe(1);
    // This brings the objects up to date
    expect(pdf.objects).toBeDefined();
    expect(pdf.catalog.dict("Names")?.has("EmbeddedFiles")).toBe(true);
    expect(pdf.attachments.remove("a")).toBe(true);
    expect(pdf.attachments.remove("a")).toBe(false);
    expect(pdf.objects).toBeDefined();
    expect(pdf.catalog.has("Names")).toBe(false);
    expect(pdf.catalog.has("AF")).toBe(false);
  });

  it("do not change when the caller uses the array again", () => {
    const pdf = withPages(1);
    const data = bytesOf("before");

    pdf.attachments.add("a", data);
    data.fill(0);

    expect(textOf(reload(pdf).attachments.get("a")?.data ?? data)).toBe("before");
  });

  it("can be many", () => {
    const pdf = withPages(1);
    const names = Array.from({ length: 200 }, (_, i) => `file ${i}`);

    for (const name of names) {
      pdf.attachments.add(name, bytesOf(name));
    }

    const saved = reload(pdf);
    const tree = saved.catalog.dict("Names")?.dict("EmbeddedFiles");

    expect(tree?.array("Kids")).toHaveLength(4);
    expect(saved.attachments.size).toBe(200);
    expect(textOf(saved.attachments.get("file 77")?.data ?? new Uint8Array(0))).toBe("file 77");
    expect([...saved.attachments].map(({ name }) => name)).toEqual(names.toSorted());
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

    expect([...pdf.attachments].map(({ name, data }) => [name, textOf(data)])).toEqual([
      ["new.txt", "data"],
    ]);
  });
});

/** Titles with those below them, closed ones in brackets */
const titles = (list: PdfBookmarks | PdfBookmark): string =>
  [...list]
    .map(item => {
      const below = titles(item);

      return item.title + (below === "" ? "" : item.open ? `(${below})` : `[${below}]`);
    })
    .join(" ");

describe("bookmarks", () => {
  it("cannot lead to pages of other documents", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const foreign = addPage(createPdf());

    // It was an error only when the document was saved, without a word about where it comes from
    expect(() => pdf.bookmarks.add({ title: "Page", page: foreign })).toThrow("leads to");
    expect(() =>
      page.annotations.addLink({ x: 0, y: 0, width: 9, height: 9 }, { page: foreign }),
    ).toThrow("leads to");
    expect([pdf.bookmarks.children.length, page.annotations.size]).toEqual([0, 0]);
    savePdf(pdf);
  });

  it("lead to places and web addresses", () => {
    const pdf = withPages(2);
    const [, second] = pdf.pages;

    second.rotation = 90;
    pdf.bookmarks.add({ title: "Page", page: second });
    pdf.bookmarks.add({ title: "Place", page: second, x: 10, y: 20, zoom: 2 });
    pdf.bookmarks.add({ title: "Width", page: pdf.pages[0], y: 30, fit: "FitH" });
    pdf.bookmarks.add({ title: "Whole", page: pdf.pages[0], fit: "Fit" });
    pdf.bookmarks.add({ title: "Web", url: "https://example.com/" });
    pdf.bookmarks.add({ title: "Nothing" });

    const saved = reload(pdf);
    const [first, last] = saved.pages;
    const [page, place, width, whole, web, nothing] = saved.bookmarks;

    expect(page.destination).toEqual({ page: last, y: 0 });
    expect(place.destination).toEqual({ page: last, x: 10, y: 20, zoom: 2 });
    expect(width.destination).toEqual({ page: first, y: 30, fit: "FitH" });
    expect(whole.destination).toEqual({ page: first, fit: "Fit" });
    expect(web.url).toBe("https://example.com/");
    expect(web.destination).toBeUndefined();
    expect(nothing.destination).toBeUndefined();
  });

  it("can fit all kinds of parts into the window", () => {
    const pdf = withPages(2);
    const [straight, turned] = pdf.pages;
    const area = { x: 10, y: 20, width: 30, height: 40 };

    turned.rotation = 90;

    const places: Destination[] = [straight, turned].flatMap(page => [
      { page, fit: "FitB" as const },
      { page, y: 30, x: page === turned ? 5 : undefined, fit: "FitBH" as const },
      { page, x: 10, y: page === turned ? 5 : undefined, fit: "FitV" as const },
      { page, x: 10, y: page === turned ? 5 : undefined, fit: "FitBV" as const },
      { page, ...area, fit: "FitR" as const },
      { page, x: 10, y: 20, fit: "FitR" as const },
    ]);

    for (const place of places) {
      pdf.bookmarks.add({ title: "x", ...place });
    }

    const written = [...pdf.bookmarks].map(({ dict }) =>
      (dict.array("Dest") ?? [])
        .slice(1)
        .map(value => (value instanceof PdfName ? value.text : value)),
    );
    const read = [...reload(pdf).bookmarks].map(({ destination }) => {
      const { page, ...place } = destination!;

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

  it("have a look", () => {
    const pdf = withPages(1);
    const bookmark = pdf.bookmarks.add({ title: "x", bold: true, italic: true, color: "#f00" });

    bookmark.set({ italic: false });
    bookmark.title = "หัวข้อ";

    const [saved] = reload(pdf).bookmarks;

    expect([saved.title, saved.bold, saved.italic]).toEqual(["หัวข้อ", true, false]);
    expect(saved.color).toEqual({ rgb: [1, 0, 0] });

    bookmark.set({ color: { gray: 0.5 } });
    expect(bookmark.color).toEqual({ rgb: [0.5, 0.5, 0.5] });
    bookmark.set({ color: { cmyk: [1, 0, 0, 0] } });
    expect(bookmark.color).toEqual({ rgb: [0, 1, 1] });
    expect(() => bookmark.set({ color: "#12" })).toThrow("Not a color");
    expect(() => bookmark.set({ color: { gray: 2 } })).toThrow("from 0 to 1");
  });

  it("form a tree, with the count of those that can be seen", () => {
    const pdf = withPages(1);
    const { bookmarks } = pdf;
    const a = bookmarks.add({ title: "a" });
    const b = bookmarks.add({ title: "b", open: false });

    a.add({ title: "a2" });
    a.add({ title: "a1", before: a.children[0] });
    b.add({ title: "b1" }).add({ title: "b11" });
    bookmarks.add({ title: "0", before: a });

    const count = (): number | undefined => bookmarks.dict.number("Count");

    expect(titles(reload(pdf).bookmarks)).toBe("0 a(a1 a2) b[b1(b11)]");
    expect(count()).toBe(5);
    expect(b.dict.number("Count")).toBe(-2);

    b.open = true;
    expect(count()).toBe(7);

    a.open = false;
    expect(count()).toBe(5);

    a.remove();
    expect(titles(reload(pdf).bookmarks)).toBe("0 b(b1(b11))");
    expect(count()).toBe(4);

    b.children[0].remove();
    b.remove();
    bookmarks.children[0].remove();
    expect(titles(reload(pdf).bookmarks)).toBe("");
    expect(count()).toBeUndefined();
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

    expect(titles(loadPdf(endless).bookmarks)).toBe("a b c(d e)");

    // Each is below the one before it, and also next to that. So each doubled the work
    const nodes = Array.from({ length: 23 }, (_, i) => i + 5);
    const shared = outline({
      4: "<</First 5 0 R>>",
      ...Object.fromEntries(
        nodes.map(i => [i, `<</Title(${i})/First ${i + 1} 0 R/Next ${i + 1} 0 R>>`]),
      ),
    });
    const merged = mergePdfs([shared]);

    expect(titles(merged.bookmarks).split(/\D+/)).toHaveLength(nodes.length);
  });

  it("are where they are now when they are read again", () => {
    const pdf = withPages(1);
    const [a, b] = ["a", "b"].map(title => pdf.bookmarks.add({ title }));

    a.add({ title: "x" });
    expect(titles(pdf.bookmarks)).toBe("a(x) b");

    // By hand, because there is no function for it
    b.dict.set("First", a.dict.raw("First"));
    a.dict.set("First", undefined);
    expect(titles(pdf.bookmarks)).toBe("a b(x)");
  });

  it("add nothing to a document that is only read", () => {
    const pdf = loadPdf(makePdf({ objects: ONE_PAGE }));

    expect(pdf.bookmarks.children).toEqual([]);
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

    expect([...pdf.bookmarks].map(({ title, destination }) => [title, destination])).toEqual([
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
  it("are shown, hidden, locked and printed", () => {
    const pdf = withPages(1);

    pdf.layers.add("shown");
    pdf.layers.add("hidden", { visible: false, print: true, locked: true });

    const { layers, catalog } = reload(pdf);
    const hidden = layers.get("hidden");

    expect(
      [...layers].map(({ name, visible, print, locked }) => [name, visible, print, locked]),
    ).toEqual([
      ["shown", true, undefined, false],
      ["hidden", false, true, true],
    ]);
    expect(catalog.dict("OCProperties")?.dict("D")?.array("Order")).toHaveLength(2);

    if (hidden) {
      hidden.visible = true;
      hidden.locked = false;
      hidden.print = undefined;
      hidden.name = "renamed";
    }

    expect(layers.size).toBe(2);
    expect(layers.get("renamed")?.visible).toBe(true);
    expect(layers.get("renamed")?.locked).toBe(false);
    expect(layers.get("renamed")?.print).toBeUndefined();
  });

  // As Acrobat writes watermarks that are only for the screen, or only for paper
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
    const visible = ({ layers }: PdfDocument): boolean[] => [...layers].map(layer => layer.visible);
    const event = (name: string): string =>
      `<</Event/${name}/Category[/${name}]/OCGs[4 0 R 5 0 R]>>`;
    const pdf = load(event("Print") + event("View"));

    expect(visible(pdf)).toEqual([false, true]);
    // Nothing asks the second one, but browsers hide the first one anyway
    expect(visible(load(event("Print")))).toEqual([false, false]);

    for (const layer of pdf.layers) {
      layer.visible = !layer.visible;
    }

    expect(visible(pdf)).toEqual([true, false]);
    expect(visible(reload(pdf))).toEqual([true, false]);
    expect([...pdf.layers].map(({ print }) => print)).toEqual([true, false]);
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
    const visible = (): boolean[] => [...pdf.layers].map(layer => layer.visible);

    expect(visible()).toEqual([false, true]);

    for (const layer of pdf.layers) {
      layer.visible = !layer.visible;
    }

    expect(visible()).toEqual([true, false]);
  });

  it("come along with a page that is drawn on another one", () => {
    // What was hidden in the other document could be seen here
    const source = withPages(2);
    const [first, second] = source.pages;
    const layer = source.layers.add("draft", { visible: false, print: true });

    source.layers.add("not used");
    drawGroup(first, { layer }, group => drawText(group, "draft", { x: 0, y: 20 }));
    drawPage(second, first, { x: 0, y: 0 });

    const pdf = createPdf();
    const page = addPage(pdf);

    drawPage(page, first, { x: 0, y: 0 });
    drawPage(page, first, { x: 0, y: 200 });
    drawPage(page, second, { x: 0, y: 400 });

    const { layers } = reload(pdf);

    expect([...layers].map(({ name, visible, print }) => [name, visible, print])).toEqual([
      ["draft", false, true],
    ]);
    // The page that is already in the document has them there
    expect(source.layers.size).toBe(2);
  });
});

describe("addPagesFrom", () => {
  function source(): PdfDocument {
    const pdf = withPages(3);
    const [first, second, third] = pdf.pages;
    const layer = pdf.layers.add("layer", { visible: false });

    pdf.layers.add("not used");
    first.dict.dict("Resources")?.set("Properties", new PdfDict({ L: layer.ref }));
    pdf.attachments.add("data.xml", bytesOf("data"));

    const chapter = pdf.bookmarks.add({ title: "1", page: first, bold: true });

    chapter.add({ title: "1.1", page: second, y: 50 });
    pdf.bookmarks.add({ title: "2", open: false }).add({ title: "2.1", page: third });
    pdf.bookmarks.add({ title: "web", url: "https://example.com/" });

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

  // Bookmarks to an area of a page showed the whole page after documents were merged
  it("keeps what bookmarks show of a page", () => {
    const other = withPages(1);
    const place = { page: other.pages[0], x: 10, y: 20, width: 30, height: 40 };

    other.bookmarks.add({ title: "area", ...place, fit: "FitR" });
    other.bookmarks.add({ title: "height", page: other.pages[0], x: 10, fit: "FitV" });

    const pdf = createPdf();

    addPagesFrom(pdf, other);

    const [page] = pdf.pages;

    expect([...pdf.bookmarks].map(({ destination }) => destination)).toEqual([
      { ...place, page, fit: "FitR" },
      { page, x: 10, fit: "FitV" },
    ]);
  });

  it("brings everything of a whole document", () => {
    const pdf = withPages(1);

    pdf.attachments.add("data.xml", bytesOf("mine"));
    pdf.bookmarks.add({ title: "0", page: pdf.pages[0] });

    const { pages, renamedAttachments } = addPagesFrom(pdf, source());
    const saved = reload(pdf);
    const [, first, second] = saved.pages;

    expect(pages).toHaveLength(3);
    expect(titles(saved.bookmarks)).toBe("0 1(1.1) 2[2.1] web");
    expect(saved.bookmarks.children[1].children[0].destination).toEqual({ page: second, y: 50 });
    expect(saved.bookmarks.children[1].bold).toBe(true);
    expect(saved.layers.get("layer")?.visible).toBe(false);
    expect(saved.layers.get("layer")?.ref).toBe(
      first.dict.dict("Resources")?.dict("Properties")?.raw("L") as PdfRef,
    );
    expect(renamedAttachments).toEqual([{ from: "data.xml", to: "data (2).xml" }]);
    expect(textOf(saved.attachments.get("data (2).xml")?.data ?? new Uint8Array(0))).toBe("data");
  });

  it("brings only what belongs to the pages", () => {
    const pdf = createPdf();

    addPagesFrom(pdf, source(), { pages: [2] });

    const saved = reload(pdf);

    expect(titles(saved.bookmarks)).toBe("2[2.1]");
    expect(saved.layers.size).toBe(0);
    expect(saved.attachments.size).toBe(0);
  });

  it("can leave out the bookmarks", () => {
    const pdf = createPdf();

    addPagesFrom(pdf, source(), { bookmarks: false });
    expect(titles(pdf.bookmarks)).toBe("");
  });

  it("lets links by name lead to the copy", () => {
    const pdf = withPages(1);

    addPagesFrom(pdf, source(), { pages: [1, 0] });

    const link = deref(pdf.pages[2].dict.array("Annots")?.[0]) as PdfDict;

    expect(link.array("Dest")?.[0]).toBe(pdf.pages[1].ref);
  });
});

describe("merge", () => {
  it("makes one document of several, open or not", () => {
    const pdf = mergePdfs([withPages(2), savePdf(withPages(1))]);

    expect(reload(pdf).pages).toHaveLength(3);
  });
});
