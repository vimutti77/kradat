import {
  bytesOf,
  countCalls,
  makeJpeg,
  makePdf,
  makeTrueType,
  ONE_PAGE,
  streamSource,
  textOf,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import {
  addFileAnnotation,
  addMarkup,
  addNote,
  addReply,
  addTextBoxAnnotation,
} from "../annotations/add-comments";
import { addLink } from "../annotations/add-link";
import { getAnnotations, removeAnnotation } from "../annotations/annotation";
import { loadFont } from "../fonts/font";
import { readFont } from "../fonts/read-font";
import { addCheckbox, addRadioGroup, addSignatureField, addTextField } from "../forms/add-field";
import { getFields, getTextField } from "../forms/get-fields";
import { removeField } from "../forms/remove-field";
import { drawGroup } from "../graphics/draw-group";
import { drawImage, drawStamp } from "../graphics/draw-image";
import { drawEllipse, drawLine, drawPath, drawRectangle } from "../graphics/draw-shapes";
import { drawText } from "../graphics/draw-text";
import type { Pattern } from "../graphics/pattern";
import { readContent } from "../graphics/read-content";
import { createStamp } from "../graphics/stamp";
import { drawTable } from "../graphics/table";
import { addTag, TagTree } from "../graphics/tags";
import type { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import {
  deref,
  PdfDict,
  PdfName,
  PdfStream,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import { extractText, findText } from "../text/extract-text";
import { addPagesFrom } from "./add-pages-from";
import { addBookmark } from "./bookmarks";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { drawPage } from "./draw-page";
import { flattenPdf } from "./flatten";
import { loadPdf, type LoadPdfOptions } from "./load";
import { extractPages, mergePdfs } from "./merge";
import type { PdfPage } from "./page";
import { pageContent } from "./page-content";
import { addPage, movePage, removePage } from "./pages";
import { redact } from "./redact";
import { savePdf } from "./save";
import { updatePdf } from "./update-pdf";

const IMAGE = makeJpeg({ width: 30, height: 20, components: 3 });
const SIZE = { width: 200, height: 100 };
const AT = { x: 10, y: 20 };

function newDocument(): { pdf: PdfDocument; page: PdfPage } {
  const pdf = createPdf({ tagged: true });

  return { pdf, page: addPage(pdf, { size: SIZE }) };
}

const saved = (pdf: PdfDocument) => loadPdf(savePdf(pdf));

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
 *
 * @param tagged Where the pages with tags are, if not all have some
 */
function tagsOf(pdf: PdfDocument, tagged = [...pdf.pages.keys()]): string[] {
  const { pages, catalog } = saved(pdf);
  const root = catalog.dict("StructTreeRoot")!;
  const parts = new Map(tagged.map(i => [pages[i].dict, partsOf(pages[i])]));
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

  for (const top of kidsOf(root).map(deref)) {
    expect((top as PdfDict).dict("P")).toBe(root);
    visit(top as PdfDict, 0);
  }

  // Everything is in a document, but not in all files of other programs
  return lines[0] === "Document" && kidsOf(root).length === 1
    ? lines.slice(1).map(line => line.slice(2))
    : lines;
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

    drawText(page, { text: "Title", ...AT }, { tag: "H1" });
    drawText(page, { text: "Text", ...AT });
    drawText(page.background, { text: "Behind", ...AT }, { tag: "BlockQuote" });
    drawText(page, { text: "7", ...AT }, { tag: "Artifact" });

    expect(tagsOf(pdf)).toEqual(["H1 Title", "P Text", "BlockQuote", "  P Behind"]);
    expect(artifactsOf(pdf)).toEqual(["7"]);
  });

  it("leave out decoration", () => {
    const { pdf, page } = newDocument();

    drawImage(page, { image: IMAGE, ...AT }, { width: 30, alt: "A cat" });
    drawImage(page, { image: IMAGE, ...AT }, { alt: "" });
    drawRectangle(page, { ...AT, ...SIZE });
    drawEllipse(page, { ...AT, radius: 5 }, { alt: "A dot" });

    expect(tagsOf(pdf)).toEqual(["Figure (picture)", "Figure (shape)"]);
    expect(element(pdf, "Figure").text("Alt")).toBe("A cat");
    expect(artifactsOf(pdf)).toEqual(["(picture)(shape)"]);
  });

  it("make one picture of a group with a text for it, and say where it is", () => {
    const { pdf, page } = newDocument();

    drawGroup(page, { x: 10, y: 10, scale: 2, alt: "A chart" }, chart => {
      drawRectangle(chart, { x: 0, y: 5, width: 10, height: 15 });
      drawPath(chart, "M 0 0 H 5", { x: 20, y: 20, scale: 2, stroke: "#000", strokeWidth: 2 });
      drawText(chart, { text: "1", x: 0, y: 20 }, { fontSize: 5 });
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
      pattern: canvas => drawText(canvas, { text: "pattern", x: 0, y: 0 }, { tag: "H1" }),
    };

    drawGroup(
      page,
      { mask: mask => drawText(mask, { text: "mask", ...AT }, { tag: "H1" }) },
      group => {
        drawRectangle(group, area, { fill: letters, alt: "Letters" });
        drawText(group, { text: "Text", ...AT });
      },
    );
    drawGroup(page, { opacity: 0.5, tag: "Div" }, group =>
      drawText(group, { text: "Pale", ...AT }),
    );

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

    drawGroup(page, { tag: "L" }, list => {
      drawText(list, { text: "One", ...AT });
      drawGroup(list, { tag: "LI" }, item => {
        drawText(item, { text: "•", ...AT }, { tag: "Lbl" });
        drawText(item, { text: "Two", ...AT });
        drawText(item, { text: " and more", ...AT });
      });
    });
    drawGroup(page, { tag: "Table" }, table => {
      drawText(table, { text: "Prices", ...AT }, { tag: "Caption" });
      drawGroup(table, { tag: "TR" }, row => {
        drawRectangle(row, { ...AT, ...SIZE });
        drawText(row, { text: "Tea", ...AT }, { tag: { name: "TH", scope: "Row" } });
        drawText(row, { text: "2.50", ...AT });
        drawText(row, { text: "", ...AT }, { tag: { name: "TD", colSpan: 2 } });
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

    drawText(page, { text: "Bonjour", ...AT }, { tag: { name: "P", language: "fr" } });

    expect(element(pdf, "P").text("Lang")).toBe("fr");
  });

  it("go on where their tag is used again, also on another page", () => {
    const { pdf, page } = newDocument();
    const title = addTag(pdf.tags, "H1");
    const text = addTag(pdf.tags, "P");

    drawText(page, { text: "One", ...AT }, { tag: text });
    drawText(addPage(pdf, { size: SIZE }), { text: "Two", ...AT }, { tag: text });
    drawText(page, { text: "Title", ...AT }, { tag: title });
    drawText(page, { text: "Three", ...AT }, { tag: addTag(pdf.tags, "Sect") });

    expect(tagsOf(pdf)).toEqual(["H1 Title", "P One Two", "Sect", "  P Three"]);
  });

  it("have numbers that differ on the whole page, also in groups that are objects", () => {
    // PDF.js takes the numbers in an object for those of the page
    const { pdf, page } = newDocument();

    drawText(page, { text: "Before", ...AT });
    drawGroup(page, { opacity: 0.5, tag: "Sect" }, group => {
      drawText(group, { text: "Half", ...AT }, { tag: "H1" });
      drawGroup(group, { opacity: 0.5 }, inner => drawText(inner, { text: "Less", ...AT }));
    });
    drawGroup(page, { opacity: 0.1, tag: "Artifact" }, group =>
      drawText(group, { text: "Draft", ...AT }, { tag: "H1" }),
    );
    drawText(page, { text: "After", ...AT });

    expect(tagsOf(pdf)).toEqual(["P Before", "Sect", "  H1 Half", "  P Less", "P After"]);
    expect([...partsOf(saved(pdf).pages[0]).keys()]).toEqual([0, 1, 2, "artifact", 3]);
  });

  it("are not there for a group that failed, and was not drawn", () => {
    const { pdf, page } = newDocument();
    const text = addTag(pdf.tags, "P");

    expect(() =>
      drawGroup(page, { opacity: 0.5 }, group => {
        drawGroup(group, { opacity: 0.5 }, inner =>
          drawText(inner, { text: "One", ...AT }, { tag: text }),
        );
        drawText(group, { text: "Two", ...AT }, { tag: text });
        throw new Error("No");
      }),
    ).toThrow("No");
    drawText(page, { text: "Three", ...AT }, { tag: text });

    expect(tagsOf(pdf)).toEqual(["P Three"]);
  });

  it("belong to stamps and pages as a whole", () => {
    const { pdf, page } = newDocument();
    const stamp = createStamp(pdf, { width: 20, height: 20 });

    drawText(stamp, { text: "Logo", x: 0, y: 0 }, { tag: "H1" });
    drawStamp(page, { stamp, ...AT }, { alt: "Our logo" });
    drawStamp(page, { stamp, ...AT }, { alt: "" });
    drawText(page, { text: "One", ...AT });

    const other = addPage(pdf, { size: SIZE });

    drawPage(other, { page, ...AT }, { width: 50, alt: "The first page" });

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

    drawGroup(page, { opacity: 0.5 }, group => {
      drawGroup(group, { opacity: 0.5 }, inner => drawText(inner, { text: "Half", ...AT }));
    });
    drawGroup(page, { opacity: 0.5 }, group =>
      drawText(group, { text: "7", ...AT }, { tag: "Artifact" }),
    );

    for (const target of [pdf, other.pdf]) {
      const on = addPage(target, { size: SIZE });

      drawText(on, { text: "One", ...AT });
      drawPage(on, { page, ...AT }, { width: 50, alt: "The first page" });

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

    expect(() => addTag(tags, "TD")).toThrow('The tag "TD" has to be in "TR"');
    expect(() => addTag(tags, "LI")).toThrow('The tag "LI" has to be in "L"');
    expect(() => addTag(addTag(tags, "Table"), "P")).toThrow(
      'Only "Caption", "THead", "TBody", "TFoot" or "TR" can be directly in "Table", and not the tag "P"',
    );
    expect(() => addTag(tags, "title" as "H1")).toThrow('There is no tag "title"');
    expect(() => addTag(addTag(addTag(tags, "Table"), "TR"), { name: "TD", colSpan: 0 })).toThrow(
      "0 columns",
    );
    expect(() => addTag(addTag(addTag(tags, "Table"), "TR"), { name: "TH", rowSpan: 1.5 })).toThrow(
      "1.5",
    );
    expect(() =>
      drawText(page, { text: "One", ...AT }, { tag: addTag(newDocument().pdf.tags, "P") }),
    ).toThrow("another document");
  });

  it("stay in the wrong place if onError goes on", () => {
    const errors: PdfError[] = [];
    const pdf = createPdf({ tagged: true, onError: error => errors.push(error) });
    const page = addPage(pdf, { size: SIZE });

    drawText(page, { text: "Cell", ...AT }, { tag: "TD" });
    drawGroup(page, { tag: "Table" }, table => drawText(table, { text: "Text", ...AT }));
    addNote(page, { ...AT, contents: "Hi" }, { tag: addTag(pdf.tags, "Table") });

    expect(tagsOf(pdf)).toEqual(["TD Cell", "Table", "  P Text", "Table", "  Annot (Text)"]);
    expect(errors.map(({ code }) => code)).toEqual(["tags", "tags", "tags"]);
  });

  it("show that a picture has no words", () => {
    const { pdf, page } = newDocument();
    const stamp = createStamp(pdf, { width: 20, height: 20 });
    const row = addTag(addTag(pdf.tags, "Table"), "TR");

    // They were decoration, so nobody could find out that somebody forgot the words
    drawImage(page, { image: IMAGE, ...AT });
    drawStamp(page, { stamp, ...AT });
    drawGroup(page, { tag: "P" }, group => drawImage(group, { image: IMAGE, ...AT }));
    drawGroup(page, { tag: row }, group => drawImage(group, { image: IMAGE, ...AT }));

    expect(tagsOf(pdf)).toEqual([
      ...["Table", "  TR", "    TD", "      Figure (picture)"],
      ...["Figure (picture)", "Figure (picture)", "P", "  Figure (picture)"],
    ]);
    expect(element(pdf, "Figure").has("Alt")).toBe(false);
  });

  it("are one for pictures in a picture", () => {
    const { pdf, page } = newDocument();

    drawGroup(page, { alt: "A house" }, house => {
      drawImage(house, { image: IMAGE, ...AT });
      drawGroup(house, { opacity: 0.5 }, group => drawImage(group, { image: IMAGE, ...AT }));
    });
    drawGroup(page, { tag: "Artifact" }, group => drawImage(group, { image: IMAGE, ...AT }));

    expect(tagsOf(pdf)).toEqual(["Figure (picture) (picture)"]);
  });

  it("are found for a picture in damaged files where a tag is in itself", () => {
    const { pdf, page } = newDocument();
    const tag = addTag(pdf.tags, "Div");

    tag.dict.set("P", tag.ref);
    drawGroup(page, { tag }, group => drawImage(group, { image: IMAGE, ...AT }));

    expect(tag.dict.array("K")).toHaveLength(1);
  });

  it("are as nobody gave them if there are none with their name", () => {
    const errors: PdfError[] = [];
    const pdf = createPdf({ tagged: true, onError: error => errors.push(error) });
    const page = addPage(pdf, { size: SIZE });

    // These stopped the program, also in production
    drawText(page, { text: "Title", ...AT }, { tag: "title" as "H1" });
    drawText(page, { text: "Text", ...AT }, { tag: { name: "H7" as "H1" } });
    drawImage(page, { image: IMAGE, ...AT }, { tag: "img" as "Figure", alt: "A cat" });
    drawRectangle(page, { ...AT, ...SIZE }, { tag: "line" as "Figure" });
    drawTable(page, { rows: [["Cell"]], ...AT }, { tag: "table" as "Table" });
    expect(addTag(pdf.tags, "toString" as "H1")).toBe(pdf.tags);

    expect(tagsOf(pdf)).toEqual([
      ...["P Title", "P Text", "Figure (picture)"],
      ...["Table", "  TR", "    TD Cell"],
    ]);
    expect(errors.map(({ code, message }) => `${code}: ${message}`)).toEqual(
      ["title", "H7", "img", "line", "table", "toString"].map(
        name => `invalid-use: There is no tag "${name}"`,
      ),
    );
  });

  it("have the usual values instead of wrong ones", () => {
    const errors: string[] = [];
    const pdf = createPdf({ tagged: true, onError: ({ message }) => errors.push(message) });
    const row = addTag(addTag(pdf.tags, "Table"), "TR");
    const cell = addTag(row, { name: "TH", colSpan: 0, rowSpan: NaN, scope: "row" as "Row" });
    const list = addTag(pdf.tags, { name: "L", numbering: "decimal" as "Decimal" });

    expect(addTag(row, { name: "TD", colSpan: 1.5 }).dict.has("A")).toBe(false);
    expect(cell.dict.dict("A")?.name("Scope")).toBe("Column");
    expect(cell.dict.dict("A")?.has("ColSpan")).toBe(false);
    expect(cell.dict.dict("A")?.has("RowSpan")).toBe(false);
    expect(list.dict.dict("A")?.name("ListNumbering")).toBe("Disc");
    expect(errors).toEqual([
      "A cell cannot span 0 columns",
      "A cell cannot span NaN rows",
      'The scope of a cell cannot be "row", only "Column", "Row", "Both"',
      'The numbering of a list cannot be "decimal", only "None", "Disc", "Circle", "Square", "Decimal", "UpperRoman", "LowerRoman", "UpperAlpha", "LowerAlpha"',
      "A cell cannot span 1.5 columns",
    ]);
  });

  it("get an item or a cell of their own in a list or a row", () => {
    const { pdf, page } = newDocument();
    const place = { page, ...AT, width: 50, height: 10 };
    const row = addTag(addTag(pdf.tags, "Table"), "TR");
    const list = addTag(pdf.tags, "L");

    // Only text got one, and all others were an error
    drawImage(page, { image: IMAGE, ...AT }, { alt: "A cat", tag: addTag(row, "Figure") });
    addTextField(pdf, { name: "name", ...place }, { tag: row });
    drawGroup(page, { tag: list }, group => {
      drawImage(group, { image: IMAGE, ...AT }, { alt: "A dog" });
      drawText(group, { text: "Text", ...AT }, { tag: "P" });
    });
    addTag(list, "L");
    addLink(page, { area: { ...AT, ...SIZE }, target: { page } }, { tag: list });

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
    const item = addTag(addTag(pdf.tags, { name: "L", numbering: "Decimal" }), "LI");

    drawText(page, { text: "1.", ...AT }, { tag: addTag(item, "Lbl") });
    drawText(
      page,
      { text: "One", ...AT },
      { tag: addTag(item, { name: "LBody", language: "en" }) },
    );
    drawText(page, { text: " more", ...AT }, { tag: item });

    expect(tagsOf(pdf)).toEqual(["L", "  LI", "    Lbl 1.", "    LBody One  more"]);
    expect(element(pdf, "L").dict("A")?.name("ListNumbering")).toBe("Decimal");
    expect(element(pdf, "LBody").text("Lang")).toBe("en");
  });

  it("lead to the pages from a table of contents", () => {
    const { pdf, page } = newDocument();

    drawGroup(page, { tag: "TOC" }, contents => {
      drawText(contents, { text: "Contents", ...AT }, { tag: "Caption" });
      drawGroup(contents, { tag: "TOCI" }, item => {
        drawText(item, { text: "1", ...AT }, { tag: "Lbl" });
        drawText(item, { text: [{ text: "Prices", link: { page } }], ...AT });
        drawLine(item, { from: AT, to: { x: 90, y: 20 } }, { dash: [1, 2] });
        drawText(item, { text: "7", ...AT });
        drawGroup(item, { tag: "TOC" }, below => drawText(below, { text: "Taxes 8", ...AT }));
      });
      drawText(contents, { text: "Rules 9", ...AT });
      drawImage(contents, { image: IMAGE, ...AT }, { alt: "A cat" });
    });
    addTag(addTag(addTag(addTag(pdf.tags, "TOC"), "TOC"), "TOCI"), "P");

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
    expect(() => addTag(pdf.tags, "TOCI")).toThrow('The tag "TOCI" has to be in "TOC"');
  });

  it("have a name if they are notes, for what leads to them", () => {
    const { pdf, page } = newDocument();
    const other = addPage(pdf, { size: SIZE });
    const text = addTag(pdf.tags, "P");
    const namesOf = (document: PdfDocument) =>
      document.catalog
        .dict("StructTreeRoot")
        ?.dict("IDTree")
        ?.array("Names")
        ?.map(item =>
          item instanceof PdfString ? item.text : (deref(item) as PdfDict).text("ID"),
        );

    drawText(page, { text: "120 baht", ...AT }, { tag: text });
    drawText(page, { text: "1", ...AT }, { tag: addTag(text, "Reference") });
    drawGroup(page, { tag: addTag(text, "Note") }, note => {
      drawText(note, { text: "1", ...AT }, { tag: "Lbl" });
      drawText(note, { text: "With tax", ...AT });
    });

    const last = addTag(pdf.tags, "Note");

    drawText(other, { text: "2 Without tax", ...AT }, { tag: last });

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

    removePage(pdf, other);
    expect(namesOf(saved(pdf))).toEqual(names.slice(0, 2));
    drawText(page, { text: "2 Without tax", ...AT }, { tag: last });
    expect(namesOf(saved(pdf))).toEqual(names);
  });

  it("have a name that no other tag of the file has", () => {
    const { pdf } = newDocument();
    const { dict, ref } = addTag(pdf.tags, "P");
    const taken = Array.from({ length: 60 }, (_, i) => `Note-${i}`);
    const Names = taken.flatMap(name => [PdfString.ofText(name), ref]);

    dict.dict("P")!.dict("P")!.set("IDTree", new PdfDict({ Names }));

    const { tags } = saved(pdf);
    const names = Array.from({ length: 9 }, () => addTag(tags, "Note").dict.text("ID"));

    expect(new Set([...taken, ...names]).size).toBe(69);
  });

  it("are not there for pictures with an empty text, as in HTML", () => {
    const { pdf, page } = newDocument();

    drawImage(page, { image: IMAGE, ...AT }, { alt: "" });
    drawGroup(page, { alt: "" }, group => drawText(group, { text: "Draft", ...AT }));

    expect(tagsOf(pdf)).toEqual([]);
    expect(artifactsOf(pdf)).toEqual(["(picture)Draft"]);
  });

  it("do not say where a picture is if it is on several pages", () => {
    const { pdf, page } = newDocument();
    const tag = addTag(pdf.tags, "Figure");

    // Back on the first page, it was only where its last part is
    for (const on of [page, addPage(pdf, { size: SIZE }), page]) {
      drawRectangle(on, { ...AT, width: 10, height: 10 }, { tag, alt: "A chart" });
    }

    expect(element(pdf, "Figure").has("A")).toBe(false);
  });

  it("are only what someone asks for with autoTag: false", () => {
    const pdf = createPdf({ tagged: true, autoTag: false });
    const page = addPage(pdf, { size: SIZE });

    drawText(page, { text: "Title", ...AT }, { tag: "H1" });
    drawText(page, { text: "Draft", ...AT });

    expect(tagsOf(pdf)).toEqual(["H1 Title"]);
    expect(artifactsOf(pdf)).toEqual(["Draft"]);
  });

  it("are only in documents that have them", () => {
    const pdf = createPdf();

    drawText(addPage(pdf, { size: SIZE }), { text: "One", ...AT }, { tag: "H1", alt: "1" });

    expect(pdf.tagged).toBe(false);
    expect(textOf(pageContent(saved(pdf).pages[0].dict))).not.toContain("BDC");
    expect(() => pdf.tags).toThrow("createPdf({ tagged: true })");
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

    drawTable(page, { rows, ...AT }, { head: [["", "Price"]], columns, stripe: "#ccc" });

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

    drawTable(
      page,
      {
        rows: [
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
        ...AT,
      },
      { fontSize: 5 },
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

    drawTable(
      page,
      {
        rows: [
          [
            { text: ["See ", { text: "this", link }] },
            {
              draw: cell => {
                drawImage(cell, { image: IMAGE, x: 0, y: 0 }, { width: 9, alt: "A cat" });
                drawText(cell, { text: "Cat", x: 0, y: 10 });
              },
            },
          ],
        ],
        ...AT,
      },
      { lines: false },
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
    const options = { width: 60, height: 60, head: [["Name"]], lines: false as const };
    let { rest } = drawTable(
      page,
      { rows: [["One two three four five six seven"], ["End"]], ...AT },
      options,
    );

    while (rest) {
      ({ rest } = drawTable(addPage(pdf, { size: SIZE }), { rows: rest, ...AT }, options));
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
    const options = { fontSize: 10, lineHeight: 1, padding: 0, height: 60 } as const;
    const table = drawTable(
      page,
      {
        rows: [
          [{ text: Array.from({ length: 9 }, (_, i) => `a${i}`).join("\n"), rowSpan: 8 }, "0"],
          ...Array.from({ length: 7 }, (_, i) => [`${i + 1}`]),
        ],
        ...AT,
      },
      {
        ...options,
        lines: false,
      },
    );

    drawTable(
      addPage(pdf, { size: SIZE }),
      { rows: table.rest!, ...AT },
      {
        ...options,
        lines: false,
      },
    );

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
    const options = { fontSize: 10, lineHeight: 1, padding: 0, lines: false } as const;
    let { rest } = drawTable(
      page,
      { rows: [["a\nb\nc", "d"], ["e"]], ...AT },
      {
        ...options,
        height: 25,
        splitRows: true,
      },
    );

    for (const height of [5, 100]) {
      ({ rest } = drawTable(
        addPage(pdf, { size: SIZE }),
        { rows: rest!, ...AT },
        {
          ...options,
          height,
        },
      ));
    }

    expect(tagsOf(pdf)).toEqual([
      "Table",
      ...["  TR", "    TD ab c", "    TD d"],
      ...["  TR", "    TD e", "    TD"],
    ]);
  });

  it("begin where the table does, if nothing of it fits before", () => {
    const { pdf, page } = newDocument();
    const { rest } = drawTable(page, { rows, ...AT }, { height: 5, head: [["Name", "Price"]] });

    expect(pdf.tags.dict.has("K")).toBe(false);

    drawTable(addPage(pdf, { size: SIZE }), { rows: rest!, ...AT }, { head: [["Name", "Price"]] });

    expect(tagsOf(pdf).slice(0, 4)).toEqual(["Table", "  TR", "    TH Name", "    TH Price"]);
  });

  it("are in the tag that is given, or in that of the group", () => {
    const { pdf, page } = newDocument();

    drawGroup(page, { tag: "Table" }, group => {
      drawText(group, { text: "Prices", ...AT }, { tag: "Caption" });
      drawTable(group, { rows: [["Tea"]], ...AT }, { lines: false });
    });
    drawTable(
      page,
      { rows: [["Cake"]], ...AT },
      { tag: addTag(addTag(pdf.tags, "Sect"), "Table"), lines: false },
    );
    drawTable(page, { rows: [["Only to have a place"]], ...AT }, { tag: "Artifact", lines: false });
    drawTable(createStamp(pdf, SIZE), { rows: [["Stamp"]], ...AT });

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
    const pdf = loadPdf(savePdf(newDocument().pdf), { autoTag: false });
    const [page] = pdf.pages;

    drawTable(page, { rows: [["a"]], ...AT });
    drawTable(page, { rows: [["b"]], ...AT }, { tag: "Table" });
    drawGroup(page, { tag: "Sect" }, group => drawTable(group, { rows: [["c"]], ...AT }));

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
    const text = addTag(pdf.tags, "P");
    const area = { ...AT, width: 50, height: 10 };

    drawText(page, { text: "See ", ...AT }, { tag: text });

    const link = addTag(text, "Link");

    drawText(page, { text: "this", ...AT }, { tag: link });
    drawText(page, { text: " or", ...AT }, { tag: text });

    const first = addLink(page, { area, target: { url: "https://example.com" } }, { tag: link });
    const second = addLink(page, { area, target: { page } }, { tag: text, contents: "This page" });

    addLink(page, { area, target: { page } });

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

    drawText(page, {
      text: ["See ", { text: "our site", link }, " or ", { text: "this", link: { page } }],
      ...AT,
    });
    drawText(page, { text: "all", ...AT }, { link, tag: "H1" });

    const [first, second] = getAnnotations(page);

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

    drawText(page, { text: ["aa ", { text: "bb cc", link }, " dd"], ...AT }, { width: 32 });

    expect(tagsOf(pdf)).toEqual(["P aa ", "  Link bb cc(shape)(shape) (Link) (Link)", '  " dd"']);
  });

  it("are in the order for reading if the text goes from right to left", () => {
    const { pdf, page } = newDocument();
    const font = loadFont(makeTrueType([{ width: 500 }, { chars: " אבגד", width: 500 }]));
    const link = { url: "https://example.com" };

    drawText(page, { text: ["אב ", { text: "גד", link }], ...AT }, { font });

    // The first word is read first, but it is drawn last, because it is on the right
    expect(tagsOf(pdf).map(line => line.replace(/ +/g, " "))).toEqual([
      "P בא",
      " Link דג(shape) (Link)",
    ]);
  });

  it("are one for a link whose words look different", () => {
    const { pdf, page } = newDocument();
    const link = { page };

    drawText(
      page,
      {
        text: [
          "See ",
          { text: "the ", link },
          { text: "big", link: { page }, font: "Helvetica-Bold" },
        ],
        ...AT,
      },
      { linkStyle: false },
    );

    expect(tagsOf(pdf)).toEqual(["P See ", "  Link the big (Link)"]);
    expect(getAnnotations(page).map(({ contents }) => contents)).toEqual(["the big"]);
  });

  it("have their words in the order for reading if a link goes from right to left", () => {
    const { page } = newDocument();
    const [font, other] = ["אב ", "גד"].map(chars =>
      loadFont(makeTrueType([{ width: 500 }, { chars, width: 500 }])),
    );

    drawText(page, { text: "אב גד", ...AT }, { font: [font, other], link: { page } });

    expect(getAnnotations(page).map(({ contents }) => contents)).toEqual(["אב גד"]);
  });

  it("are there for links of a stamp, on each page", () => {
    const { pdf, page } = newDocument();
    const stamp = createStamp(pdf, { width: 100, height: 20 });

    drawText(stamp, { text: "Our site", x: 0, y: 0 }, { link: { url: "https://example.com" } });
    drawStamp(page, { stamp, ...AT }, { alt: "" });
    drawStamp(addPage(pdf, { size: SIZE }), { stamp, ...AT }, { alt: "" });

    expect(tagsOf(pdf)).toEqual(["Link (Link)", "Link (Link)"]);
    expect(getAnnotations(page)[0].contents).toBe("https://example.com");
  });

  it("are not there for a text whose link is wrong", () => {
    const { pdf, page } = newDocument();
    const link = { page: newDocument().page };

    expect(() => drawText(page, { text: ["See ", { text: "this", link }], ...AT })).toThrow(
      "another document",
    );
    expect(getAnnotations(page).length).toBe(0);
    drawText(page, { text: "Go on", ...AT });
    expect(tagsOf(pdf)).toEqual(["P Go on"]);
  });

  it("are there for fields, but not for signatures that nobody can see", () => {
    const { pdf, page } = newDocument();
    const box = { ...AT, width: 50, height: 10 };
    const cell = addTag(addTag(addTag(pdf.tags, "Table"), "TR"), "TD");

    addTextField(pdf, { name: "text", page, ...box }, { tag: cell });
    addSignatureField(pdf, { name: "hidden", page });
    addSignatureField(
      pdf,
      { name: "shown", page },
      {
        ...box,
        tag: addTag(addTag(pdf.tags, "L"), "LI"),
      },
    );
    addRadioGroup(pdf, {
      name: "radio",
      options: [
        { page, ...box, value: "a" },
        { page, ...box, value: "b" },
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
    expect(() =>
      addTextField(pdf, { name: "no", page, ...box }, { tag: newDocument().pdf.tags }),
    ).toThrow("another document");
  });

  it("are checked before anything changes", () => {
    const { pdf, page } = newDocument();
    const tag = addTag(pdf.tags, "Table");

    expect(() =>
      addTextField(pdf, { name: "name", page, ...AT, width: 50, height: 10 }, { tag }),
    ).toThrow("and not links, fields or");
    expect(() => addNote(page, { ...AT, contents: "Hi" }, { tag })).toThrow('in "Table"');
    expect(getFields(pdf)).toHaveLength(0);
    expect(page.dict.has("Annots")).toBe(false);
  });

  it("are there for comments", () => {
    const { pdf, page } = newDocument();
    const text = addTag(pdf.tags, "P");

    drawText(page, { text: "Text", ...AT }, { tag: text });
    addMarkup(page, { ...AT, ...SIZE }, { tag: text });
    addReply(addNote(page, { ...AT, contents: "Hi" }), "Hello");
    addFileAnnotation(page, { name: "a.txt", data: new Uint8Array(1), ...AT }, { tag: text });

    expect(tagsOf(pdf)).toEqual([
      "P Text",
      "  Annot (Highlight)",
      "  Annot (FileAttachment)",
      "Annot (Text)",
      "Annot (Text)",
    ]);
  });

  // They were at the end of the document, far from what they answer
  it("have the answers to a comment right after it", () => {
    const { pdf, page } = newDocument();
    const text = addTag(pdf.tags, "P");
    const first = addMarkup(page, { ...AT, ...SIZE }, { tag: text });
    const second = addNote(page, { ...AT, contents: "Second" });

    drawText(page, { text: "Text", ...AT }, { tag: text });
    drawText(page, { text: "End", ...AT });

    const answer = addReply(first, "1");

    addReply(second, "4");
    addReply(first, "3");
    addReply(answer, "2");

    const words = (tag: PdfDict | undefined): string[] =>
      (tag?.array("K") ?? [])
        .map(toDict)
        .flatMap(kid => kid?.dict("Obj")?.text("Contents") ?? words(kid));

    expect(tagsOf(pdf)).toEqual([
      ...[
        "P",
        "  Annot (Highlight)",
        "  Annot (Text)",
        "  Annot (Text)",
        "  Annot (Text)",
        '  "Text"',
      ],
      ...["Annot (Text)", "Annot (Text)", "P End"],
    ]);
    expect(words(saved(pdf).catalog.dict("StructTreeRoot"))).toEqual([
      "1",
      "2",
      "3",
      "Second",
      "4",
    ]);
  });

  it("are there for answers if the comment has one, and otherwise as for others", () => {
    const pdf = loadPdf(savePdf(newDocument().pdf), { autoTag: false });
    const text = addTag(pdf.tags, "P");
    const [page] = pdf.pages;

    addReply(addNote(page, { ...AT, contents: "Hi" }, { tag: text }), "Hello");
    addReply(addNote(page, { ...AT, contents: "Hi" }), "Hello");

    expect(tagsOf(pdf)).toEqual(["P", "  Annot (Text)", "  Annot (Text)"]);
  });

  it("go when the annotation goes, but the cell of a table stays", () => {
    const { pdf, page } = newDocument();
    const place = { page, ...AT, width: 50, height: 10 };
    const row = addTag(addTag(pdf.tags, "Table"), "TR");
    const text = addTag(pdf.tags, "P");

    drawText(page, { text: "Text", ...AT }, { tag: text });
    addTextField(pdf, { name: "text", ...place }, { tag: addTag(row, "TD") });

    const note = addNote(page, { ...AT, contents: "Hi" }, { tag: text });

    // It has to work for what is written already, too
    expect(tagsOf(pdf)).toHaveLength(6);
    removeAnnotation(note.page, note);
    removeField(pdf, getTextField(pdf, "text"));

    expect(tagsOf(pdf)).toEqual(["Table", "  TR", "    TD", "P Text"]);
    expect(
      pdf.objects.trailer.dict("Root")!.dict("StructTreeRoot")!.dict("ParentTree")!.array("Nums"),
    ).toHaveLength(2);
  });

  it("change to those of a part of the page", () => {
    const { pdf, page } = newDocument();
    const place = { page, ...AT, width: 50, height: 10 };

    addTextField(
      pdf,
      { name: "name", ...place },
      { value: "Ann", label: "Name", tag: addTag(pdf.tags, "P") },
    );
    addCheckbox(pdf, { name: "yes", ...place }, { value: true });
    addTextBoxAnnotation(page, { text: "Box", ...AT });
    addNote(page, { ...AT, contents: "Hi" });
    addMarkup(page, { ...AT, ...SIZE });
    flattenPdf(pdf);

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
    const other = addPage(pdf, { size: SIZE });
    const text = addTag(pdf.tags, "P");
    const table = addTag(pdf.tags, "Table");

    for (const [i, on] of [page, other].entries()) {
      const row = addTag(table, "TR");

      drawText(on, { text: `Text ${i}`, ...AT }, { tag: text });
      drawText(on, { text: `Cell ${i}`, ...AT }, { tag: row });
      addTag(row, "TD");
      drawText(on, { text: `More ${i}`, ...AT });
      addNote(on, { ...AT, contents: "Hi" });
    }

    removePage(pdf, page);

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

  it("lose their numbers in a document without tags", () => {
    const { pdf, page } = newDocument();
    const other = createPdf();

    drawGroup(page, { opacity: 0.5 }, group => drawText(group, { text: "Half", ...AT }));
    addPagesFrom(other, pdf);

    const { dict } = saved(other).pages[0];
    const objects = dict.dict("Resources")!.dict("XObject")!;

    expect(dict.has("StructParents")).toBe(false);
    expect(objects.stream([...objects.keys()][0])!.dict.has("StructParents")).toBe(false);
  });

  // A bookmark, a link or another tag can lead to them, and so their words were still in the file
  it("are not in the file anymore if something else leads to them", () => {
    const { pdf, page } = newDocument();
    const other = addPage(pdf, { size: SIZE });
    const [first, second] = [page, other].map((on, i) => {
      const tag = addTag(pdf.tags, "P");

      tag.dict.set("T", PdfString.ofText(i === 0 ? "Hello" : "SECRET"));
      drawText(on, { text: `Text ${i}`, ...AT }, { tag });

      return tag;
    });
    const bookmark = addBookmark(pdf, "Two", { target: { page: other } });
    const link = addLink(page, {
      area: { ...AT, width: 9, height: 9 },
      target: { page: other },
    });

    first.dict.set("Ref", [second.ref]);
    bookmark.dict.set("SE", second.ref);
    link.dict.set(
      "A",
      new PdfDict({
        S: PdfName.of("GoTo"),
        D: [other.ref, PdfName.of("Fit")],
        SD: [second.ref, PdfName.of("Fit")],
      }),
    );

    const file = savePdf(pdf);
    const textIn = (result: PdfDocument) =>
      new TextDecoder("latin1").decode(savePdf(result, { objectStreams: false }));
    const copy = extractPages(loadPdf(file), [0, 1]);
    const [left, on] = [loadPdf(file), { onWarning() {} }];

    expect(textIn(extractPages(loadPdf(file, on), [0]))).not.toContain("SECRET");
    removePage(left, left.pages[1]);
    expect(textIn(left)).toContain("Hello");
    expect(textIn(left)).not.toContain("SECRET");

    // Viewers go to "SD" if there is one, and there was the element of the other document. They still go to the page
    const action = getAnnotations(saved(copy).pages[0])[0].dict.dict("A")!;

    expect(action.has("SD")).toBe(false);
    expect(action.has("D")).toBe(true);
  });

  it("come back if something is drawn for them again", () => {
    const { pdf, page } = newDocument();
    const cell = addTag(addTag(addTag(pdf.tags, "Table"), "TR"), "TD");

    addPage(pdf);
    drawText(page, { text: "One", ...AT }, { tag: cell });
    removePage(pdf, page);
    expect(tagsOf(pdf, [])).toEqual([]);

    drawText(addPage(pdf, { size: SIZE }), { text: "Two", ...AT }, { tag: cell });

    expect(tagsOf(pdf, [1])).toEqual(["Table", "  TR", "    TD Two"]);
  });
});

describe("Tags of pages that are copied", () => {
  /** A document with a title and a text on each page */
  function chapters(name: string, count: number, language?: string): PdfDocument {
    const pdf = createPdf({ tagged: true });

    updatePdf(pdf, { language });

    for (let i = 1; i <= count; i++) {
      const page = addPage(pdf, { size: SIZE });

      drawText(page, { text: `${name}${i}`, ...AT }, { tag: "H1" });
      drawText(page, { text: "Text", ...AT });
    }

    return pdf;
  }

  it("come along when documents are merged", () => {
    const [first, second] = [newDocument(), newDocument()];
    const list = addTag(first.pdf.tags, "L");
    const item = addTag(list, "LI");

    drawText(first.page, { text: "*", ...AT }, { tag: addTag(item, "Lbl") });
    drawText(first.page, { text: "Item", ...AT }, { tag: item });
    drawText(first.page, { text: "page 1", ...AT }, { tag: "Artifact" });
    drawImage(first.page, { image: IMAGE, ...AT }, { alt: "A logo" });
    addLink(first.page, { area: { ...AT, ...SIZE }, target: { url: "https://example.com" } });
    drawGroup(second.page, { ...AT, opacity: 0.5, tag: "Sect" }, group => {
      drawText(group, { text: "Clear", ...AT }, { tag: "H1" });
    });
    addTextField(
      second.pdf,
      { name: "name", page: second.page, ...AT, ...SIZE },
      { label: "Name" },
    );

    const pdf = mergePdfs([first.pdf, savePdf(second.pdf), first.pdf]);
    const firstTags = [
      "L",
      "  LI",
      "    Lbl *",
      "    LBody Item",
      "Figure (picture)",
      "Link (Link)",
    ];

    expect(tagsOf(pdf)).toEqual([
      ...firstTags,
      "Sect",
      "  H1 Clear",
      "Form (Widget)",
      ...firstTags,
    ]);
    expect(artifactsOf(pdf)).toEqual(["page 1", "", "page 1"]);
    expect(element(pdf, "Figure").text("Alt")).toBe("A logo");
    expect(element(pdf, "Figure").dict("A")?.numbers("BBox")).toEqual([10, 60, 40, 80]);
    expect(element(pdf, "L").dict("A")?.name("ListNumbering")).toBe("Disc");
  });

  // A page without tags counted as the first one, until something read the document. So the texts of the copy came last
  it("are in the order of the pages if a page has none anymore", () => {
    const ways: Record<string, (pdf: PdfDocument, first: PdfPage) => void> = {
      "removeAnnotation()"(_, first) {
        removeAnnotation(first, addNote(first, { ...AT, contents: "Gone" }));
      },
      "redact()"(_, first) {
        drawText(first, { text: "Gone", ...AT });
        redact(first, { x: 0, y: 0, ...SIZE }, { fill: false });
      },
      "removeField()"(pdf, first) {
        removeField(pdf, addTextField(pdf, { name: "gone", page: first, ...AT, ...SIZE }));
      },
    };

    for (const [name, change] of Object.entries(ways)) {
      for (const isCopied of [false, true]) {
        const { pdf, page } = newDocument();
        const second = addPage(pdf, { size: SIZE });

        drawText(second, { text: "Second", ...AT });

        if (!isCopied) {
          drawText(addPage(pdf, { size: SIZE }), { text: "New", ...AT });
        }

        change(pdf, page);

        if (isCopied) {
          const other = newDocument();

          drawText(other.page, { text: "New", ...AT });
          addPagesFrom(pdf, other.pdf, { at: 0 });
        } else {
          movePage(pdf, { page: pdf.pages[2], to: 0 });
        }

        expect([name, isCopied, tagsOf(pdf)]).toEqual([name, isCopied, ["P New", "P Second"]]);
      }
    }
  });

  // It came last, because its place was forgotten together with its text
  it("get their place again if there is new text for them", () => {
    const ways: Record<string, (pdf: PdfDocument) => void> = {
      nothing: () => undefined,
      "savePdf()": pdf => savePdf(pdf),
      "movePage()": pdf => movePage(pdf, { page: pdf.pages[1], to: 0 }),
      "extractPages()": pdf => extractPages(pdf, [0]),
      "addPagesFrom()": pdf => addPagesFrom(pdf, newDocument().pdf),
    };

    for (const [name, change] of Object.entries(ways)) {
      const { pdf, page } = newDocument();
      const tags = ["Title", "First", "Second"].map(text => {
        const tag = addTag(pdf.tags, { name: text === "Title" ? "H1" : "P" });

        drawText(text === "Second" ? addPage(pdf, { size: SIZE }) : page, { text, ...AT }, { tag });

        return tag;
      });

      addPage(pdf, { size: SIZE });
      redact(pdf, findText(pdf, "Title"));
      redact(pdf, findText(pdf, "First"));
      change(pdf);

      for (const [i, text] of ["New title", "New text"].entries()) {
        drawText(pdf.pages[0], { text, ...AT }, { tag: tags[1 - i] });
      }

      expect([name, tagsOf(pdf)]).toEqual([name, ["H1 New text", "P New title", "P Second"]]);
    }
  });

  // All tags of the document were looked at for each page. 250 pages of a document with 1000 took 17 seconds
  it("are not all looked at for each page that is removed, moved or replaced", () => {
    const [pdf, other] = [chapters("A", 20), chapters("B", 20)];
    const calls = countCalls(TagTree.prototype, "write", () => {
      for (let i = 0; i < 5; i++) {
        removePage(pdf, pdf.pages[3]);
        movePage(pdf, { page: pdf.pages[5], to: 0 });
        addPagesFrom(pdf, other, { pages: [i], at: 3 });
      }
    });

    expect(calls).toBeLessThan(2);
    expect(tagsOf(pdf).filter(line => line.startsWith("H1"))).toEqual(
      pdf.pages.map(page => `H1 ${extractText(page).text.slice(0, -4)}`),
    );
  });

  // The places of all tags were only read once. So after a page was moved, copies got the elements of others, without content
  it("are those of the page, also if pages were moved since the last copy", () => {
    const ways: Record<string, (pdf: PdfDocument) => PdfDocument> = {
      "extractPages()": pdf => extractPages(pdf, [0, 1]),
      "addPagesFrom()"(pdf) {
        const { pages } = addPagesFrom(pdf, pdf, { pages: [0, 1], at: 0 });

        expect(pages).toHaveLength(2);

        return extractPages(pdf, [0, 1]);
      },
    };

    for (const [name, copy] of Object.entries(ways)) {
      const pdf = chapters("A", 3);

      expect(tagsOf(extractPages(pdf, [0]))).toEqual(["H1 A1", "P Text"]);
      movePage(pdf, { page: pdf.pages[2], to: 0 });
      expect([name, tagsOf(copy(pdf))]).toEqual([name, ["H1 A3", "P Text", "H1 A1", "P Text"]]);
    }
  });

  // The group kept its numbers, but the page did not list them. So PDF.js read the text of the group as the new title
  it("have other numbers than what is drawn later, also if they are in a group", () => {
    const { pdf, page } = newDocument();

    drawText(page, { text: "First", ...AT });
    drawGroup(page, { ...AT, opacity: 0.5 }, group => {
      drawText(group, { text: "Group", x: 0, y: 0 });
      drawText(group, { text: "Secret", x: 0, y: 30 });
    });
    redact(pdf, findText(pdf, "Secret"));

    const copy = extractPages(pdf, [0]);

    drawText(copy.pages[0], { text: "New", ...AT }, { tag: "H1" });

    const [{ dict }] = saved(copy).pages;
    const numbers: number[] = [];
    const read = (content: Uint8Array, resources: PdfDict | undefined) =>
      readContent(content, (operator, [first, entries]) => {
        if (operator === "BDC") {
          const mark =
            entries instanceof PdfName
              ? resources?.dict("Properties")?.dict(entries.text)
              : entries;

          numbers.push(...(mark instanceof PdfDict ? [mark.number("MCID") ?? -1] : []));
        } else if (operator === "Do" && first instanceof PdfName) {
          const form = resources!.dict("XObject")!.stream(first.text)!;

          read(decodeStream(form).data, form.dict.dict("Resources"));
        }
      });

    read(pageContent(dict), dict.dict("Resources"));
    expect(numbers).toHaveLength(3);
    expect(new Set(numbers).size).toBe(3);
    expect(tagsOf(copy)).toEqual(["P First", "P Group", "H1 New"]);
  });

  /** A file with a drawing whose parts have numbers of their own, from 0 to 2 */
  const withDrawing = (isTagged: boolean): Uint8Array => {
    const font = "/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>";
    const part = (number: number, text: string, y: number) =>
      `/P <</MCID ${number}>> BDC BT /F 12 Tf 20 ${y} Td (${text}) Tj ET EMC\n`;
    const inside = [0, 1, 2].map(i => part(i, `Drawing${i}`, 60 - i * 20)).join("");
    const box = "/BBox[0 0 200 100]";

    return makePdf({
      objects: {
        1: `<</Type/Catalog/Pages 2 0 R${isTagged ? "/MarkInfo<</Marked true>>/StructTreeRoot 6 0 R" : ""}>>`,
        2: "<</Type/Pages/Kids[3 0 R]/Count 1>>",
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/StructParents 0/Contents 4 0 R
          /Resources<<${font}/XObject<</X 5 0 R>>>>>>`,
        4: streamSource(`${part(0, "Page", 80)}/X Do`),
        5: streamSource(
          "/Y Do",
          `/Type/XObject/Subtype/Form${box}/Resources<</XObject<</Y 12 0 R>>>>`,
        ),
        6: "<</Type/StructTreeRoot/K 7 0 R/ParentTree<</Nums[0[8 0 R]1[9 0 R 10 0 R 11 0 R]]>>/ParentTreeNextKey 2>>",
        7: "<</S/Document/P 6 0 R/K[8 0 R 9 0 R 10 0 R 11 0 R]>>",
        8: "<</S/P/P 7 0 R/Pg 3 0 R/K 0>>",
        ...Object.fromEntries(
          [9, 10, 11].map((num, i) => [
            num,
            `<</S/P/P 7 0 R/Pg 3 0 R/K<</Type/MCR/Pg 3 0 R/Stm 12 0 R/MCID ${i}>>>>`,
          ]),
        ),
        12: streamSource(
          inside,
          `/Type/XObject/Subtype/Form${box}${isTagged ? "/StructParents 1" : ""}/Resources<<${font}>>`,
        ),
      },
    });
  };

  /** The numbers of all parts on a page: those of the page itself, and those in its drawings */
  function numbersOn({ dict }: PdfPage): { own: number[]; inside: number[] } {
    const found: { own: number[]; inside: number[] } = { own: [], inside: [] };

    const read = (list: number[], content: Uint8Array, resources: PdfDict | undefined) => {
      readContent(content, (operator, [first, entries]) => {
        const number = operator === "BDC" ? toDict(entries)?.number("MCID") : undefined;
        const form =
          operator === "Do" && first instanceof PdfName
            ? resources?.dict("XObject")?.stream(first.text)
            : undefined;

        list.push(...(number === undefined ? [] : [number]));

        if (form) {
          read(found.inside, decodeStream(form).data, form.dict.dict("Resources"));
        }
      });
    };

    read(found.own, pageContent(dict), dict.dict("Resources"));

    return found;
  }

  // Only the numbers of the page itself counted. PDF.js reads those in a drawing as numbers of the page, so it read a
  // part of the drawing as the new title
  it("get numbers that no drawing on the page has", () => {
    const onWarning = () => undefined;
    const [loaded, redacted] = [loadPdf(withDrawing(true)), loadPdf(withDrawing(true))];
    const merged = createPdf({ tagged: true, onWarning });

    addPagesFrom(merged, loadPdf(withDrawing(false)));
    // The label divides a part, so that the second half gets a new number too
    redact(redacted, findText(redacted, "ag"), { text: "x" });

    for (const pdf of [loaded, merged, redacted]) {
      drawText(pdf.pages[0], { text: "New", ...AT }, { tag: "H1" });

      const { own, inside } = numbersOn(saved(pdf).pages[0]);

      expect(inside).toEqual([0, 1, 2]);
      expect(own).toEqual(pdf === redacted ? [0, 3, 4, 5] : [0, 3]);
    }
  });

  // What came after the area had no tag anymore if a picture was removed there, or if it was in a group with an opacity.
  // Screen readers skipped it
  it("are still there behind an area with a label", () => {
    const { pdf, page } = newDocument();

    drawGroup(page, { ...AT, opacity: 0.5 }, group => {
      drawText(group, { text: "Hello Secret world", x: 0, y: 0 });
    });
    redact(pdf, findText(pdf, "Secret"), { text: "[X]" });
    expect(tagsOf(pdf)).toEqual(["P Hello ", "  Span [X]", '  " world"']);

    const text = (value: string, x: number) => `BT /F 12 Tf ${x} 50 Td (${value}) Tj ET`;
    const picture = loadPdf(
      makePdf({
        objects: {
          1: "<</Type/Catalog/Pages 2 0 R/MarkInfo<</Marked true>>/StructTreeRoot 6 0 R>>",
          2: "<</Type/Pages/Kids[3 0 R]/Count 1>>",
          3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/StructParents 0/Contents 4 0 R/Resources
            <</Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>/XObject<</X 5 0 R>>>>>>`,
          4: streamSource(
            `/P <</MCID 0>> BDC ${text("One", 10)} q 20 0 0 20 60 50 cm /X Do Q ${text("Two", 100)} EMC`,
          ),
          5: streamSource(
            "abc",
            "/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace/DeviceRGB",
          ),
          6: "<</Type/StructTreeRoot/K 7 0 R/ParentTree<</Nums[0[8 0 R]]>>/ParentTreeNextKey 1>>",
          7: "<</S/Document/P 6 0 R/K[8 0 R]>>",
          8: "<</S/P/P 7 0 R/Pg 3 0 R/K 0>>",
        },
      }),
    );

    redact(picture.pages[0], { x: 55, y: 20, width: 40, height: 60 }, { text: "[X]" });
    expect(tagsOf(picture)).toEqual(["P One", "  Span [X]", '  "Two"']);
  });

  // What a page shows was read as something else, because nothing said that its drawings have numbers
  it("have no numbers from drawings of a page that is drawn on another one", () => {
    const { pdf, page } = newDocument();

    drawPage(page, { page: loadPdf(withDrawing(false)).pages[0], ...AT }, { alt: "A page" });
    drawText(page, { text: "New", ...AT }, { tag: "H1" });
    expect(numbersOn(saved(pdf).pages[0])).toEqual({ own: [0, 1], inside: [] });
  });

  /** A document without tags, whose last page is empty */
  function plain(count: number): PdfDocument {
    const pdf = createPdf();

    for (let i = 0; i < count; i++) {
      drawText(addPage(pdf, { size: SIZE }), { text: "Plain", ...AT });
    }

    addPage(pdf, { size: SIZE });

    return pdf;
  }

  it("stay behind if nobody wants them, or if the document has none", () => {
    const source = chapters("A", 2, "en");
    const target = createPdf();

    addPagesFrom(target, source);

    for (const pdf of [
      target,
      extractPages(source, [1], { keepTags: false }),
      mergePdfs([source, plain(1)], { keepTags: false }),
    ]) {
      const { tagged, catalog, pages } = saved(pdf);

      expect(tagged).toBe(false);
      expect(catalog.has("StructTreeRoot")).toBe(false);
      expect(pages[0].dict.has("StructParents")).toBe(false);
    }
  });

  it("are there if only some files have them, with a warning about the other pages", () => {
    const warnings: PdfError[] = [];
    const onWarning = (warning: PdfError) => warnings.push(warning);
    const pdf = mergePdfs([plain(1), chapters("A", 1), plain(3), plain(1), plain(0)], {
      onWarning,
    });

    expect(tagsOf(pdf, [2])).toEqual(["H1 A1", "P Text"]);
    expect(warnings.map(({ code, message }) => [code, message])).toEqual([
      ["tags", "Pages 1, 4 to 6, 8 have no tags, so screen readers skip them"],
    ]);

    // Nothing is missing here
    mergePdfs([plain(1), plain(1)], { onWarning });
    mergePdfs([plain(1), chapters("A", 1)], { onWarning, keepTags: false });
    mergePdfs([chapters("A", 1), chapters("B", 1)], { onWarning });
    expect(warnings).toHaveLength(1);
  });

  it("are missing for pages of a file without tags, which is a warning", () => {
    const warnings: string[] = [];
    const pdf = createPdf({
      tagged: true,
      onWarning: ({ message }) => warnings.push(message),
    });
    const fields = createPdf();

    addTextField(fields, { name: "name", page: addPage(fields, { size: SIZE }), ...AT, ...SIZE });
    drawText(addPage(pdf, { size: SIZE }), { text: "Text", ...AT });
    addPagesFrom(pdf, plain(1), { at: 0 });
    addPagesFrom(pdf, fields);

    for (let i = 0; i < 12; i++) {
      addPagesFrom(pdf, plain(0));
    }

    addPagesFrom(pdf, mergePdfs(Array.from({ length: 12 }, () => plain(1))));
    expect(warnings).toEqual([
      "Page 1 has no tags, so screen readers skip it",
      "Page 4 has no tags, so screen readers skip it",
      "Pages 17, 19, 21, 23, 25, 27, 29, 31, 33, 35 and others have no tags, so screen readers skip them",
    ]);
  });

  it("tell the console only once about pages without tags, also during development", () => {
    const { warn } = console;
    const warnings: string[] = [];
    const pdf = createPdf({ tagged: true });

    console.warn = (text: string) => warnings.push(text);

    try {
      addPagesFrom(pdf, plain(1));
      addPagesFrom(pdf, plain(1));
    } finally {
      console.warn = warn;
    }

    expect(warnings).toEqual(["kradat: Page 1 has no tags, so screen readers skip it"]);
  });

  it("say so if they are in another language", () => {
    const pdf = mergePdfs([
      chapters("A", 1, "en"),
      chapters("B", 1, "th"),
      chapters("C", 1, "th"),
      chapters("D", 1),
    ]);

    expect(pdf.language).toBe("en");
    expect(tagsOf(pdf)).toEqual([
      ...["H1 A1", "P Text"],
      ...["Part", "  H1 B1", "  P Text"],
      ...["Part", "  H1 C1", "  P Text"],
      ...["H1 D1", "P Text"],
    ]);
    expect(element(pdf, "Part").text("Lang")).toBe("th");
    // The first one that says it
    expect(mergePdfs([chapters("A", 1), chapters("B", 1, "th")]).language).toBe("th");
  });

  const toldBy = (...documents: PdfDocument[]): string[] => {
    const told: string[] = [];

    mergePdfs(documents, { onWarning: ({ message }) => told.push(message) });

    return told.map(message => message.replace(/, so .*/, ""));
  };

  it("keep the language of a document without tags only if all have the same", () => {
    const inLanguage = (language?: string) => {
      const pdf = plain(1);

      updatePdf(pdf, { language });

      return pdf;
    };

    expect(mergePdfs([inLanguage("th"), inLanguage("th")]).language).toBe("th");
    expect(mergePdfs([inLanguage("th"), inLanguage("en")]).language).toBeUndefined();
    expect(mergePdfs([inLanguage(), inLanguage("en")]).language).toBeUndefined();
    expect(mergePdfs([]).language).toBeUndefined();
    // It was gone without a word
    expect(toldBy(inLanguage("th"), inLanguage("en"))).toEqual([
      "The documents do not have the same language",
    ]);
    expect(toldBy(inLanguage("th"), inLanguage("th"))).toEqual([]);
    expect(extractPages(inLanguage("th"), [0]).language).toBe("th");
  });

  // Pages of a book in Arabic were side by side in the wrong order after that
  it("keep the direction in the same way", () => {
    const inDirection = (direction?: "ltr" | "rtl") => {
      const pdf = createPdf();

      addPage(pdf);
      updatePdf(pdf, { direction });

      return pdf;
    };

    expect(mergePdfs([inDirection("rtl"), inDirection("rtl")]).direction).toBe("rtl");
    expect(mergePdfs([inDirection("rtl"), inDirection("ltr")]).direction).toBeUndefined();
    expect(mergePdfs([inDirection(), inDirection("rtl")]).direction).toBeUndefined();
    expect(mergePdfs([]).direction).toBeUndefined();
    expect(toldBy(inDirection("rtl"), inDirection())).toEqual([
      "The documents do not have the same direction",
    ]);
    // Both are from left to right
    expect(toldBy(inDirection("ltr"), inDirection())).toEqual([]);
    expect(extractPages(inDirection("rtl"), [0]).direction).toBe("rtl");
    expect(extractPages(inDirection(), [0]).catalog.has("ViewerPreferences")).toBe(false);
  });

  it("are in the order of the pages", () => {
    const source = chapters("A", 3, "en");
    const pdf = extractPages(source, [2, 0, 1, 1]);

    expect(pdf.language).toBe("en");
    expect(tagsOf(pdf).filter(line => line.startsWith("H1"))).toEqual([
      "H1 A3",
      "H1 A1",
      "H1 A2",
      "H1 A2",
    ]);
  });

  it("are not shared by copies of the same page", () => {
    const { pdf, page } = newDocument();

    drawGroup(page, { ...AT, opacity: 0.5, tag: "Sect" }, group => {
      drawGroup(group, { ...AT, opacity: 0.5, tag: "Sect" }, inner =>
        drawText(inner, { text: "In", ...AT }),
      );
      drawText(group, { text: "Out", ...AT });
      drawText(group, { text: "More", ...AT });
    });
    drawImage(page, { image: IMAGE, ...AT }, { alt: "A logo" });

    const copy = extractPages(pdf, [0, 0]);

    addPagesFrom(copy, pdf);

    const tags = ["Sect", "  Sect", "    P In", "  P Out", "  P More", "Figure (picture)"];
    const objects = saved(copy).pages.map(({ dict }) =>
      dict.dict("Resources")!.dict("XObject")!.entries(),
    );
    const refs = objects.map(entries => entries.map(([, ref]) => ref));

    expect(tagsOf(copy)).toEqual([...tags, ...tags, ...tags]);
    // Three groups, and one picture for all pages
    expect(new Set(refs.flat()).size).toBe(4);

    // Each part says which object it is in
    const objectsOf = (dict: PdfDict): PdfValue[] =>
      kidsOf(dict)
        .map(deref)
        .filter(kid => kid instanceof PdfDict)
        .flatMap(kid => (kid.has("S") ? objectsOf(kid) : (kid.raw("Stm") ?? [])));

    expect(new Set(objectsOf(saved(copy).catalog.dict("StructTreeRoot")!)).size).toBe(6);
  });

  it("lead to an image of their own if they are for the image as a whole", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          1: "<</Type/Catalog/Pages 2 0 R/MarkInfo<</Marked true>>/StructTreeRoot 6 0 R>>",
          2: "<</Type/Pages/Kids[3 0 R]/Count 1/MediaBox[0 0 200 100]>>",
          3: "<</Type/Page/Parent 2 0 R/Resources<</XObject<</I 4 0 R>>>>/Contents 5 0 R>>",
          4: streamSource(
            "abc",
            "/Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceRGB/BitsPerComponent 8/StructParent 0",
          ),
          5: streamSource("/I Do"),
          6: "<</Type/StructTreeRoot/K 7 0 R/ParentTree<</Nums[0 7 0 R]>>>>",
          7: "<</S/Figure/P 6 0 R/Pg 3 0 R/K<</Type/OBJR/Obj 4 0 R>>>>",
        },
      }),
    );
    // Both copies of the page had the same image, which can only say one tag that it belongs to
    const copy = extractPages(pdf, [0, 0]);
    const images = saved(copy).pages.map(({ dict }) =>
      dict.dict("Resources")!.dict("XObject")!.stream("I"),
    );

    expect(tagsOf(copy)).toEqual(["Figure (Image)", "Figure (Image)"]);
    expect(images.map(image => image?.dict.number("StructParent"))).toEqual([0, 1]);
    expect(images.map(image => textOf(image!.data))).toEqual(["abc", "abc"]);
  });

  it("are divided where the pages are", () => {
    const { pdf, page } = newDocument();
    const other = addPage(pdf, { size: SIZE });
    const text = addTag(pdf.tags, "P");
    const table = addTag(pdf.tags, "Table");

    // Nobody misses this one
    addTag(addTag(pdf.tags, "Sect"), "P");
    addTag(addTag(table, "TR"), "TH");

    for (const [i, on] of [page, other].entries()) {
      drawText(on, { text: `Text ${i}`, ...AT }, { tag: text });

      const row = addTag(table, "TR");

      drawText(on, { text: `Cell ${i}`, ...AT }, { tag: addTag(row, { name: "TD", colSpan: 2 }) });
      addTag(row, "TD");
    }

    // A row that goes on on the next page, and one with nothing in it
    const row = addTag(table, "TR");

    drawText(page, { text: "Left", ...AT }, { tag: addTag(row, "TD") });
    drawText(other, { text: "Right", ...AT }, { tag: addTag(row, "TD") });
    addTag(addTag(table, "TR"), "TD");

    const last = extractPages(pdf, [1]);

    expect(tagsOf(last)).toEqual([
      "P Text 1",
      "Table",
      ...["  TR", "    TH"],
      ...["  TR", "    TD Cell 1", "    TD"],
      ...["  TR", "    TD", "    TD Right"],
      ...["  TR", "    TD"],
    ]);
    expect(element(last, "TD").dict("A")?.number("ColSpan")).toBe(2);
    expect(tagsOf(extractPages(pdf, [1, 0]))[0]).toBe("P Text 1");
    // Together, only what is empty is left out
    expect(tagsOf(extractPages(pdf, [0, 1]))).toEqual(
      tagsOf(pdf).filter((_, i, all) => !["Sect", "  P"].includes(all[i])),
    );
  });

  /**
   * A table with a cell for each letter, which takes all places where the letter is. Each list of rows
   * is a page.
   */
  function drawLetters(pages: ReadonlyArray<readonly string[]>): PdfDocument {
    const pdf = createPdf({ tagged: true });
    const table = addTag(pdf.tags, "Table");
    const parts = [addTag(table, "THead"), addTag(table, "TBody")];
    const rows = pages.flat();
    const drawn = new Set<string>();

    for (const [i, letters] of pages.entries()) {
      const page = addPage(pdf, { size: SIZE });

      for (const row of letters) {
        const tag = addTag(parts[drawn.size > 0 ? 1 : 0], "TR");

        for (const letter of row) {
          if (!drawn.has(letter)) {
            const cell = addTag(tag, {
              name: "TD",
              colSpan: row.split(letter).length - 1,
              rowSpan: rows.filter(other => other.includes(letter)).length,
            });

            drawn.add(letter);
            // The title of a cell stays on its page, and the language is for all of its places
            cell.dict.set("Lang", PdfString.ofText(letter)).set("T", PdfString.ofText(`on ${i}`));
            drawText(page, { text: `${i}`, ...AT }, { tag: cell });
          }
        }
      }
    }

    return pdf;
  }

  /** The rows of such a table, with the letters where the cells are */
  function readLetters(pdf: PdfDocument): string[] {
    const rows: string[][] = [];
    let number = -1;

    const visit = (element: PdfDict) => {
      for (const kid of kidsOf(element).map(deref)) {
        if (!(kid instanceof PdfDict) || !kid.has("S")) {
          continue;
        }

        if (kid.name("S") === "TR") {
          rows[++number] ??= [];
        } else if (kid.name("S") === "TD") {
          const attributes = kid.array("A")?.map(deref).at(-1) ?? kid.dict("A");
          const spanOf = (key: string) =>
            (attributes instanceof PdfDict ? attributes.number(key) : undefined) ?? 1;
          let column = 0;

          while (rows[number][column]) {
            column++;
          }

          for (let y = 0; y < spanOf("RowSpan"); y++) {
            for (let x = 0; x < spanOf("ColSpan"); x++) {
              const row = (rows[number + y] ??= []);

              // No cell is where another one is
              expect(row[column + x]).toBeUndefined();
              row[column + x] = kid.text("Lang")!;
            }
          }
        }

        visit(kid);
      }
    };

    visit(pdf.catalog.dict("StructTreeRoot")!);

    return rows.map(row => row.join(""));
  }

  /** What cells say about themselves, such as on which page they are */
  const titlesIn = (pdf: PdfDocument): string[] => [
    ...new Set(
      new TextDecoder("latin1").decode(savePdf(pdf, { objectStreams: false })).match(/\(on \d\)/g),
    ),
  ];

  it("give each row of a table all of its cells if some of them take rows on other pages", () => {
    for (const pages of [
      [["aabc", "debc"], ["dffc"]],
      [
        ["abbcd", "ebbcd"],
        ["fbbcg", "hijkk"],
        ["lmnkk", "opqrs"],
      ],
      [["abcd"], ["ebcd", "ebfd"], ["gbfh", "ibjj"]],
      [
        ["aabcd", "aabee"],
        ["aafgh", "iifgj"],
      ],
      [["ab"], ["cb"], ["db"], ["eb"]],
      [["abc", "dbe"], ["dff"]],
      [["aabc"], ["debf"]],
      [["acb", "dce"], ["dcf"]],
    ]) {
      const pdf = drawLetters(pages);

      expect(readLetters(pdf)).toEqual(pages.flat());

      for (const [i, rows] of pages.entries()) {
        const part = extractPages(pdf, [i]);

        expect(readLetters(part)).toEqual(rows);
        // The cells of other pages came along with what they say
        expect(titlesIn(part)).toEqual([`(on ${i})`]);

        // The others kept their old height, and rows lost the cells from above
        const [left, alone] = [loadPdf(savePdf(pdf)), loadPdf(savePdf(pdf))];

        removePage(left, left.pages[i]);
        expect(readLetters(saved(left))).toEqual(pages.toSpliced(i, 1).flat());
        expect(titlesIn(left)).not.toContain(`(on ${i})`);

        for (const page of alone.pages.toSpliced(i, 1)) {
          removePage(alone, page);
          // Not all at once
          alone.context.settle();
        }

        expect(readLetters(saved(alone))).toEqual(rows);
      }

      expect(readLetters(extractPages(pdf, [...pages.keys()]))).toEqual(pages.flat());
      expect(readLetters(extractPages(pdf, [0, pages.length - 1]))).toEqual([
        ...pages[0],
        ...pages.at(-1)!,
      ]);
    }
  });

  it("change only how many rows a cell takes if others stay behind", () => {
    const pdf = drawLetters([["abc"], ["dbc"], ["ebc"]]);
    const cells = new Map(
      ["a", "b", "c", "d"].map(letter => [
        letter,
        kidsOf(element(pdf, "Table"))
          .flatMap(part => kidsOf(deref(part) as PdfDict))
          .flatMap(row => kidsOf(deref(row) as PdfDict))
          .map(cell => deref(cell) as PdfDict)
          .find(cell => cell.text("Lang") === letter)!,
      ]),
    );
    const layout = new PdfDict({ O: PdfName.of("Layout"), Width: 5 });

    // Not each cell says it itself, or only that. Some say more than there is
    pdf.catalog
      .dict("StructTreeRoot")!
      .set("ClassMap", new PdfDict({ Tall: cells.get("b")!.dict("A") }));
    cells.get("b")!.set("C", PdfName.of("Tall"));
    cells.get("b")!.set("A", layout);
    cells.get("c")!.dict("A")!.set("RowSpan", 9);
    cells
      .get("d")!
      .set("A", new PdfDict({ O: PdfName.of("Table"), RowSpan: new PdfString(new Uint8Array(1)) }));

    const attributesOf = (from: PdfDocument, letter: string) => {
      const find = (dict: PdfDict): PdfDict | undefined =>
        dict.text("Lang") === letter
          ? dict
          : kidsOf(dict)
              .map(deref)
              .filter(kid => kid instanceof PdfDict)
              .map(find)
              .find(Boolean);
      const cell = find(from.catalog.dict("StructTreeRoot")!)!;

      return (cell.array("A") ?? [cell.dict("A")!]).map(item =>
        (deref(item) as PdfDict)
          .entries()
          .map(([key, value]) =>
            value instanceof PdfName ? value.text : `${key} ${Number(value)}`,
          )
          .join(" "),
      );
    };

    for (const i of [0, 1]) {
      const part = extractPages(pdf, [i]);

      expect(attributesOf(part, "b")).toEqual(["Layout Width 5", "Table"]);
      expect(attributesOf(part, "c")).toEqual(["Table"]);
    }

    expect(attributesOf(extractPages(pdf, [0, 1]), "b")).toEqual([
      "Layout Width 5",
      "Table RowSpan 2",
    ]);
    expect(attributesOf(extractPages(pdf, [0, 1, 2]), "c")).toEqual(["Table RowSpan 9"]);

    // The class stays in this document, and still says 3
    removePage(pdf, pdf.pages[2]);
    pdf.context.settle();
    expect(attributesOf(pdf, "b")).toEqual(["Layout Width 5", "Table RowSpan 2"]);
    removePage(pdf, pdf.pages[1]);
    pdf.context.settle();
    expect(attributesOf(pdf, "b")).toEqual(["Layout Width 5", "Table RowSpan 1"]);
    expect(attributesOf(pdf, "c")).toEqual(["Table"]);
  });

  it("do not name the titles of cells that are gone", () => {
    const { pdf, page } = newDocument();
    const table = addTag(pdf.tags, "Table");
    const [first, second] = [page, addPage(pdf, { size: SIZE })].map((on, i) => {
      const cell = addTag(addTag(table, "TR"), { name: i === 0 ? "TH" : "TD" });

      drawText(on, { text: `Cell ${i}`, ...AT }, { tag: cell });

      return cell;
    });

    pdf.tags.tree.addName("price", first.ref);
    first.dict.set("ID", PdfString.ofText("price"));
    second.dict.set(
      "A",
      new PdfDict({ O: PdfName.of("Table"), Headers: [PdfString.ofText("price")] }),
    );

    const hasHeaders = (from: PdfDocument) => element(from, "TD").dict("A")?.has("Headers");

    expect(hasHeaders(saved(pdf))).toBe(true);
    removePage(pdf, page);
    expect(hasHeaders(saved(pdf))).toBe(false);
  });

  it("have each cell only in one row, also if a damaged file has it in several", () => {
    const source = load({
      5: "<</Type/StructTreeRoot/K 6 0 R/ParentTree<</Nums[0[9 0 R]]>>>>",
      6: "<</S/Table/P 5 0 R/K[7 0 R 8 0 R]>>",
      7: "<</S/TR/P 6 0 R/K[9 0 R]>>",
      8: "<</S/TR/P 6 0 R/K[9 0 R 10 0 R]>>",
      9: "<</S/TD/P 7 0 R/Pg 3 0 R/K 0>>",
      10: "<</S/TD/P 8 0 R/A<</O/Table/RowSpan 3>>>>",
    });

    expect(tagsOf(mergePdfs([source]))).toEqual([
      ...["Table", "  TR", "    TD (shape)", "  TR", "    TD"],
    ]);
  });

  it("go to where their pages are", () => {
    const pdf = createPdf({ tagged: true });
    const section = addTag(pdf.tags, "Sect");
    const text = addTag(section, "P");

    for (const i of [0, 1, 2]) {
      const page = addPage(pdf, { size: SIZE });

      drawText(page, { text: `Text ${i}`, ...AT }, { tag: text });
      drawText(page, { text: `End ${i}`, ...AT }, { tag: addTag(section, "H2") });
    }

    addPagesFrom(pdf, chapters("A", 1), { at: 0 });
    addPagesFrom(pdf, chapters("B", 1), { at: 2 });
    addPagesFrom(pdf, chapters("C", 1), { at: 5 });

    expect(tagsOf(pdf)).toEqual([
      ...["H1 A1", "P Text"],
      ...["Sect", "  P Text 0 Text 1 Text 2"],
      ...["  H1 B1", "  P Text"],
      ...["  H2 End 0", "  H2 End 1", "  H2 End 2"],
      ...["H1 C1", "P Text"],
    ]);
  });

  it("go with a page that is moved", () => {
    const pdf = chapters("A", 3);

    addTextField(pdf, { name: "name", page: pdf.pages[2], ...AT, ...SIZE }, { label: "Name" });
    movePage(pdf, { page: pdf.pages[2], to: 0 });

    const third = ["H1 A3", "P Text", "Form (Widget)"];

    expect(tagsOf(pdf)).toEqual([...third, "H1 A1", "P Text", "H1 A2", "P Text"]);
    movePage(pdf, { page: pdf.pages[0], to: 1 });
    expect(tagsOf(pdf)).toEqual(["H1 A1", "P Text", ...third, "H1 A2", "P Text"]);
    movePage(pdf, { page: pdf.pages[1], to: 2 });
    expect(tagsOf(pdf)).toEqual(["H1 A1", "P Text", "H1 A2", "P Text", ...third]);
  });

  it("stay in an order that someone chose if a page is not moved", () => {
    const pdf = createPdf({ tagged: true });
    const first = addTag(pdf.tags, "P");

    drawText(addPage(pdf, { size: SIZE }), { text: "Second", ...AT });
    drawText(addPage(pdf, { size: SIZE }), { text: "First", ...AT }, { tag: first });
    drawText(addPage(pdf, { size: SIZE }), { text: "Third", ...AT });
    movePage(pdf, { page: pdf.pages[1], to: 1 });
    expect(tagsOf(pdf)).toEqual(["P First", "P Second", "P Third"]);

    // In front of the next page, and not of one that comes later
    addPagesFrom(pdf, chapters("A", 1), { at: 0 });
    expect(tagsOf(pdf)).toEqual(["P First", "H1 A1", "P Text", "P Second", "P Third"]);
  });

  it("stay where they are if they go on on another page than the one that is moved", () => {
    const pdf = createPdf({ tagged: true });
    const table = addTag(pdf.tags, "Table");
    const section = addTag(pdf.tags, "Sect");
    const text = addTag(section, "P");

    for (const i of [0, 1, 2]) {
      const page = addPage(pdf, { size: SIZE });

      drawText(page, { text: `Cell ${i}`, ...AT }, { tag: addTag(addTag(table, "TR"), "TD") });
      drawText(page, { text: `Text ${i}`, ...AT }, { tag: text });
      drawText(page, { text: `Title ${i}`, ...AT }, { tag: addTag(section, "H1") });
    }

    movePage(pdf, { page: pdf.pages[2], to: 0 });

    const rows = [0, 1, 2].flatMap(i => ["  TR", `    TD Cell ${i}`]);

    // The title goes in front of what is on the next page
    expect(tagsOf(pdf)).toEqual([
      ...["H1 Title 2", "Table", ...rows],
      ...["Sect", "  P Text 0 Text 1 Text 2", "  H1 Title 0", "  H1 Title 1"],
    ]);
  });

  it("take a whole section along if all of it is on the page", () => {
    const pdf = createPdf({ tagged: true });

    for (const i of [0, 1]) {
      const page = addPage(pdf, { size: SIZE });
      const section = addTag(pdf.tags, "Sect");

      drawText(page, { text: `Title ${i}`, ...AT }, { tag: addTag(section, "H1") });
      addTag(addTag(addTag(section, "Table"), "TR"), "TD");
    }

    movePage(pdf, { page: pdf.pages[1], to: 0 });

    const table = ["  Table", "    TR", "      TD"];

    expect(tagsOf(pdf)).toEqual([
      "Sect",
      "  H1 Title 1",
      ...table,
      "Sect",
      "  H1 Title 0",
      ...table,
    ]);
  });

  it("get tags of new drawings, and go with their page again", () => {
    const pdf = mergePdfs([chapters("A", 1), chapters("B", 1)]);

    drawText(pdf.pages[0], { text: "New", ...AT });
    removePage(pdf, pdf.pages[1]);

    expect(tagsOf(pdf)).toEqual(["H1 A1", "P Text", "P New"]);
  });

  /** A page with tags as other programs make them */
  const load = (tags: Record<number, string>, content = "/A <</MCID 0>> BDC 0 0 9 9 re f EMC") =>
    loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Type/Catalog/Pages 2 0 R/MarkInfo<</Marked true>>/StructTreeRoot 5 0 R>>",
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/StructParents 0/Resources<<>>>>",
          4: streamSource(content),
          ...tags,
        },
      }),
    );

  it("have the types and attributes that other programs give them with names of their own", () => {
    const source = load({
      5: "<</Type/StructTreeRoot/K 6 0 R/RoleMap<</Big/Title/Title/H1>>/ClassMap<</Wide<</O/Layout/Width 9/Height 8>>>>>>",
      6: "<</S/Big/P 5 0 R/Pg 3 0 R/K 0/C/Wide/A[<</O/Layout/Width 5>> 0 <</O/CSS-2.00/color(red)>>]>>",
    });
    const pdf = mergePdfs([source]);
    const [layout, style, ofClass] = element(pdf, "H1").array("A")!.map(deref) as PdfDict[];

    expect(tagsOf(pdf)).toEqual(["H1 (shape)"]);
    expect([layout.number("Width"), ofClass.number("Height")]).toEqual([5, 8]);
    // What the element says itself counts more
    expect([ofClass.name("O"), ofClass.has("Width")]).toEqual(["Layout", false]);
    expect(style.text("color")).toBe("red");
  });

  it("have the attributes of a class with those of its owner", () => {
    const source = load({
      5: "<</Type/StructTreeRoot/K 6 0 R/ClassMap<</A<</O/NSO/NS 7 0 R/x 1>>/B[<</O/NSO/NS 8 0 R/x 2/y 3>> <</O/NSO/NS 8 0 R/x 4>>]>>>>",
      6: "<</S/P/P 5 0 R/Pg 3 0 R/K 0/C[/A/B/Lost]/A<</O/NSO/NS 8 0 R/x 5>>>>",
      7: "<</Type/Namespace/NS(a)>>",
      8: "<</Type/Namespace/NS(b)>>",
    });
    const sets = element(mergePdfs([source]), "P")
      .array("A")!
      .map(deref) as PdfDict[];

    expect(sets.map(set => [set.dict("NS")!.text("NS"), set.number("x"), set.number("y")])).toEqual(
      [
        ["b", 5, undefined],
        ["a", 1, undefined],
        ["b", undefined, 3],
      ],
    );
  });

  it("keep names that are in a namespace, and what they mean", () => {
    const names = (mark: string, role: string) =>
      load({
        5: `<</Type/StructTreeRoot/K[6 0 R 7 0 R 8 0 R]/RoleMap<</${mark}/${role}>>/Namespaces[9 0 R]>>`,
        6: `<</S/${mark}/NS 9 0 R/P 5 0 R/Pg 3 0 R/K 0>>`,
        7: "<</S/P/NS 9 0 R/P 5 0 R/Pg 3 0 R/K 1>>",
        8: "<</S/mrow/NS 9 0 R/P 5 0 R/Pg 3 0 R/K 2>>",
        9: "<</Type/Namespace/NS(https://example.com)>>",
      });
    const pdf = mergePdfs([
      names("section", "H1"),
      names("section", "H1"),
      // This program means something else with the same name
      names("section", "Sect"),
    ]);
    const root = saved(pdf).catalog.dict("StructTreeRoot")!;
    const top = deref(kidsOf(root)[0]) as PdfDict;
    const kids = kidsOf(top).map(deref) as PdfDict[];

    expect(
      root
        .dict("RoleMap")!
        .entries()
        .map(([name, type]) => [name, type instanceof PdfName ? type.text : type]),
    ).toEqual([["section", "H1"]]);
    expect(root.array("Namespaces")).toHaveLength(3);
    expect(kids.map(kid => [kid.name("S"), kid.dict("NS")?.text("NS")])).toEqual([
      ...[1, 2].flatMap(() => ["section", "P", "mrow"].map(name => [name, "https://example.com"])),
      ["Sect", undefined],
      ...["P", "mrow"].map(name => [name, "https://example.com"]),
    ]);
  });

  it("keep the language that a file only says for its tags", () => {
    const pdf = load({
      5: "<</Type/StructTreeRoot/K 6 0 R/RoleMap<</Book/Document>>/ParentTree<</Nums[0[7 0 R]]>>>>",
      6: "<</S/Book/P 5 0 R/Lang(th)/K 7 0 R>>",
      7: "<</S/P/P 6 0 R/Pg 3 0 R/K 0>>",
    });

    for (const copy of [extractPages(pdf, [0]), mergePdfs([pdf, chapters("A", 1, "th")])]) {
      expect(copy.language).toBe("th");
      expect(tagsOf(copy)[0]).toBe("P (shape)");
    }

    addPagesFrom(pdf, chapters("A", 1, "en"));
    addPagesFrom(pdf, chapters("B", 1, "th"));
    expect(tagsOf(pdf).slice(2)).toEqual([
      ...["  Part", "    H1 A1", "    P Text"],
      ...["  H1 B1", "  P Text"],
    ]);
  });

  it("say so if a file has parts in several languages", () => {
    const source = load(
      {
        5: "<</Type/StructTreeRoot/K[6 0 R 7 0 R 8 0 R 9 0 R]>>",
        6: "<</S/Document/P 5 0 R/Lang(th)/K 10 0 R>>",
        7: "<</S/Document/P 5 0 R/Lang(th)/K 11 0 R>>",
        8: "<</S/Document/P 5 0 R/Lang(de)/K 12 0 R>>",
        9: "<</S/P/P 5 0 R/Pg 3 0 R/K 3>>",
        10: "<</S/P/P 6 0 R/Pg 3 0 R/K 0>>",
        11: "<</S/P/P 7 0 R/Pg 3 0 R/K 1>>",
        12: "<</S/P/P 8 0 R/Pg 3 0 R/K 2>>",
      },
      [0, 1, 2, 3].map(i => `/A <</MCID ${i}>> BDC 0 0 9 9 re f EMC`).join(" "),
    );

    updatePdf(source, { language: "en" });

    const pdf = mergePdfs([source]);
    const parts = kidsOf(element(pdf, "Document")).map(deref) as PdfDict[];

    expect(tagsOf(pdf)).toEqual([
      ...["Part", "  P (shape)", "  P (shape)"],
      ...["Part", "  P (shape)", "P (shape)"],
    ]);
    expect(parts.map(part => part.text("Lang"))).toEqual(["th", "de", undefined]);
  });

  /** Two paragraphs on two pages, in a file as Acrobat makes them: without a document around them */
  const parts = (root = "", pages = ["/StructParents 0", "/StructParents 1"]) => {
    const pageOf = (entries: string) =>
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 7 0 R/Resources<<>>${entries}>>`;

    return loadPdf(
      makePdf({
        objects: {
          1: "<</Type/Catalog/Pages 2 0 R/MarkInfo<</Marked true>>/StructTreeRoot 5 0 R>>",
          2: "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>",
          3: pageOf(pages[0]),
          4: pageOf(pages[1]),
          5: `<</Type/StructTreeRoot/K[6 0 R 8 0 R]${root}>>`,
          6: "<</S/Part/P 5 0 R/K 9 0 R>>",
          7: streamSource("/A <</MCID 0>> BDC 0 0 9 9 re f EMC"),
          8: "<</S/Part/P 5 0 R/K 10 0 R>>",
          9: "<</S/P/P 6 0 R/Pg 3 0 R/K 0>>",
          10: "<</S/P/P 8 0 R/Pg 4 0 R/K 0>>",
        },
      }),
    );
  };
  const NUMBERS = "/ParentTree<</Nums[0[9 0 R]1[10 0 R]]>>";

  it("go in front of parts that have no document around them", () => {
    for (const at of [0, 1, 2]) {
      const pdf = parts(NUMBERS);
      const expected = [
        ["Part", "  P (shape)"],
        ["Part", "  P (shape)"],
      ];

      addPagesFrom(pdf, chapters("A", 1), { at });
      drawText(pdf.pages[at], { text: "New", ...AT }, { tag: "Artifact" });
      expected.splice(at, 0, ["H1 A1", "P Text"]);
      expect(tagsOf(pdf)).toEqual(expected.flat());
    }

    const pdf = parts(NUMBERS);

    drawText(pdf.pages[0], { text: "New", ...AT });
    expect(tagsOf(pdf)).toEqual(["Part", "  P (shape)", "Part", "  P (shape)", "P New"]);
  });

  it("go where their pages are also in files that do not say what is on a page", () => {
    const pdf = parts("", ["", ""]);

    // Without numbers, the tags of this file cannot be checked, but those that are new
    const order = () =>
      kidsOf(pdf.catalog.dict("StructTreeRoot")!).map(kid => {
        const part = deref(kid) as PdfDict;

        return part.name("S") === "Part"
          ? pdf.pages.findIndex(
              ({ dict }) => dict === (deref(kidsOf(part)[0]) as PdfDict).dict("Pg"),
            )
          : part.name("S");
      });

    addPagesFrom(pdf, chapters("A", 1), { at: 1 });
    expect(order()).toEqual([0, "H1", "P", 2]);
    movePage(pdf, { page: pdf.pages[2], to: 0 });
    expect(order()).toEqual([0, 1, "H1", "P"]);
  });

  it("go next to the only part of a file, and to several documents", () => {
    const pdf = load({
      5: "<</Type/StructTreeRoot/K 6 0 R/ParentTree<</Nums[0[7 0 R]]>>>>",
      6: "<</S/Part/P 5 0 R/K 7 0 R>>",
      7: "<</S/P/P 6 0 R/Pg 3 0 R/K 0>>",
    });

    drawText(pdf.pages[0], { text: "New", ...AT });
    expect(tagsOf(pdf)).toEqual(["Part", "  P (shape)", "P New"]);

    const several = parts(NUMBERS);

    for (const kid of kidsOf(several.catalog.dict("StructTreeRoot")!)) {
      (deref(kid) as PdfDict).set("S", PdfName.of("Document"));
    }

    addPagesFrom(several, chapters("A", 1));
    expect(tagsOf(several)).toEqual([
      ...["Document", "  P (shape)", "Document", "  P (shape)"],
      ...["H1 A1", "P Text"],
    ]);
  });

  it("go between the parts of a section that have no element of their own", () => {
    const pdf = parts("/ParentTree<</Nums[0[6 0 R]1[6 0 R]]>>");
    const section = deref(kidsOf(pdf.catalog.dict("StructTreeRoot")!)[0]) as PdfDict;
    const [first, second] = pdf.pages.map(
      ({ ref }, i) => new PdfDict({ Type: PdfName.of("MCR"), Pg: ref, MCID: i * 0 }),
    );

    section.set("K", [first, second]);
    pdf.catalog
      .dict("StructTreeRoot")!
      .set("K", [pdf.catalog.dict("StructTreeRoot")!.array("K")![0]]);
    addPagesFrom(pdf, chapters("A", 1), { at: 1 });
    expect(tagsOf(pdf)).toEqual(["Part (shape)", "  H1 A1", "  P Text", '  "(shape)"']);
  });

  it("have tags of their own if they are directly in a document, and the new one has none", () => {
    const pdf = parts(NUMBERS);
    const source = load({
      5: "<</Type/StructTreeRoot/K 6 0 R/ParentTree<</Nums[0[6 0 R]]>>>>",
      6: "<</S/Document/P 5 0 R/Pg 3 0 R/K 0>>",
    });

    addPagesFrom(pdf, source);
    expect(tagsOf(pdf).slice(4)).toEqual(["P (shape)"]);
    expect(tagsOf(mergePdfs([source]))).toEqual(["Document (shape)"]);
  });

  it("do not make long lists for the numbers of damaged files", () => {
    // Each page took 8 MB, so that a small file could use all memory
    const objects: Record<number, string> = {
      1: "<</Type/Catalog/Pages 2 0 R/MarkInfo<</Marked true>>/StructTreeRoot 3 0 R>>",
      3: "<</Type/StructTreeRoot/K 4 0 R>>",
    };
    const numbers = Array.from({ length: 40 }, (_, i) => 10 + 2 * i);

    for (const number of numbers) {
      objects[number] = "<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]>>";
      objects[number + 1] = `<</S/P/P 4 0 R/Pg ${number} 0 R/K[40000 0]>>`;
    }

    const list = `[${"null ".repeat(40_000)}4 0 R]`;

    objects[2] = `<</Type/Pages/Count 40/Kids[${numbers.map(number => `${number} 0 R`).join(" ")}]>>`;
    objects[4] = `<</S/Document/P 3 0 R/K[${numbers.map(number => `${number + 1} 0 R`).join(" ")}]>>`;

    /** How many pages have a long list, and how many tags have such a number */
    const longOnes = (entries: Record<number, string>) => {
      const pdf = saved(mergePdfs([loadPdf(makePdf({ objects: { ...objects, ...entries } }))]));
      const root = pdf.catalog.dict("StructTreeRoot")!;
      const lists = root
        .dict("ParentTree")!
        .array("Nums")!
        .map(deref)
        .filter(item => Array.isArray(item));
      const parts = kidsOf(deref(kidsOf(root)[0]) as PdfDict).map(kid =>
        kidsOf(deref(kid) as PdfDict),
      );

      expect([lists.length, parts.length]).toEqual([40, 40]);

      return [
        lists.filter(({ length }) => length > 1).length,
        parts.filter(kids => kids.includes(40_000)).length,
      ];
    };

    expect(longOnes({})).toEqual([25, 25]);
    // A list that is in the file counts, but not for each of the pages that have it
    expect(
      longOnes({
        3: `<</Type/StructTreeRoot/K 4 0 R/ParentTree<</Nums[0 ${list}]>>>>`,
        ...Object.fromEntries(
          numbers.map(number => [
            number,
            "<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]/StructParents 0>>",
          ]),
        ),
      }),
    ).toEqual([26, 26]);
  });

  it("have space for numbers in any order", () => {
    const { pdf } = newDocument();
    const tree = pdf.context.tags!;
    const { ref } = pdf.tags;
    const [first, second]: PdfValue[][] = [[], []];

    expect(tree.setParent(first, 1_000_000, ref)).toBe(true);
    expect(tree.setParent(second, 1, ref)).toBe(false);
    expect(second).toEqual([]);

    for (let i = 0; i < 1000; i++) {
      tree.setParent(first, i, ref);
    }

    expect(tree.setParent(second, 1000, ref)).toBe(true);
    expect(tree.setParent([], 1, ref)).toBe(false);
  });

  it("keep high numbers that the list of a file has as well", () => {
    const source = load(
      {
        5: `<</Type/StructTreeRoot/K 6 0 R/ParentTree<</Nums[0[${"null ".repeat(30_000)}7 0 R]]>>>>`,
        6: "<</S/Document/P 5 0 R/K 7 0 R>>",
        7: "<</S/P/P 6 0 R/Pg 3 0 R/K 30000>>",
      },
      "/A <</MCID 30000>> BDC 0 0 9 9 re f EMC",
    );
    const pdf = createPdf({ tagged: true });

    // More than there is space for if nobody knows if the numbers are right
    for (let i = 0; i < 40; i++) {
      addPagesFrom(pdf, loadPdf(savePdf(source)));
    }

    expect(tagsOf(pdf)).toEqual(Array.from({ length: 40 }, () => "P (shape)"));
  });

  it("are as uncertain as in the file", () => {
    const source = chapters("A", 1);
    const isUncertain = (pdf: PdfDocument) => pdf.catalog.dict("MarkInfo")!.bool("Suspects");

    expect(isUncertain(mergePdfs([source]))).toBeUndefined();
    source.catalog.dict("MarkInfo")!.set("Suspects", true);
    expect(isUncertain(mergePdfs([source]))).toBe(true);
  });

  it("keep their names, which are only there once", () => {
    const source = load(
      {
        5: "<</Type/StructTreeRoot/K 6 0 R/IDTree<</Names[(a)9 0 R]>>>>",
        6: "<</S/Table/P 5 0 R/K 7 0 R>>",
        7: "<</S/TR/P 6 0 R/K[8 0 R 9 0 R]>>",
        8: "<</S/TD/P 7 0 R/Pg 3 0 R/K 0/A[<</O/Table/Headers[(a)(lost)]>><</O/Table/Headers[(lost)]>>]>>",
        9: "<</S/TH/P 7 0 R/Pg 3 0 R/K 1/ID(a)>>",
      },
      "/A <</MCID 0>> BDC 0 0 9 9 re f EMC /A <</MCID 1>> BDC 0 0 9 9 re f EMC",
    );
    const { catalog } = saved(mergePdfs([source, source]));
    const root = catalog.dict("StructTreeRoot")!;
    const names = root.dict("IDTree")!.array("Names")!;
    const rows = root
      .array("K")!
      .flatMap(item => (deref(item) as PdfDict).array("K")!)
      .map(table => (deref((deref(table) as PdfDict).array("K")![0]) as PdfDict).array("K")!);

    expect(names.filter((_, i) => i % 2 === 0).map(name => (name as PdfString).text)).toEqual([
      "a",
      "a-2",
    ]);

    for (const [i, name] of ["a", "a-2"].entries()) {
      const [cell, head] = rows[i].map(deref) as PdfDict[];
      const [first, second] = cell.array("A")!.map(deref) as PdfDict[];
      const headers = first.array("Headers")!;

      expect(second.has("Headers")).toBe(false);

      expect(head.text("ID")).toBe(name);
      expect(deref(names[2 * i + 1])).toBe(head);
      expect(headers.map(item => (item as PdfString).text)).toEqual([name]);
    }
  });

  it("can come from the same document", () => {
    const pdf = chapters("A", 2);

    addPagesFrom(pdf, pdf);
    addPagesFrom(pdf, pdf, { pages: [3], at: 1 });

    expect(tagsOf(pdf).filter(line => line.startsWith("H1"))).toEqual([
      ...["H1 A1", "H1 A2", "H1 A2", "H1 A1", "H1 A2"],
    ]);
  });

  // The next page began with the same number, which was taken for that of the old text. So nobody read the new one
  it("are there for new text on a page that has lost all of its own", () => {
    const { pdf, page } = newDocument();
    const other = addPage(pdf, { size: SIZE });

    drawText(page, { text: "Old", ...AT });
    drawText(other, { text: "Other", ...AT });
    redact(page, findText(page, "Old"), { fill: false });
    savePdf(pdf);
    drawText(page, { text: "New", ...AT });
    removePage(pdf, other);

    expect(tagsOf(saved(pdf))).toEqual(["P New"]);
  });

  // All tags of the document went, and what was drawn later had none
  it("can be added to a file that has lost the last one", () => {
    const { pdf, page } = newDocument();

    drawText(page, { text: "Template", ...AT });

    const file = saved(pdf);
    const next = addPage(file, { size: SIZE });

    removePage(file, file.pages[0]);
    // Something that settles what is removed
    expect(file.objects.numbers().length).toBeGreaterThan(0);
    expect(file.tagged).toBe(true);
    drawText(next, { text: "New", ...AT });
    expect(tagsOf(saved(file))).toEqual(["P New"]);
  });

  it("come from damaged files, too", () => {
    const source = load({
      5: "<</Type/StructTreeRoot/K[6 0 R 7 0 R null 9]>>",
      6: "<</S/Sect/K[6 0 R 7 0 R 7 0 R 8 0 R]>>",
      7: "<</S/P/Pg 3 0 R/K[0 -1 1.5 20000000000 (x) 6 0 R]>>",
      8: "<</S/Link/K<</Type/OBJR/Pg 3 0 R/Obj 3 0 R>>>>",
    });

    expect(tagsOf(mergePdfs([source]))).toEqual(["Sect", "  P (shape)", "  Link"]);

    // A part of an object that is no object
    const lost = load({
      5: "<</Type/StructTreeRoot/K 6 0 R>>",
      6: "<</S/P/P 5 0 R/Pg 3 0 R/K[0 <</Type/MCR/Stm 7 0 R/MCID 0>> <</Type/MCR/Stm 9/MCID 0>>]>>",
      7: "12",
      3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<>>/Tabs 7 0 R>>",
    });

    expect(tagsOf(mergePdfs([lost]))).toEqual(["P (shape)"]);
  });

  it("are not those of another object with the same number", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: SIZE });
    const target = createPdf({ tagged: true, onError: () => {} });

    drawGroup(page, { ...AT, opacity: 0.5 }, group => drawText(group, { text: "Untagged", ...AT }));
    page.dict.set("StructParents", 0);

    for (const [, object] of page.dict.dict("Resources")!.dict("XObject")!.entries()) {
      (deref(object) as PdfStream).dict.set("StructParents", 0);
    }

    drawText(addPage(target, { size: SIZE }), { text: "Tagged", ...AT });
    addPagesFrom(target, pdf);

    const { dict } = saved(target).pages[1];
    const [[, object]] = dict.dict("Resources")!.dict("XObject")!.entries();

    expect(dict.has("StructParents")).toBe(false);
    expect((deref(object) as PdfStream).dict.has("StructParents")).toBe(false);
  });
});

describe("Documents that were loaded", () => {
  const FONT = "/Resources<</Font<</F0<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>";

  /** A page with tags in two other ways: numbers in the resources, and elements without lists */
  const load = (page = "", mark = 4, options: LoadPdfOptions = {}) =>
    loadPdf(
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

    drawText(pdf.pages[0], { text: "New", ...AT }, { tag: "H1" });
    drawText(pdf.pages[0], { text: "More", ...AT }, { tag: addTag(pdf.tags, "P") });

    for (const incremental of [true, false]) {
      const { pages, catalog } = loadPdf(savePdf(pdf, { incremental }));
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
      addNote(pdf.pages[0], { ...AT, contents: "Hi" });
    }

    expect(tagsOf(pdf)).toEqual(["P Old", ...Array.from({ length: 4 }, () => "Annot (Text)")]);
  });

  it("do not make a list for numbers that are much too high", () => {
    const pdf = load("", 20_000_000);

    drawText(pdf.pages[0], { text: "New", ...AT }, { tag: "H1" });

    // With a hundred times as many, this took all memory
    expect(partsOf(saved(pdf).pages[0]).get(5)).toBe("New");
  });

  it("only get tags that someone asks for with autoTag: false", () => {
    const pdf = load("", 4, { autoTag: false });
    const [page] = pdf.pages;

    drawText(page, { text: "Paid", ...AT });
    addNote(page, { ...AT, contents: "Hi" });
    drawGroup(page, { y: 10 }, group => {
      drawText(group, { text: "Draft", ...AT });
      drawText(group, { text: "New", ...AT }, { tag: "H1" });
      drawImage(group, { image: IMAGE, ...AT }, { alt: "A cat" });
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
    drawPage(
      addPage(pdf, { size: SIZE }),
      { page: pdf.pages[0], x: 0, y: 0 },
      { alt: "The first page" },
    );

    expect(extractText(saved(pdf).pages[1]).text).toBe("Real");
  });

  it("can have any number of elements in each other", () => {
    // Removing a page used all of the stack
    const count = 20_000;
    const chain = Array.from({ length: count }, (_, i) => [
      10 + i,
      `<</S/Div/P ${i > 0 ? 9 + i : 6} 0 R/K ${i < count - 1 ? `${11 + i} 0 R` : "0/Pg 3 0 R"}>>`,
    ]);
    const pdf = loadPdf(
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

    drawText(addPage(pdf, { size: SIZE }), { text: "New", ...AT });
    removePage(pdf, pdf.pages[0]);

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
    const note = addNote(page, { ...AT, contents: "Hi" });

    note.dict.delete("AP");
    flattenPdf(pdf);

    expect(tagsOf(pdf)).toEqual(["Annot (Text)"]);
  });

  it("have no tags if they do not say that everything has one", () => {
    const pdf = load();

    pdf.catalog.set("MarkInfo", undefined);
    drawText(pdf.pages[0], { text: "New", ...AT });

    expect(pdf.tagged).toBe(false);
    expect(textOf(pageContent(saved(pdf).pages[0].dict))).not.toContain("BDC\nq");
  });
});
