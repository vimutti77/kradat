import { makeJpeg, makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { readFont } from "../fonts/read-font";
import { readContent } from "../graphics/read-content";
import { decodeStream } from "../syntax/filters";
import { deref, PdfDict, PdfName, PdfStream, PdfString, type PdfValue } from "../syntax/values";
import { PdfDocument } from "./document";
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

    for (const kid of element.array("K") ?? []) {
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

  const [document] = root.array("K") ?? [];

  visit(deref(document) as PdfDict, 0);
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

    page.drawText("Title", { ...AT, tag: "h1" });
    page.drawText("Text", AT);
    page.background.drawText("Behind", { ...AT, tag: "blockquote" });
    page.drawText("7", { ...AT, tag: "artifact" });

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

  it("are in each other as the groups are", () => {
    const { pdf, page } = newDocument();

    page.drawGroup({ tag: "ul" }, list => {
      list.drawText("One", AT);
      list.drawGroup({ tag: "li" }, item => {
        item.drawText("•", { ...AT, tag: "label" });
        item.drawText("Two", AT);
        item.drawText(" and more", AT);
      });
    });
    page.drawGroup({ tag: "table" }, table => {
      table.drawText("Prices", { ...AT, tag: "caption" });
      table.drawGroup({ tag: "tr" }, row => {
        row.drawRectangle({ ...AT, ...SIZE });
        row.drawText("Tea", { ...AT, tag: { name: "th", scope: "row" } });
        row.drawText("2.50", AT);
        row.drawText("", { ...AT, tag: { name: "td", colSpan: 2 } });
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

    page.drawText("Bonjour", { ...AT, tag: { name: "p", language: "fr" } });

    expect(element(pdf, "P").text("Lang")).toBe("fr");
  });

  it("go on where their tag is used again, also on another page", () => {
    const { pdf, page } = newDocument();
    const title = pdf.tags.add("h1");
    const text = pdf.tags.add("p");

    page.drawText("One", { ...AT, tag: text });
    pdf.addPage({ size: SIZE }).drawText("Two", { ...AT, tag: text });
    page.drawText("Title", { ...AT, tag: title });
    page.drawText("Three", { ...AT, tag: pdf.tags.add("section") });

    expect(tagsOf(pdf)).toEqual(["H1 Title", "P One Two", "Sect", "  P Three"]);
  });

  it("have numbers that differ on the whole page, also in groups that are objects", () => {
    // PDF.js takes the numbers in an object for those of the page
    const { pdf, page } = newDocument();

    page.drawText("Before", AT);
    page.drawGroup({ opacity: 0.5, tag: "section" }, group => {
      group.drawText("Half", { ...AT, tag: "h1" });
      group.drawGroup({ opacity: 0.5 }, inner => inner.drawText("Less", AT));
    });
    page.drawGroup({ opacity: 0.1, tag: "artifact" }, group =>
      group.drawText("Draft", { ...AT, tag: "h1" }),
    );
    page.drawText("After", AT);

    expect(tagsOf(pdf)).toEqual(["P Before", "Sect", "  H1 Half", "  P Less", "P After"]);
    expect([...partsOf(saved(pdf).pages[0]).keys()]).toEqual([0, 1, 2, "artifact", 3]);
  });

  it("are not there for a group that failed, and was not drawn", () => {
    const { pdf, page } = newDocument();
    const text = pdf.tags.add("p");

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

    stamp.drawText("Logo", { x: 0, y: 0, tag: "h1" });
    page.drawStamp(stamp, { ...AT, alt: "Our logo" });
    page.drawStamp(stamp, AT);
    page.drawText("One", AT);

    const other = pdf.addPage({ size: SIZE });

    other.drawPage(page, { ...AT, width: 50, alt: "The first page" });

    expect(tagsOf(pdf)).toEqual(["Figure (picture)", "P One", "Figure (picture)"]);

    // The numbers would lead to the tags of the page that it is on
    const [drawn] = saved(pdf).pages[1].dict.dict("Resources")!.dict("XObject")!.keys();
    const object = saved(pdf).pages[1].dict.dict("Resources")!.dict("XObject")!.stream(drawn)!;

    expect(textOf(decodeStream(object).data)).toContain("BMC");
    expect(textOf(decodeStream(object).data)).not.toContain("MCID");
  });

  it("only go where they make sense", () => {
    const { pdf, page } = newDocument();
    const { tags } = pdf;

    expect(() => tags.add("td")).toThrow('The tag "td" has to be in "tr"');
    expect(() => tags.add("table").add("p")).toThrow('The tag "p" cannot be directly in "table"');
    expect(() => tags.add("table").add("ul")).toThrow('"ul" cannot be directly in "table"');
    expect(() => tags.add("title" as "h1")).toThrow('There is no tag "title"');
    expect(() => page.drawText("One", { ...AT, tag: newDocument().pdf.tags.add("p") })).toThrow(
      "another document",
    );
  });

  it("are only in documents that have them", () => {
    const pdf = PdfDocument.create();

    pdf.addPage({ size: SIZE }).drawText("One", { ...AT, tag: "h1", alt: "1" });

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

describe("Tags of annotations", () => {
  it("are there for links, with what they lead to", () => {
    const { pdf, page } = newDocument();
    const text = pdf.tags.add("p");
    const area = { ...AT, width: 50, height: 10 };

    page.drawText("See ", { ...AT, tag: text });

    const link = text.add("a");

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

  it("are there for fields, but not for signatures that nobody can see", () => {
    const { pdf, page } = newDocument();
    const place = { page, ...AT, width: 50, height: 10 };
    const cell = pdf.tags.add("table").add("tr").add("td");

    pdf.form.addTextField("text", { ...place, tag: cell });
    pdf.form.addSignatureField("hidden", { page });
    pdf.form.addSignatureField("shown", { ...place, tag: pdf.tags.add("ul").add("li") });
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

  it("are there for comments", () => {
    const { pdf, page } = newDocument();
    const text = pdf.tags.add("p");

    page.drawText("Text", { ...AT, tag: text });
    page.annotations.addMarkup({ ...AT, ...SIZE }, { tag: text });
    page.annotations.addNote({ ...AT, contents: "Hi" });

    expect(tagsOf(pdf)).toEqual(["P Text", "  Annot (Highlight)", "Annot (Text)"]);
  });

  it("go when the annotation goes, but the cell of a table stays", () => {
    const { pdf, page } = newDocument();
    const place = { page, ...AT, width: 50, height: 10 };
    const row = pdf.tags.add("table").add("tr");
    const text = pdf.tags.add("p");

    page.drawText("Text", { ...AT, tag: text });
    pdf.form.addTextField("text", { ...place, tag: row.add("td") });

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
      tag: pdf.tags.add("p"),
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
    const text = pdf.tags.add("p");
    const table = pdf.tags.add("table");

    for (const [i, on] of [page, other].entries()) {
      const row = table.add("tr");

      on.drawText(`Text ${i}`, { ...AT, tag: text });
      on.drawText(`Cell ${i}`, { ...AT, tag: row });
      row.add("td");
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

  it("come back if something is drawn for them again", () => {
    const { pdf, page } = newDocument();
    const cell = pdf.tags.add("table").add("tr").add("td");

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
  const load = (page = "", mark = 4) =>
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
    );

  it("get tags for what is drawn if they have tags, with numbers that are free", () => {
    const pdf = load();

    pdf.pages[0].drawText("New", { ...AT, tag: "h1" });
    pdf.pages[0].drawText("More", { ...AT, tag: pdf.tags.add("p") });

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

  it("do not make a list for numbers that are much too high", () => {
    const pdf = load("", 20_000_000);

    pdf.pages[0].drawText("New", { ...AT, tag: "h1" });

    // With a hundred times as many, this took all memory
    expect(partsOf(saved(pdf).pages[0]).get(5)).toBe("New");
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
