import { makePdf, makeTrueType, streamSource } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { Font } from "../fonts/font";
import type { PdfError } from "../syntax/errors";
import { PdfDocument } from "./document";
import type { PdfPage } from "./page";
import type { PdfStandard } from "./standards";

const font = Font.load(
  makeTrueType([
    { name: ".notdef", width: 500 },
    { chars: "Helo", width: 600, box: [50, 0, 550, 500] },
    { chars: "\ue001", width: 600, box: [50, 0, 550, 500] },
  ]),
);
const AT = { x: 10, y: 10 };
const BOX = { ...AT, width: 50, height: 20 };

function create(): { pdf: PdfDocument; page: PdfPage } {
  const pdf = PdfDocument.create({ tagged: true });

  pdf.info.title = "Hello";
  pdf.language = "en";

  return { pdf, page: pdf.addPage({ size: { width: 200, height: 100 } }) };
}

/** What `save()` says about a document that cannot follow a standard */
function problemsOf(pdf: PdfDocument, standard: PdfStandard = "PDF/UA-1"): string[] {
  pdf.standards = [standard];

  try {
    pdf.save({ incremental: false });
  } catch (error) {
    expect((error as PdfError).code).toBe("standard");

    return (error as Error).message
      .split("\n")
      .slice(1)
      .map(line => line.replace("- ", ""));
  }

  return [];
}

