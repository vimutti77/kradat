import {
  bytesOf,
  makeJpeg,
  makePdf,
  makeTrueType,
  ONE_PAGE,
  streamSource,
  textOf,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { Font } from "../fonts/font";
import { readFont } from "../fonts/read-font";
import type { Pattern } from "../graphics/pattern";
import { readContent } from "../graphics/read-content";
import type { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { deref, PdfDict, PdfName, PdfStream, PdfString, type PdfValue } from "../syntax/values";
import { type LoadOptions, PdfDocument } from "./document";
import type { PdfPage } from "./page";
import { pageContent } from "./page-content";

const IMAGE = makeJpeg({ width: 30, height: 20, components: 3 });
const SIZE = { width: 200, height: 100 };
const AT = { x: 10, y: 20 };

function newDocument(): { pdf: PdfDocument; page: PdfPage } {
  const pdf = PdfDocument.create({ tagged: true });

  return { pdf, page: pdf.addPage({ size: SIZE }) };
}

const saved = (pdf: PdfDocument) => PdfDocument.load(pdf.save());

/** What the parts of a page show, by their numbers. What has none is in `artifact`. */
function partsOf(page: PdfPage) {
  const parts = new Map<number | "artifact", string>();

  const read = (content: Uint8Array, resources: PdfDict | undefined) => {
    const open: Array<number | "artifact" | undefined> = [];
    let font: PdfDict | undefined;

    readContent(content, (operator, operands) => {
      const [first, entries] = operands;
      const name = first instanceof PdfName ? first.text : "";
      let shown = "";

      if (operator === "BMC" || operator === "BDC") {
        const dict =
          entries instanceof PdfName ? resources?.dict("Properties")?.dict(entries.text) : entries;
        const mark = dict instanceof PdfDict ? dict.number("MCID") : undefined;

        open.push(name === "Artifact" ? "artifact" : mark);
      } else if (operator === "EMC") {
        open.pop();
      } else if (operator === "Tf") {
        font = resources?.dict("Font")?.dict(name);
      } else if (operator === "Do") {
        const object = resources?.dict("XObject")?.stream(name);

        if (object && open.every(mark => mark === undefined)) {
          read(decodeStream(object).data, object.dict.dict("Resources"));
        } else {
          shown = "(picture)";
        }
      } else if (/^[fSB]\*?$/.test(operator)) {
        shown = "(shape)";
      }

      for (const item of operands.flat<PdfValue[]>()) {
        if (operator.startsWith("T") && item instanceof PdfString && font) {
          shown += readFont(font)
            .glyphs(item.bytes)
            .map(glyph => glyph.text)
            .join("");
        }
      }

      if (shown) {
        // Nobody hears what has no mark at all
        const mark = open.findLast(item => item !== undefined);

        expect(mark).toBeDefined();
        parts.set(mark!, (parts.get(mark!) ?? "") + shown);
      }
    });
  };

  read(pageContent(page.dict), page.dict.dict("Resources"));

  return parts;
}

const kidsOf = (element: PdfDict): PdfValue[] =>
  element.array("K") ?? (element.has("K") ? [element.raw("K")!] : []);

/**
 * The tags of a document as it is in a file: each with what is in it, and those inside below it. What
 * comes after one of those is on a line of its own.
 */
function tagsOf(pdf: PdfDocument): string[] {
  const { pages, catalog } = saved(pdf);
  const root = catalog.dict("StructTreeRoot")!;
  const parts = new Map(pages.map(page => [page.dict, partsOf(page)]));
  const numbers = root.dict("ParentTree")?.array("Nums") ?? [];
  const lines: string[] = [];

  const parentsOf = (key: number | undefined): PdfValue =>
    deref(numbers[numbers.findIndex((item, i) => i % 2 === 0 && item === key) + 1]);

  const visit = (element: PdfDict, depth: number) => {
    const line = lines.push("  ".repeat(depth) + element.name("S")) - 1;
    const show = (text: string) => {
      if (line === lines.length - 1) {
        lines[line] += ` ${text}`;
      } else {
        lines.push(`${"  ".repeat(depth + 1)}"${text}"`);
      }
    };

    for (const kid of kidsOf(element)) {
      const dict = deref(kid);

      if (dict instanceof PdfDict && dict.has("S")) {
        expect(dict.dict("P")).toBe(element);
        visit(dict, depth + 1);
      } else if (dict instanceof PdfDict && dict.name("Type") === "OBJR") {
        const annotation = dict.dict("Obj")!;

        expect(parentsOf(annotation.number("StructParent"))).toBe(element);
        show(`(${annotation.name("Subtype")})`);
      } else {
        const page = (dict instanceof PdfDict ? dict : element).dict("Pg")!;
        const number = dict instanceof PdfDict ? dict.number("MCID") : Number(dict);

        // The page knows it, and so does the object that it is in
        for (const owner of [page, dict instanceof PdfDict ? dict.dict("Stm") : undefined]) {
          const parents = owner && parentsOf(owner.number("StructParents"));

          expect(Array.isArray(parents) || !owner).toBe(true);
          expect(owner && deref((parents as PdfValue[])[number!])).toBe(owner && element);
        }

        show(parts.get(page)?.get(number!) ?? "");
      }
    }
  };

  visit(deref(kidsOf(root)[0]) as PdfDict, 0);
  expect(lines[0]).toBe("Document");

  return lines.slice(1).map(line => line.slice(2));
}

const artifactsOf = (pdf: PdfDocument) =>
  saved(pdf).pages.map(page => partsOf(page).get("artifact") ?? "");

/** The first element of a type */
function element(pdf: PdfDocument, type: string): PdfDict {
  const find = (dict: PdfDict): PdfDict | undefined =>
    dict.name("S") === type
      ? dict
      : dict
          .array("K")
          ?.map(deref)
          .filter(kid => kid instanceof PdfDict)
          .map(find)
          .find(Boolean);

  return find(pdf.objects.trailer.dict("Root")!.dict("StructTreeRoot")!)!;
}

describe("Tags of drawings", () => {
  it("say what texts are, which is a paragraph if nobody says it", () => {
    const { pdf, page } = newDocument();

    page.drawText("Title", { ...AT, tag: "H1" });
    page.drawText("Text", AT);
    page.background.drawText("Behind", { ...AT, tag: "BlockQuote" });
    page.drawText("7", { ...AT, tag: "Artifact" });

    expect(tagsOf(pdf)).toEqual(["H1 Title", "P Text", "BlockQuote", "  P Behind"]);
    expect(artifactsOf(pdf)).toEqual(["7"]);
  });

  it("leave out pictures and shapes without a text for them", () => {
    const { pdf, page } = newDocument();

    page.drawImage(IMAGE, { ...AT, width: 30, alt: "A cat" });
    page.drawImage(IMAGE, AT);
    page.drawRectangle({ ...AT, ...SIZE });
    page.drawEllipse({ ...AT, radius: 5, alt: "A dot" });

    expect(tagsOf(pdf)).toEqual(["Figure (picture)", "Figure (shape)"]);
    expect(element(pdf, "Figure").text("Alt")).toBe("A cat");
    expect(artifactsOf(pdf)).toEqual(["(picture)(shape)"]);
  });

  it("make one picture of a group with a text for it, and say where it is", () => {
    const { pdf, page } = newDocument();

    page.drawGroup({ x: 10, y: 10, scale: 2, alt: "A chart" }, chart => {
      chart.drawRectangle({ x: 0, y: 5, width: 10, height: 15 });
      chart.drawPath("M 0 0 H 5", { x: 20, y: 20, scale: 2, stroke: "#000", strokeWidth: 2 });
      chart.drawText("1", { x: 0, y: 20, size: 5 });
    });

    expect(tagsOf(pdf)).toEqual(["Figure (shape) (shape) 1"]);

    const box = element(pdf, "Figure").dict("A")?.numbers("BBox");

    // From the top of the area to the bottom of the text, and from there to the end of the line
    expect(box?.[0]).toBe(10);
    expect(box?.[2]).toBe(74);
    expect(box?.[3]).toBe(80);
    expect(box?.[1]).toBeLessThan(50);
  });

  it("are not inside of masks and patterns, which only say how something looks", () => {
    const { pdf, page } = newDocument();
    const area = { x: 0, y: 0, width: 20, height: 20 };
    const letters: Pattern = {
      width: 9,
      height: 9,
      tile: tile => tile.drawText("tile", { x: 0, y: 0, tag: "H1" }),
    };

    page.drawGroup({ mask: mask => mask.drawText("mask", { ...AT, tag: "H1" }) }, group => {
      group.drawRectangle({ ...area, fill: letters, alt: "Letters" });
      group.drawText("Text", AT);
    });
    page.drawGroup({ opacity: 0.5, tag: "Div" }, group => group.drawText("Pale", AT));

    expect(tagsOf(pdf)).toEqual(["Figure (shape)", "P Text", "Div", "  P Pale"]);
    // What they draw has no numbers, which would be those of other things on the page
    const { dict: page1 } = saved(pdf).pages[0];
    const firstOf = (resources: PdfDict | undefined, kind: string) =>
      deref([...resources!.dict(kind)!.entries()][0][1]);
    const state = firstOf(page1.dict("Resources"), "ExtGState") as PdfDict;
    const form = firstOf(page1.dict("Resources"), "XObject") as PdfStream;
    const mask = state.dict("SMask")!.stream("G")!;
    const pattern = firstOf(form.dict.dict("Resources"), "Pattern") as PdfStream;

    for (const stream of [mask, pattern]) {
      const content = textOf(decodeStream(stream).data);

      expect(content).toMatch(/ Tj|TJ/);
      expect(content).not.toMatch(/BDC|BMC/);
    }
  });

  it("are in each other as the groups are", () => {
    const { pdf, page } = newDocument();

    page.drawGroup({ tag: "L" }, list => {
      list.drawText("One", AT);
      list.drawGroup({ tag: "LI" }, item => {
        item.drawText("•", { ...AT, tag: "Lbl" });
        item.drawText("Two", AT);
        item.drawText(" and more", AT);
      });
    });
    page.drawGroup({ tag: "Table" }, table => {
      table.drawText("Prices", { ...AT, tag: "Caption" });
      table.drawGroup({ tag: "TR" }, row => {
        row.drawRectangle({ ...AT, ...SIZE });
        row.drawText("Tea", { ...AT, tag: { name: "TH", scope: "Row" } });
        row.drawText("2.50", AT);
        row.drawText("", { ...AT, tag: { name: "TD", colSpan: 2 } });
      });
    });

    expect(tagsOf(pdf)).toEqual([
      "L",
      "  LI",
      "    LBody One",
      "  LI",
      "    Lbl •",
      "    LBody Two  and more",
      "Table",
      "  Caption Prices",
      "  TR",
      "    TH Tea",
      "    TD 2.50",
      "    TD ",
    ]);
    expect(element(pdf, "L").dict("A")?.name("ListNumbering")).toBe("Disc");
    expect(element(pdf, "TH").dict("A")?.name("Scope")).toBe("Row");
    expect(element(pdf, "TD").dict("A")).toBeUndefined();
  });

  it("can have another language", () => {
    const { pdf, page } = newDocument();

    page.drawText("Bonjour", { ...AT, tag: { name: "P", language: "fr" } });

    expect(element(pdf, "P").text("Lang")).toBe("fr");
  });

  it("go on where their tag is used again, also on another page", () => {
    const { pdf, page } = newDocument();
    const title = pdf.tags.add("H1");
    const text = pdf.tags.add("P");

    page.drawText("One", { ...AT, tag: text });
    pdf.addPage({ size: SIZE }).drawText("Two", { ...AT, tag: text });
    page.drawText("Title", { ...AT, tag: title });
    page.drawText("Three", { ...AT, tag: pdf.tags.add("Sect") });

    expect(tagsOf(pdf)).toEqual(["H1 Title", "P One Two", "Sect", "  P Three"]);
  });

  it("have numbers that differ on the whole page, also in groups that are objects", () => {
    // PDF.js takes the numbers in an object for those of the page
    const { pdf, page } = newDocument();

    page.drawText("Before", AT);
    page.drawGroup({ opacity: 0.5, tag: "Sect" }, group => {
      group.drawText("Half", { ...AT, tag: "H1" });
      group.drawGroup({ opacity: 0.5 }, inner => inner.drawText("Less", AT));
    });
    page.drawGroup({ opacity: 0.1, tag: "Artifact" }, group =>
      group.drawText("Draft", { ...AT, tag: "H1" }),
    );
    page.drawText("After", AT);

    expect(tagsOf(pdf)).toEqual(["P Before", "Sect", "  H1 Half", "  P Less", "P After"]);
    expect([...partsOf(saved(pdf).pages[0]).keys()]).toEqual([0, 1, 2, "artifact", 3]);
  });

  it("are not there for a group that failed, and was not drawn", () => {
    const { pdf, page } = newDocument();
    const text = pdf.tags.add("P");

    expect(() =>
      page.drawGroup({ opacity: 0.5 }, group => {
        group.drawGroup({ opacity: 0.5 }, inner => inner.drawText("One", { ...AT, tag: text }));
        group.drawText("Two", { ...AT, tag: text });
        throw new Error("No");
      }),
    ).toThrow("No");
    page.drawText("Three", { ...AT, tag: text });

    expect(tagsOf(pdf)).toEqual(["P Three"]);
  });

  it("belong to stamps and pages as a whole", () => {
    const { pdf, page } = newDocument();
    const stamp = pdf.createStamp({ width: 20, height: 20 });

    stamp.drawText("Logo", { x: 0, y: 0, tag: "H1" });
    page.drawStamp(stamp, { ...AT, alt: "Our logo" });
    page.drawStamp(stamp, AT);
    page.drawText("One", AT);

    const other = pdf.addPage({ size: SIZE });

    other.drawPage(page, { ...AT, width: 50, alt: "The first page" });

    expect(tagsOf(pdf)).toEqual(["Figure (picture)", "P One", "Figure (picture)"]);

    // The numbers would lead to the tags of the page that it is on
    const [drawn] = saved(pdf).pages[1].dict.dict("Resources")!.dict("XObject")!.keys();
    const object = saved(pdf).pages[1].dict.dict("Resources")!.dict("XObject")!.stream(drawn)!;

    // Nothing in a picture can be an artifact, such as the second stamp
    expect(textOf(decodeStream(object).data)).toContain("Do");
    expect(textOf(decodeStream(object).data)).not.toMatch(/MCID|Artifact/);
  });

  it("do not lead anywhere from groups of a page that is drawn on another one", () => {
    // Their numbers are those of something else there
    const { pdf, page } = newDocument();
    const other = newDocument();

    page.drawGroup({ opacity: 0.5 }, group => {
      group.drawGroup({ opacity: 0.5 }, inner => inner.drawText("Half", AT));
    });
    page.drawGroup({ opacity: 0.5 }, group => group.drawText("7", { ...AT, tag: "Artifact" }));

    for (const target of [pdf, other.pdf]) {
      const on = target.addPage({ size: SIZE });

      on.drawText("One", AT);
      on.drawPage(page, { ...AT, width: 50, alt: "The first page" });

      const shown: string[] = [];
      const visit = ({ dict }: Pick<PdfStream, "dict">) => {
        const objects = dict.dict("Resources")?.dict("XObject");

        for (const name of objects?.keys() ?? []) {
          const stream = objects!.stream(name)!;
          const content = textOf(decodeStream(stream).data);

          shown.push(...(content.match(/MCID|Artifact|Tj/g) ?? []));
          expect(stream.dict.has("StructParents")).toBe(false);
          visit(stream);
        }
      };

      visit(saved(target).pages.at(-1)!);
      expect(shown).toEqual(["Tj", "Tj"]);
    }

    // The page itself still has them
    expect(tagsOf(pdf)).toEqual(["P Half", "P One", "Figure (picture)"]);
  });

  it("only go where they make sense", () => {
    const { pdf, page } = newDocument();
    const { tags } = pdf;

    expect(() => tags.add("TD")).toThrow('The tag "TD" has to be in "TR"');
    expect(() => tags.add("LI")).toThrow('The tag "LI" has to be in "L"');
    expect(() => tags.add("Table").add("P")).toThrow(
      'Only "Caption", "THead", "TBody", "TFoot" or "TR" can be directly in "Table", and not the tag "P"',
    );
    expect(() => tags.add("title" as "H1")).toThrow('There is no tag "title"');
    expect(() => tags.add("Table").add("TR").add({ name: "TD", colSpan: 0 })).toThrow("0 columns");
    expect(() => tags.add("Table").add("TR").add({ name: "TH", rowSpan: 1.5 })).toThrow("1.5");
    expect(() => page.drawText("One", { ...AT, tag: newDocument().pdf.tags.add("P") })).toThrow(
      "another document",
    );
  });

  it("stay in the wrong place if onError goes on", () => {
    const errors: PdfError[] = [];
    const pdf = PdfDocument.create({ tagged: true, onError: error => errors.push(error) });
    const page = pdf.addPage({ size: SIZE });

    page.drawText("Cell", { ...AT, tag: "TD" });
    page.drawGroup({ tag: "Table" }, table => table.drawText("Text", AT));
    page.annotations.addNote({ ...AT, contents: "Hi", tag: pdf.tags.add("Table") });

    expect(tagsOf(pdf)).toEqual(["TD Cell", "Table", "  P Text", "Table", "  Annot (Text)"]);
    expect(errors.map(({ code }) => code)).toEqual(["tags", "tags", "tags"]);
    // Nobody could go on with these
    expect(() => pdf.tags.add("title" as "H1")).toThrow("There is no tag");
  });

  it("get an item or a cell of their own in a list or a row", () => {
    const { pdf, page } = newDocument();
    const place = { page, ...AT, width: 50, height: 10 };
    const row = pdf.tags.add("Table").add("TR");
    const list = pdf.tags.add("L");

    // Only text got one, and all others were an error
    page.drawImage(IMAGE, { ...AT, alt: "A cat", tag: row.add("Figure") });
    pdf.form.addTextField("name", { ...place, tag: row });
    page.drawGroup({ tag: list }, group => {
      group.drawImage(IMAGE, { ...AT, alt: "A dog" });
      group.drawText("Text", { ...AT, tag: "P" });
    });
    list.add("L");
    page.annotations.addLink({ ...AT, ...SIZE }, { page }, { tag: list });

    expect(tagsOf(pdf)).toEqual([
      "Table",
      "  TR",
      "    TD",
      "      Figure (picture)",
      "    TD",
      "      Form (Widget)",
      "L",
      "  LI",
      "    LBody",
      "      Figure (picture)",
      "  LI",
      "    LBody",
      "      P Text",
      "  LI",
      "    LBody",
      "      L",
      "  LI",
      "    LBody",
      "      Link (Link)",
    ]);
  });

  it("have one body in each item of a list, also if someone adds it", () => {
    const { pdf, page } = newDocument();
    const item = pdf.tags.add({ name: "L", numbering: "Decimal" }).add("LI");

    page.drawText("1.", { ...AT, tag: item.add("Lbl") });
    page.drawText("One", { ...AT, tag: item.add({ name: "LBody", language: "en" }) });
    page.drawText(" more", { ...AT, tag: item });

    expect(tagsOf(pdf)).toEqual(["L", "  LI", "    Lbl 1.", "    LBody One  more"]);
    expect(element(pdf, "L").dict("A")?.name("ListNumbering")).toBe("Decimal");
    expect(element(pdf, "LBody").text("Lang")).toBe("en");
  });

  it("lead to the pages from a table of contents", () => {
    const { pdf, page } = newDocument();

    page.drawGroup({ tag: "TOC" }, contents => {
      contents.drawText("Contents", { ...AT, tag: "Caption" });
      contents.drawGroup({ tag: "TOCI" }, item => {
        item.drawText("1", { ...AT, tag: "Lbl" });
        item.drawText([{ text: "Prices", link: { page } }], AT);
        item.drawLine({ from: AT, to: { x: 90, y: 20 }, dash: [1, 2] });
        item.drawText("7", AT);
        item.drawGroup({ tag: "TOC" }, below => below.drawText("Taxes 8", AT));
      });
      contents.drawText("Rules 9", AT);
      contents.drawImage(IMAGE, { ...AT, alt: "A cat" });
    });
    pdf.tags.add("TOC").add("TOC").add("TOCI").add("P");

    expect(tagsOf(pdf)).toEqual([
      "TOC",
      "  Caption Contents",
      "  TOCI",
      "    Lbl 1",
      "    Reference",
      "      Link Prices(shape) (Link)",
      '      "7"',
      "    TOC",
      "      TOCI",
      "        Reference Taxes 8",
      "  TOCI",
      "    Reference Rules 9",
      "  TOCI",
      "    Reference",
      "      Figure (picture)",
      "TOC",
      "  TOC",
      "    TOCI",
      "      P",
    ]);
    expect(() => pdf.tags.add("TOCI")).toThrow('The tag "TOCI" has to be in "TOC"');
  });

  it("have a name if they are notes, for what leads to them", () => {
    const { pdf, page } = newDocument();
    const other = pdf.addPage({ size: SIZE });
    const text = pdf.tags.add("P");
    const namesOf = (document: PdfDocument) =>
      document.catalog
        .dict("StructTreeRoot")
        ?.dict("IDTree")
        ?.array("Names")
        ?.map(item =>
          item instanceof PdfString ? item.text : (deref(item) as PdfDict).text("ID"),
        );

    page.drawText("120 baht", { ...AT, tag: text });
    page.drawText("1", { ...AT, tag: text.add("Reference") });
    page.drawGroup({ tag: text.add("Note") }, note => {
      note.drawText("1", { ...AT, tag: "Lbl" });
      note.drawText("With tax", AT);
    });

    const last = pdf.tags.add("Note");

    other.drawText("2 Without tax", { ...AT, tag: last });

    expect(tagsOf(pdf)).toEqual([
      "P 120 baht",
      "  Reference 1",
      "  Note",
      "    Lbl 1",
      '    "With tax"',
      "Note 2 Without tax",
    ]);

    const names = namesOf(saved(pdf))!;

    expect(names).toHaveLength(4);
    // Each name leads to the note that has it
    expect([names[1], names[3]]).toEqual([names[0], names[2]]);
    expect(names[0] === names[2]).toBe(false);

    pdf.removePage(other);
    expect(namesOf(saved(pdf))).toEqual(names.slice(0, 2));
    page.drawText("2 Without tax", { ...AT, tag: last });
    expect(namesOf(saved(pdf))).toEqual(names);
  });

  it("have a name that no other tag of the file has", () => {
    const { pdf } = newDocument();
    const { dict, ref } = pdf.tags.add("P");
    const taken = Array.from({ length: 60 }, (_, i) => `Note-${i}`);
    const Names = taken.flatMap(name => [PdfString.ofText(name), ref]);

    dict.dict("P")!.dict("P")!.set("IDTree", new PdfDict({ Names }));

    const { tags } = saved(pdf);
    const names = Array.from({ length: 9 }, () => tags.add("Note").dict.text("ID"));

    expect(new Set([...taken, ...names]).size).toBe(69);
  });

  it("are not there for pictures with an empty text, as in HTML", () => {
    const { pdf, page } = newDocument();

    page.drawImage(IMAGE, { ...AT, alt: "" });
    page.drawGroup({ alt: "" }, group => group.drawText("Draft", AT));

    expect(tagsOf(pdf)).toEqual([]);
    expect(artifactsOf(pdf)).toEqual(["(picture)Draft"]);
  });

  it("do not say where a picture is if it is on several pages", () => {
    const { pdf, page } = newDocument();
    const tag = pdf.tags.add("Figure");

    // Back on the first page, it was only where its last part is
    for (const on of [page, pdf.addPage({ size: SIZE }), page]) {
      on.drawRectangle({ ...AT, width: 10, height: 10, tag, alt: "A chart" });
    }

    expect(element(pdf, "Figure").has("A")).toBe(false);
  });

  it("are only what someone asks for with autoTag: false", () => {
    const pdf = PdfDocument.create({ tagged: true, autoTag: false });
    const page = pdf.addPage({ size: SIZE });

    page.drawText("Title", { ...AT, tag: "H1" });
    page.drawText("Draft", AT);

    expect(tagsOf(pdf)).toEqual(["H1 Title"]);
    expect(artifactsOf(pdf)).toEqual(["Draft"]);
  });

  it("are only in documents that have them", () => {
    const pdf = PdfDocument.create();

    pdf.addPage({ size: SIZE }).drawText("One", { ...AT, tag: "H1", alt: "1" });

    expect(pdf.tagged).toBe(false);
    expect(textOf(pageContent(saved(pdf).pages[0].dict))).not.toContain("BDC");
    expect(() => pdf.tags).toThrow("PdfDocument.create({ tagged: true })");
  });

  it("make viewers show the title", () => {
    const { catalog } = saved(newDocument().pdf);

    expect(catalog.dict("MarkInfo")?.bool("Marked")).toBe(true);
    expect(catalog.dict("ViewerPreferences")?.bool("DisplayDocTitle")).toBe(true);
  });
});

describe("Tags of tables", () => {
  const rows = [
    ["Tea", "2.50"],
    ["Cake", "3.20"],
  ];
  /** What the cells of a row say about themselves */
  const cellsOf = (row: PdfValue | undefined, key: string): unknown[] =>
    kidsOf(deref(row) as PdfDict).map(cell => {
      const value = (deref(cell) as PdfDict).dict("A")?.get(key);

      return value instanceof PdfName ? value.text : (value ?? null);
    });

  it("say what the cells are, and leave out lines and colors", () => {
    const { pdf, page } = newDocument();
    const columns = [{ tag: "TH", fill: "#eee" }] as const;

    page.drawTable(rows, { ...AT, head: [["", "Price"]], columns, stripe: "#ccc" });

    expect(tagsOf(pdf)).toEqual([
      "Table",
      "  TR",
      "    TH",
      "    TH Price",
      "  TR",
      "    TH Tea",
      "    TD 2.50",
      "  TR",
      "    TH Cake",
      "    TD 3.20",
    ]);
    expect(artifactsOf(pdf)).toEqual(["(shape)".repeat(3)]);

    const [head, row] = kidsOf(element(pdf, "Table"));

    expect(cellsOf(head, "Scope")).toEqual(["Column", "Column"]);
    expect(cellsOf(row, "Scope")).toEqual(["Row", null]);
  });

  it("say how many columns and rows a cell takes, and count the same number in all rows", () => {
    const { pdf, page } = newDocument();

    page.drawTable(
      [
        ["One"],
        [
          { text: "Two", colSpan: 2, tag: "TH" },
          { text: "Three", rowSpan: 9 },
        ],
        ["Four", "Five"],
        // All of its columns belong to cells above it
        [{ text: "Six", colSpan: 2, rowSpan: 2 }],
        [],
      ],
      { ...AT, size: 5 },
    );

    expect(tagsOf(pdf)).toEqual([
      "Table",
      ...["  TR", "    TD One", "    TD", "    TD"],
      ...["  TR", "    TH Two", "    TD Three"],
      ...["  TR", "    TD Four", "    TD Five"],
      ...["  TR", "    TD Six"],
      "  TR",
    ]);

    const [, second, , fourth] = kidsOf(element(pdf, "Table"));

    expect(cellsOf(second, "ColSpan")).toEqual([2, null]);
    expect(cellsOf(second, "RowSpan")).toEqual([null, 4]);
    expect(cellsOf(fourth, "RowSpan")).toEqual([2]);
  });

  it("have what is drawn in a cell, and its links", () => {
    const { pdf, page } = newDocument();
    const link = { url: "https://example.com" };

    page.drawTable(
      [
        [
          { text: ["See ", { text: "this", link }] },
          {
            draw: cell => {
              cell.drawImage(IMAGE, { x: 0, y: 0, width: 9, alt: "A cat" });
              cell.drawText("Cat", { x: 0, y: 10 });
            },
          },
        ],
      ],
      { ...AT, lines: "none" },
    );

    // Once, although they were drawn before to know how high they are
    expect(tagsOf(pdf)).toEqual([
      "Table",
      "  TR",
      "    TD See ",
      "      Link this(shape) (Link)",
      "    TD",
      "      Figure (picture)",
      '      "Cat"',
    ]);
  });

  it("go on on the next page, where nobody hears the head again", () => {
    const { pdf, page } = newDocument();
    const options = { ...AT, width: 60, height: 60, head: [["Name"]], lines: "none" as const };
    let { rest } = page.drawTable([["One two three four five six seven"], ["End"]], options);

    while (rest) {
      ({ rest } = pdf.addPage({ size: SIZE }).drawTable(rest, options));
    }

    expect(tagsOf(pdf)).toEqual([
      "Table",
      "  TR",
      "    TH Name",
      "  TR",
      // One cell on three pages, each with the space behind its last word
      "    TD One two three  four five six  seven",
      "  TR",
      "    TD End",
    ]);
    expect(artifactsOf(pdf)).toEqual(["", "Name", "Name", "Name"]);
  });

  it("stay the same for a cell of several rows that goes on on the next page", () => {
    const { pdf, page } = newDocument();
    const options = { ...AT, size: 10, lineHeight: 1, padding: 0, height: 60 } as const;
    const table = page.drawTable(
      [
        [{ text: Array.from({ length: 9 }, (_, i) => `a${i}`).join("\n"), rowSpan: 8 }, "0"],
        ...Array.from({ length: 7 }, (_, i) => [`${i + 1}`]),
      ],
      { ...options, lines: "none" },
    );

    pdf.addPage({ size: SIZE }).drawTable(table.rest!, { ...options, lines: "none" });

    expect(tagsOf(pdf)).toEqual([
      "Table",
      "  TR",
      "    TD a0a1a2a3a4a5 a6a7a8",
      "    TD 0",
      ...Array.from({ length: 7 }, (_, i) => ["  TR", `    TD ${i + 1}`]).flat(),
    ]);
  });

  it("stay the same if there is a page without space in the middle of a row", () => {
    const { pdf, page } = newDocument();
    const options = { ...AT, size: 10, lineHeight: 1, padding: 0, lines: "none" } as const;
    let { rest } = page.drawTable([["a\nb\nc", "d"], ["e"]], {
      ...{ ...options, height: 25, splitRows: true },
    });

    for (const height of [5, 100]) {
      ({ rest } = pdf.addPage({ size: SIZE }).drawTable(rest!, { ...options, height }));
    }

    expect(tagsOf(pdf)).toEqual([
      "Table",
      ...["  TR", "    TD ab c", "    TD d"],
      ...["  TR", "    TD e", "    TD"],
    ]);
  });

  it("begin where the table does, if nothing of it fits before", () => {
    const { pdf, page } = newDocument();
    const { rest } = page.drawTable(rows, { ...AT, height: 5, head: [["Name", "Price"]] });

    expect(pdf.tags.dict.has("K")).toBe(false);

    pdf.addPage({ size: SIZE }).drawTable(rest!, { ...AT, head: [["Name", "Price"]] });

    expect(tagsOf(pdf).slice(0, 4)).toEqual(["Table", "  TR", "    TH Name", "    TH Price"]);
  });

  it("are in the tag that is given, or in that of the group", () => {
    const { pdf, page } = newDocument();

    page.drawGroup({ tag: "Table" }, group => {
      group.drawText("Prices", { ...AT, tag: "Caption" });
      group.drawTable([["Tea"]], { ...AT, lines: "none" });
    });
    page.drawTable([["Cake"]], { ...AT, tag: pdf.tags.add("Sect").add("Table"), lines: "none" });
    page.drawTable([["Only to have a place"]], { ...AT, tag: "Artifact", lines: "none" });
    pdf.createStamp(SIZE).drawTable([["Stamp"]], AT);

    expect(tagsOf(pdf)).toEqual([
      "Table",
      "  Caption Prices",
      "  TR",
      "    TD Tea",
      "Sect",
      "  Table",
      "    TR",
      "      TD Cake",
    ]);
    expect(artifactsOf(pdf)).toEqual(["Only to have a place"]);
  });

  it("are not there without autoTag, unless somebody says it", () => {
    const pdf = PdfDocument.load(newDocument().pdf.save(), { autoTag: false });
    const [page] = pdf.pages;

    page.drawTable([["a"]], AT);
    page.drawTable([["b"]], { ...AT, tag: "Table" });
    page.drawGroup({ tag: "Sect" }, group => group.drawTable([["c"]], AT));

    expect(tagsOf(pdf).filter(line => line.includes(" "))).toEqual([
      ...["  TR", "    TD b"],
      ...["  Table", "    TR", "      TD c"],
    ]);
    expect(artifactsOf(pdf)[0]).toContain("a");
  });
});

describe("Tags of annotations", () => {
  it("are there for links, with what they lead to", () => {
    const { pdf, page } = newDocument();
    const text = pdf.tags.add("P");
    const area = { ...AT, width: 50, height: 10 };

    page.drawText("See ", { ...AT, tag: text });

    const link = text.add("Link");

    page.drawText("this", { ...AT, tag: link });
    page.drawText(" or", { ...AT, tag: text });

    const first = page.annotations.addLink(area, { url: "https://example.com" }, { tag: link });
    const second = page.annotations.addLink(area, { page }, { tag: text, contents: "This page" });

    page.annotations.addLink(area, { page });

    expect(tagsOf(pdf)).toEqual([
      "P See ",
      "  Link this (Link)",
      '  " or"',
      "  Link (Link)",
      "Link (Link)",
    ]);
    expect(first.contents).toBe("https://example.com");
    expect(second.contents).toBe("This page");
    expect(page.dict.name("Tabs")).toBe("S");
  });

  it("are there for links in the middle of a text", () => {
    const { pdf, page } = newDocument();
    const link = { url: "https://example.com" };

    page.drawText(
      ["See ", { text: "our site", link }, " or ", { text: "this", link: { page } }],
      AT,
    );
    page.drawText("all", { ...AT, link, tag: "H1" });

    const [first, second] = page.annotations;

    expect(tagsOf(pdf)).toEqual([
      "P See ",
      "  Link our site(shape) (Link)",
      '  " or "',
      "  Link this(shape) (Link)",
      "H1",
      "  Link all(shape) (Link)",
    ]);
    // What screen readers say about it
    expect([first.contents, second.contents]).toEqual(["https://example.com", "this"]);
  });

  it("are one for a link that goes on in the next line", () => {
    const { pdf, page } = newDocument();
    const link = { url: "https://example.com" };

    page.drawText(["aa ", { text: "bb cc", link }, " dd"], { ...AT, width: 32 });

    expect(tagsOf(pdf)).toEqual(["P aa ", "  Link bb cc(shape)(shape) (Link) (Link)", '  " dd"']);
  });

  it("are in the order for reading if the text goes from right to left", () => {
    const { pdf, page } = newDocument();
    const font = Font.load(makeTrueType([{ width: 500 }, { chars: " אבגד", width: 500 }]));
    const link = { url: "https://example.com" };

    page.drawText(["אב ", { text: "גד", link }], { ...AT, font });

    // The first word is read first, but it is drawn last, because it is on the right
    expect(tagsOf(pdf).map(line => line.replace(/ +/g, " "))).toEqual([
      "P בא",
      " Link דג(shape) (Link)",
    ]);
  });

  it("are one for a link whose words look different", () => {
    const { pdf, page } = newDocument();
    const link = { page };

    page.drawText(
      ["See ", { text: "the ", link }, { text: "big", link: { page }, font: "Helvetica-Bold" }],
      { ...AT, linkStyle: false },
    );

    expect(tagsOf(pdf)).toEqual(["P See ", "  Link the big (Link)"]);
    expect([...page.annotations].map(({ contents }) => contents)).toEqual(["the big"]);
  });

  it("have their words in the order for reading if a link goes from right to left", () => {
    const { page } = newDocument();
    const [font, other] = ["אב ", "גד"].map(chars =>
      Font.load(makeTrueType([{ width: 500 }, { chars, width: 500 }])),
    );

    page.drawText("אב גד", { ...AT, font: [font, other], link: { page } });

    expect([...page.annotations].map(({ contents }) => contents)).toEqual(["אב גד"]);
  });

  it("are there for links of a stamp, on each page", () => {
    const { pdf, page } = newDocument();
    const stamp = pdf.createStamp({ width: 100, height: 20 });

    stamp.drawText("Our site", { x: 0, y: 0, link: { url: "https://example.com" } });
    page.drawStamp(stamp, AT);
    pdf.addPage({ size: SIZE }).drawStamp(stamp, AT);

    expect(tagsOf(pdf)).toEqual(["Link (Link)", "Link (Link)"]);
    expect([...page.annotations][0].contents).toBe("https://example.com");
  });

  it("are not there for a text whose link is wrong", () => {
    const { pdf, page } = newDocument();
    const link = { page: newDocument().page };

    expect(() => page.drawText(["See ", { text: "this", link }], AT)).toThrow("another document");
    expect(page.annotations.size).toBe(0);
    page.drawText("Go on", AT);
    expect(tagsOf(pdf)).toEqual(["P Go on"]);
  });

  it("are there for fields, but not for signatures that nobody can see", () => {
    const { pdf, page } = newDocument();
    const place = { page, ...AT, width: 50, height: 10 };
    const cell = pdf.tags.add("Table").add("TR").add("TD");

    pdf.form.addTextField("text", { ...place, tag: cell });
    pdf.form.addSignatureField("hidden", { page });
    pdf.form.addSignatureField("shown", { ...place, tag: pdf.tags.add("L").add("LI") });
    pdf.form.addRadioGroup("radio", {
      options: [
        { ...place, value: "a" },
        { ...place, value: "b" },
      ],
    });

    expect(tagsOf(pdf)).toEqual([
      "Table",
      "  TR",
      "    TD",
      "      Form (Widget)",
      "L",
      "  LI",
      "    LBody",
      "      Form (Widget)",
      "Form (Widget)",
      "Form (Widget)",
    ]);
    expect(() => pdf.form.addTextField("no", { ...place, tag: newDocument().pdf.tags })).toThrow(
      "another document",
    );
  });

  it("are checked before anything changes", () => {
    const { pdf, page } = newDocument();
    const options = { page, ...AT, width: 50, height: 10, tag: pdf.tags.add("Table") };

    expect(() => pdf.form.addTextField("name", options)).toThrow("and not links, fields or");
    expect(() => page.annotations.addNote({ ...options, contents: "Hi" })).toThrow('in "Table"');
    expect([...pdf.form]).toHaveLength(0);
    expect(page.dict.has("Annots")).toBe(false);
  });

  it("are there for comments", () => {
    const { pdf, page } = newDocument();
    const text = pdf.tags.add("P");

    page.drawText("Text", { ...AT, tag: text });
    page.annotations.addMarkup({ ...AT, ...SIZE }, { tag: text });
    page.annotations.addNote({ ...AT, contents: "Hi" });

    expect(tagsOf(pdf)).toEqual(["P Text", "  Annot (Highlight)", "Annot (Text)"]);
  });

  it("go when the annotation goes, but the cell of a table stays", () => {
    const { pdf, page } = newDocument();
    const place = { page, ...AT, width: 50, height: 10 };
    const row = pdf.tags.add("Table").add("TR");
    const text = pdf.tags.add("P");

    page.drawText("Text", { ...AT, tag: text });
    pdf.form.addTextField("text", { ...place, tag: row.add("TD") });

    const note = page.annotations.addNote({ ...AT, contents: "Hi", tag: text });

    // It has to work for what is written already, too
    expect(tagsOf(pdf)).toHaveLength(6);
    note.remove();
    pdf.form.textField("text").remove();

    expect(tagsOf(pdf)).toEqual(["Table", "  TR", "    TD", "P Text"]);
    expect(
      pdf.objects.trailer.dict("Root")!.dict("StructTreeRoot")!.dict("ParentTree")!.array("Nums"),
    ).toHaveLength(2);
  });

  it("change to those of a part of the page", () => {
    const { pdf, page } = newDocument();
    const place = { page, ...AT, width: 50, height: 10 };

    pdf.form.addTextField("name", {
      ...place,
      value: "Ann",
      label: "Name",
      tag: pdf.tags.add("P"),
    });
    pdf.form.addCheckbox("yes", { ...place, value: true });
    page.annotations.addTextBox("Box", AT);
    page.annotations.addNote({ ...AT, contents: "Hi" });
    page.annotations.addMarkup({ ...AT, ...SIZE });
    pdf.flatten();

    expect(tagsOf(pdf)).toEqual([
      "P",
      "  Form (picture)",
      "Form (picture)",
      "P (picture)",
      "Figure (picture)",
    ]);
    expect(artifactsOf(pdf)).toEqual(["(picture)"]);
    expect(element(pdf, "Figure").text("Alt")).toBe("Hi");
    expect(element(pdf, "Figure").dict("A")?.numbers("BBox")).toHaveLength(4);

    const [text, checkbox] = ["P", "Document"].map(type => {
      const [form] = element(pdf, type)
        .array("K")!
        .map(deref)
        .filter(kid => kid instanceof PdfDict && kid.name("S") === "Form");

      return (form as PdfDict).dict("A")!;
    });

    expect([text.name("Role"), text.text("Desc")]).toEqual(["tv", "Name"]);
    expect([checkbox.name("Role"), checkbox.name("checked")]).toEqual(["cb", "on"]);
  });
});

describe("Tags of pages", () => {
  it("go with their page", () => {
    const { pdf, page } = newDocument();
    const other = pdf.addPage({ size: SIZE });
    const text = pdf.tags.add("P");
    const table = pdf.tags.add("Table");

    for (const [i, on] of [page, other].entries()) {
      const row = table.add("TR");

      on.drawText(`Text ${i}`, { ...AT, tag: text });
      on.drawText(`Cell ${i}`, { ...AT, tag: row });
      row.add("TD");
      on.drawText(`More ${i}`, AT);
      on.annotations.addNote({ ...AT, contents: "Hi" });
    }

    pdf.removePage(page);

    expect(tagsOf(pdf)).toEqual([
      "P Text 1",
      "Table",
      "  TR",
      "    TD Cell 1",
      "    TD",
      "P More 1",
      "Annot (Text)",
    ]);
  });

  it("lose their numbers in another document, which has other tags for them", () => {
    const { pdf, page } = newDocument();
    const other = newDocument().pdf;

    page.drawGroup({ opacity: 0.5 }, group => group.drawText("Half", AT));
    other.addPagesFrom(pdf);

    const objects = saved(other).pages[1].dict.dict("Resources")!.dict("XObject")!;

    expect(objects.stream([...objects.keys()][0])!.dict.has("StructParents")).toBe(false);
  });

  it("come back if something is drawn for them again", () => {
    const { pdf, page } = newDocument();
    const cell = pdf.tags.add("Table").add("TR").add("TD");

    page.drawText("One", { ...AT, tag: cell });
    pdf.removePage(page);
    expect(tagsOf(pdf)).toEqual([]);

    pdf.addPage({ size: SIZE }).drawText("Two", { ...AT, tag: cell });

    expect(tagsOf(pdf)).toEqual(["Table", "  TR", "    TD Two"]);
  });
});

describe("Documents that were loaded", () => {
  const FONT = "/Resources<</Font<</F0<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>";

  /** A page with tags in two other ways: numbers in the resources, and elements without lists */
  const load = (page = "", mark = 4, options: LoadOptions = {}) =>
    PdfDocument.load(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Type/Catalog/Pages 2 0 R/MarkInfo<</Marked true>>/StructTreeRoot 5 0 R>>",
          3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/StructParents 3${FONT}/Properties<</M<</MCID ${mark}>>>>>>${page}>>`,
          4: streamSource("/P/M BDC BT /F0 9 Tf (Old) Tj ET EMC"),
          5: "<</Type/StructTreeRoot/K 6 0 R/ParentTree<</Kids[7 0 R 7 0 R]>>>>",
          6: "<</S/Document/P 5 0 R/K 8 0 R>>",
          7: "<</Nums[3[null null null null 8 0 R]]>>",
          8: "<</S/P/P 6 0 R/Pg 3 0 R/K 4>>",
        },
      }),
      options,
    );

  it("get tags for what is drawn if they have tags, with numbers that are free", () => {
    const pdf = load();

    pdf.pages[0].drawText("New", { ...AT, tag: "H1" });
    pdf.pages[0].drawText("More", { ...AT, tag: pdf.tags.add("P") });

    for (const incremental of [true, false]) {
      const { pages, catalog } = PdfDocument.load(pdf.save({ incremental }));
      const root = catalog.dict("StructTreeRoot")!;
      const parents = root.dict("ParentTree")!.array("Nums")!;
      const kids = root.dict("K")!.array("K")!.map(deref);

      expect(pdf.tagged).toBe(true);
      expect(partsOf(pages[0]).get(5)).toBe("New");
      expect(partsOf(pages[0]).get(6)).toBe("More");
      expect(parents).toHaveLength(2);
      expect((deref(parents[1]) as PdfValue[]).slice(4).map(deref)).toEqual(kids);
    }
  });

  it("keep the numbers of pages if they do not say which one is free", () => {
    const pdf = load();

    // The page has the number 3 in the tree, which the fourth one would get by counting
    for (let i = 0; i < 4; i++) {
      pdf.pages[0].annotations.addNote({ ...AT, contents: "Hi" });
    }

    expect(tagsOf(pdf)).toEqual(["P Old", ...Array.from({ length: 4 }, () => "Annot (Text)")]);
  });

  it("do not make a list for numbers that are much too high", () => {
    const pdf = load("", 20_000_000);

    pdf.pages[0].drawText("New", { ...AT, tag: "H1" });

    // With a hundred times as many, this took all memory
    expect(partsOf(saved(pdf).pages[0]).get(5)).toBe("New");
  });

  it("only get tags that someone asks for with autoTag: false", () => {
    const pdf = load("", 4, { autoTag: false });
    const [page] = pdf.pages;

    page.drawText("Paid", AT);
    page.annotations.addNote({ ...AT, contents: "Hi" });
    page.drawGroup({ y: 10 }, group => {
      group.drawText("Draft", AT);
      group.drawText("New", { ...AT, tag: "H1" });
      group.drawImage(IMAGE, { ...AT, alt: "A cat" });
    });

    expect(tagsOf(pdf)).toEqual(["P Old", "H1 New", "Figure (picture)"]);
    expect(artifactsOf(pdf)).toEqual(["PaidDraft"]);
    expect(pdf.tagged).toBe(true);
  });

  it("keep the words for their parts when a page is drawn on another one", () => {
    // They were lost together with the number, and with them what the letters stand for
    const pdf = load();

    pdf.pages[0].dict.set(
      "Contents",
      new PdfStream(
        new PdfDict(),
        bytesOf("/Span<</MCID 0/ActualText(Real)>>BDC BT /F0 9 Tf 10 50 Td (Fake) Tj ET EMC"),
      ),
    );
    pdf.addPage({ size: SIZE }).drawPage(pdf.pages[0], { x: 0, y: 0, alt: "The first page" });

    expect(saved(pdf).pages[1].readText().text).toBe("Real");
  });

  it("can have any number of elements in each other", () => {
    // Removing a page used all of the stack
    const count = 20_000;
    const chain = Array.from({ length: count }, (_, i) => [
      10 + i,
      `<</S/Div/P ${i > 0 ? 9 + i : 6} 0 R/K ${i < count - 1 ? `${11 + i} 0 R` : "0/Pg 3 0 R"}>>`,
    ]);
    const pdf = PdfDocument.load(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Type/Catalog/Pages 2 0 R/MarkInfo<</Marked true>>/StructTreeRoot 5 0 R>>",
          5: "<</Type/StructTreeRoot/K 6 0 R>>",
          6: "<</S/Document/P 5 0 R/K 10 0 R>>",
          ...Object.fromEntries(chain),
        },
      }),
    );

    pdf.addPage({ size: SIZE }).drawText("New", AT);
    pdf.removePage(pdf.pages[0]);

    expect(tagsOf(pdf)).toEqual(["P New"]);
  });

  it("change nothing in the file if nothing is drawn", () => {
    const pdf = load();

    expect(pdf.tags.name).toBeUndefined();
    expect(pdf.objects.changes().size).toBe(0);
  });

  it("keep the tag of a comment that cannot become a part of the page", () => {
    // It lost its tag before anyone looked if the file says how it looks
    const { pdf, page } = newDocument();
    const note = page.annotations.addNote({ ...AT, contents: "Hi" });

    note.dict.delete("AP");
    pdf.flatten();

    expect(tagsOf(pdf)).toEqual(["Annot (Text)"]);
  });

  it("have no tags if they do not say that everything has one", () => {
    const pdf = load();

    pdf.catalog.set("MarkInfo", undefined);
    pdf.pages[0].drawText("New", AT);

    expect(pdf.tagged).toBe(false);
    expect(textOf(pageContent(saved(pdf).pages[0].dict))).not.toContain("BDC\nq");
  });
});