/** A file with one page and these elements in `Document`, which is object 6 */
const withTags = (
  kids: string,
  objects: Record<number, string> = {},
  { content = "", page = "", root = "", catalog = "" } = {},
): PdfDocument =>
  PdfDocument.load(
    makePdf({
      objects: {
        1: `<</Type/Catalog/Pages 2 0 R/Lang(en)/StructTreeRoot 5 0 R${catalog}>>`,
        2: "<</Type/Pages/Kids[3 0 R]/Count 1>>",
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/StructParents 0${page}>>`,
        4: streamSource(content),
        5: `<</Type/StructTreeRoot/K 6 0 R/ParentTree<</Nums[0[7 0 R]1 7 0 R]>>${root}>>`,
        6: `<</S/Document/P 5 0 R/K[${kids}]>>`,
        7: "<</S/P/P 6 0 R/Pg 3 0 R/K 0>>",
        9: "<</Title(Hello)>>",
        ...objects,
      },
      trailer: "/Info 9 0 R",
    }),
  );

const element = (type: string, kids = "", more = ""): string =>
  `<</S/${type}/P 6 0 R/Pg 3 0 R/K[${kids}]${more}>>`;

// What Kradat finds was compared with veraPDF, for its own test files
describe("PDF/UA", () => {
  it("is what the file says, also together with PDF/A", () => {
    const { pdf, page } = create();

    page.drawText("Hello", { ...AT, font });
    pdf.standards = ["PDF/A-3a", "PDF/UA-1"];

    const saved = PdfDocument.load(pdf.save());

    expect(saved.standards).toEqual(["PDF/A-3a", "PDF/UA-1"]);
    expect(saved.info.getProperties("http://www.aiim.org/pdfua/ns/id/")).toEqual({ part: "1" });
    saved.standards = ["PDF/A-2u"];
    expect(PdfDocument.load(saved.save()).standards).toEqual(["PDF/A-2u"]);
    expect(saved.info.getProperties("http://www.aiim.org/pdfua/ns/id/")).toEqual({});
  });

  it("is not two kinds of PDF/A at once", () => {
    expect(() => {
      create().pdf.standards = ["PDF/A-2u", "PDF/A-3u"];
    }).toThrow("A document is either PDF/A-2u or PDF/A-3u");
  });

  it("does not ask for what only archives need", () => {
    const { pdf, page } = create();

    page.drawRectangle({ ...BOX, fill: { cmyk: [1, 0, 0, 0] } });
    pdf.attachments.add("notes.txt", new Uint8Array(1));

    expect(problemsOf(pdf)).toEqual([]);
    expect(PdfDocument.load(pdf.save()).catalog.has("OutputIntents")).toBe(false);
    expect(problemsOf(pdf, "PDF/A-2a")).toHaveLength(2);
  });

  it("needs tags, a title and a language", () => {
    expect(problemsOf(PdfDocument.create())).toEqual([
      "The document: it has no tags. Make it with PdfDocument.create({ tagged: true })",
    ]);
    expect(problemsOf(PdfDocument.create({ tagged: true }))).toEqual([
      "The document: it has no title. Set pdf.info.title",
      "The document: it does not say which language it is in. Set pdf.language",
    ]);

    const { pdf } = create();

    pdf.language = "English (US)";
    expect(problemsOf(pdf)).toEqual([
      'The document: "English (US)" is not the code of a language, such as "en" or "pt-BR"',
    ]);
  });

  it("can have a password, if screen readers can read it", () => {
    const { pdf } = create();
    const secret = { ownerPassword: "secret" };

    pdf.protect({ ...secret, algorithm: "aes-128", permissions: { copy: false } });
    expect(problemsOf(pdf)).toEqual([]);
    pdf.protect({ ...secret, algorithm: "aes-128", permissions: { accessibility: false } });
    expect(problemsOf(pdf)).toEqual(["The document: its protection does not allow screen readers"]);
    pdf.protect(secret);
    expect(problemsOf(pdf)).toEqual([
      'The document: its protection is newer than PDF/UA-1. Use "aes-128"',
    ]);
    expect(problemsOf(pdf, "PDF/A-2a")).toEqual([
      "The document: it is protected. Remove that with unprotect()",
    ]);
  });

  it("needs fonts in the file", () => {
    const { pdf, page } = create();

    page.drawText("Hello", AT);
    expect(problemsOf(pdf)).toEqual([
      "Page 1: the font Helvetica is not in the file. Draw the text with one that Font.load() gives",
    ]);
  });

  it("needs words for what is not text", () => {
    const { pdf, page } = create();
    const place = { page, ...BOX };

    page.drawRectangle({ ...BOX, tag: "figure" });
    page.annotations.addNote({ ...AT, contents: "" });
    page.annotations.addLink(BOX, { page });
    pdf.form.addTextField("name", { ...place, font });

    expect(problemsOf(pdf)).toEqual([
      'Page 1: it has a picture without words for it. Give it an "alt"',
      'Page 1: it has a comment without words. Set its "contents"',
      'Page 1: it has a link that does not say where it leads to. Set its "contents"',
      'Page 1: the form field "name" has no "label"',
    ]);
  });

  it("has titles without gaps between their levels", () => {
    const { pdf, page } = create();

    for (const tag of ["h1", "h2", "h3", "h2", "h1", "h3"] as const) {
      page.drawText("Hello", { ...AT, font, tag });
    }

    expect(problemsOf(pdf)).toEqual([
      'Page 1: there is an "h3" after an "h1". A level is left out',
    ]);
    expect(problemsOf(withTags("7 0 R", { 7: element("H2", "0") }))).toEqual([
      'Page 1: the first title is an "h2", and not an "h1"',
    ]);
    expect(problemsOf(withTags(`${element("H1")}${element("H")}`))).toEqual([
      "The document: only some of its titles have a level",
    ]);
  });

  it("has tables with the same number of cells in all rows", () => {
    const table = (...rows: string[]) =>
      problemsOf(withTags(element("Table", rows.map(row => element("TR", row)).join(""))));
    const cell = (more = "") => element("TD", "", more && `/A<</O/Table${more}>>`);
    const wrong = "Page 1: the rows of a table do not all have the same number of cells";

    expect(table(cell() + cell(), cell("/ColSpan 2"))).toEqual([]);
    expect(table(cell("/RowSpan 2") + cell(), cell())).toEqual([]);
    expect(table(cell("/RowSpan 2") + cell("/RowSpan 2"), "", cell() + cell())).toEqual([]);
    expect(table(cell() + cell(), cell())).toEqual([wrong]);
    // The last one goes on below the table, and the next one through another cell
    expect(table(cell() + cell("/RowSpan 2"))).toEqual([wrong]);
    expect(table(cell() + cell("/RowSpan 2") + cell(), cell("/ColSpan 2"))).toEqual([wrong]);
    expect(table(cell("/ColSpan 2000000000"))).toEqual([]);
    expect(table(element("TH") + cell())).toEqual([
      "Page 1: the titles in a table do not say if they are for a row or for a column",
    ]);
  });

  it("has tags where they can be, with names that programs know", () => {
    expect(problemsOf(withTags(element("Table", element("P"))))).toEqual([
      'Page 1: the tag "P" cannot be in "Table"',
    ]);
    expect(problemsOf(withTags(element("LI")))).toEqual([
      'Page 1: the tag "LI" is in "Document", and not in "L"',
    ]);
    expect(problemsOf(withTags(element("Chapter")))).toEqual([
      'Page 1: nothing says what the tag "Chapter" is',
    ]);

    const roles = (map: string) =>
      problemsOf(withTags(element("Chapter"), {}, { root: `/RoleMap<<${map}>>` }));

    expect(roles("/Chapter/Part/Part/Sect")).toEqual([]);
    expect(roles("/Chapter/Story/Story/Art")).toEqual([]);
    expect(roles("/Chapter/Story/Story/Chapter")).toHaveLength(1);
  });

  it("has a tag for everything, or says that it is decoration", () => {
    const show = (content: string, objects: Record<number, string> = {}, page = "") =>
      problemsOf(withTags("7 0 R", objects, { content, page }));
    const none = 'Page 1: some of it has no tag. Draw it again, or make it an "artifact"';
    const form = (more = "") => streamSource("0 0 9 9 re f", `/Subtype/Form/BBox[0 0 9 9]${more}`);
    const object = "/Resources<</XObject<</X 8 0 R>>>>";

    expect(show("/P<</MCID 0>>BDC 0 0 9 9 re f EMC /Artifact BMC 0 0 9 9 re f EMC")).toEqual([]);
    expect(show("0 0 9 9 re W n BT ET () Tj")).toEqual([]);
    expect(show("0 0 9 9 re f")).toEqual([none]);
    // No element has this number
    expect(show("/P<</MCID 1>>BDC 0 0 9 9 re f EMC")).toEqual([none]);
    expect(show("/P<</MCID 0>>BDC /Artifact BMC 0 0 9 9 re f EMC EMC")).toEqual([
      "Page 1: it has decoration in a tag, or a tag in decoration",
    ]);
    expect(show("/X Do", { 8: form() }, object)).toEqual([none]);
    expect(show("/P<</MCID 0>>BDC /X Do /X Do EMC", { 8: form() }, object)).toEqual([]);

    const marked = streamSource(
      "/P<</MCID 0>>BDC 0 0 9 9 re f EMC",
      "/Subtype/Form/BBox[0 0 9 9]/StructParents 0",
    );

    expect(show("/X Do", { 8: marked }, object)).toEqual([]);
    expect(show("/X Do /X Do", { 8: marked }, object)).toEqual([
      "Page 1: it has something with tags that is drawn more than once",
    ]);
  });

  it("adds what files only forgot to say", () => {
    const note = "<</Subtype/Text/Rect[1 1 9 9]/Contents(Hi)/StructParent 1/F 4>>";
    const pdf = withTags("7 0 R", { 7: "<</S/Annot/Pg 3 0 R>>" }, { page: `/Annots[${note}]` });

    expect(problemsOf(pdf)).toEqual([]);

    const { catalog, info, pages } = PdfDocument.load(pdf.save());

    expect(catalog.dict("MarkInfo")?.bool("Marked")).toBe(true);
    expect(catalog.dict("ViewerPreferences")?.bool("DisplayDocTitle")).toBe(true);
    expect(info.getXmp({ name: "dc:title", kind: "Alt" })).toBe("Hello");
    expect(pages[0].dict.name("Tabs")).toBe("S");
  });

  it("does not look at comments that nobody sees", () => {
    const comments = (more: string) =>
      problemsOf(withTags("7 0 R", {}, { page: `/Annots[<</Subtype/Square${more}>>]` }));

    expect(comments("/Rect[1 1 9 9]")).toHaveLength(2);
    expect(comments("/Rect[1 1 9 9]/F 2")).toEqual([]);
    expect(comments("/Rect[1 -99 9 -9]")).toEqual([]);
  });
});

describe('PDF/A with the level "a"', () => {
  it("needs tags, and a text for signs that only a font knows", () => {
    const { pdf, page } = create();

    page.drawText("Hello", { ...AT, font });
    expect(problemsOf(pdf, "PDF/A-3a")).toEqual([]);
    page.drawText("\ue001", { ...AT, font });
    expect(problemsOf(pdf, "PDF/A-3u")).toEqual([]);
    expect(problemsOf(pdf, "PDF/A-3a")).toHaveLength(1);
    expect(problemsOf(PdfDocument.create(), "PDF/A-3a")[0]).toContain("it has no tags");
  });

  it("does not ask for a title, as PDF/UA does", () => {
    const { pdf } = create();

    pdf.info.title = undefined;
    expect(problemsOf(pdf, "PDF/A-2a")).toEqual([]);
    expect(problemsOf(pdf)).toHaveLength(1);
  });
});
