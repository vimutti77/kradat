import { makePdf, makePng, makeTrueType, streamSource } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type Canvas,
  Font,
  type PdfDict,
  PdfDocument,
  type PdfError,
  type PdfPage,
  type PdfRef,
  type PdfStandard,
  PdfString,
} from "kradat";
import { deflateSync } from "node:zlib";

import { verifyStandards } from ".";

const font = Font.load(
  makeTrueType([
    { name: ".notdef", width: 500 },
    { chars: "Helo", width: 600, box: [50, 0, 550, 500] },
    { chars: "\ue001", width: 600, box: [50, 0, 550, 500] },
  ]),
);
const AT = { x: 10, y: 10 };
const BOX = { ...AT, width: 50, height: 20 };
const WORDS = { title: "Hello", language: "en" };

function create(): { pdf: PdfDocument; page: PdfPage } {
  const pdf = PdfDocument.create({ tagged: true });

  pdf.info.title = "Hello";
  pdf.language = "en";

  return { pdf, page: pdf.addPage({ size: { width: 200, height: 100 } }) };
}

/** What Kradat says about a document that cannot follow a standard */
function problemsOf(pdf: PdfDocument, standard: PdfStandard = "PDF/UA-1"): string[] {
  try {
    verifyStandards(pdf, [standard], { title: pdf.info.title ?? "", language: pdf.language ?? "" });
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
    expect(verifyStandards(pdf, ["PDF/A-3a", "PDF/UA-1"], WORDS)).toEqual(["PDF/A-3a", "PDF/UA-1"]);

    const saved = PdfDocument.load(pdf.save());

    expect(saved.standards).toEqual(["PDF/A-3a", "PDF/UA-1"]);
    expect(saved.info.getProperties("http://www.aiim.org/pdfua/ns/id/")).toEqual({ part: "1" });
    verifyStandards(saved, ["PDF/A-2u"]);
    expect(PdfDocument.load(saved.save()).standards).toEqual(["PDF/A-2u"]);
    expect(saved.info.getProperties("http://www.aiim.org/pdfua/ns/id/")).toEqual({});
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
      'The document: it has no title. Give it a "title"',
      'The document: it does not say which language it is in. Give it a "language", such as "en"',
      "The document: it has no tags. Make it with PdfDocument.create({ tagged: true })",
    ]);

    const { pdf } = create();

    pdf.language = "English (US)";
    expect(problemsOf(pdf)).toEqual([
      'The document: "English (US)" is not the code of a language, such as "en" or "pt-BR"',
    ]);
  });

  it("takes the title and the language, which types ask for", () => {
    const pdf = PdfDocument.create({ tagged: true });

    // @ts-expect-error It needs both
    expect(() => verifyStandards(pdf, ["PDF/UA-1"])).toThrow('Give it a "title"');
    // @ts-expect-error The types ask for more
    expect(() => verifyStandards(pdf, ["PDF/UA-1"], { title: "Bill" })).toThrow("language");
    verifyStandards(pdf, ["PDF/UA-1"], { title: "Bill", language: "th" });
    expect([pdf.info.title, pdf.language]).toEqual(["Bill", "th"]);

    // What the document has already is enough where types do not help
    // @ts-expect-error The types ask for more
    expect(verifyStandards(pdf, ["PDF/UA-1"])).toEqual(["PDF/UA-1"]);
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

    page.drawRectangle({ ...BOX, tag: "Figure" });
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

    for (const tag of ["H1", "H2", "H3", "H2", "H1", "H3"] as const) {
      page.drawText("Hello", { ...AT, font, tag });
    }

    expect(problemsOf(pdf)).toEqual([
      'Page 1: there is an "H3" after an "H1". A level is left out',
    ]);
    expect(problemsOf(withTags("7 0 R", { 7: element("H2", "0") }))).toEqual([
      'Page 1: the first title is an "H2", and not an "H1"',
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
    const none = 'Page 1: some of it has no tag. Draw it again, or make it an "Artifact"';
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

  it("needs words for videos and sounds", () => {
    const clip = (more: string) =>
      problemsOf(withTags("7 0 R", { 8: `<</S/MCD${more}>>` }, { catalog: "/Clip 8 0 R" }));

    expect(clip("/CT(video/mp4)/Alt[(en)(How to pay)]")).toEqual([]);
    expect(clip("/CT(video/mp4)/Alt[(en)()]")).toEqual([
      "The document: it has a video or a sound without words for it",
    ]);
    expect(clip("/Alt[(en)(How to pay)]")).toEqual([
      "The document: it has a video or a sound, and does not say of which type the file is",
    ]);
  });

  it("removes roles that say nothing", () => {
    const pdf = withTags(element("LI"), {}, { root: "/RoleMap<</LI/LI/Item/LI>>" });

    // Only that the item is in no list
    expect(problemsOf(pdf)).toHaveLength(1);
    expect(pdf.catalog.dict("StructTreeRoot")?.dict("RoleMap")?.entries()).toHaveLength(1);
    expect(problemsOf(withTags("7 0 R", {}, { root: "/RoleMap<</P/Sect>>" }))).toEqual([
      'The document: it says that the tag "P" is another one',
    ]);
  });

  it("adds what files only forgot to say", () => {
    const note = "<</Subtype/Text/Rect[1 1 9 9]/Contents(Hi)/StructParent 1/F 4>>";
    const pdf = withTags("7 0 R", { 7: "<</S/Annot/Pg 3 0 R>>" }, { page: `/Annots[${note}]` });

    expect(problemsOf(pdf)).toEqual([]);

    const { catalog, info, pages } = PdfDocument.load(pdf.save());

    expect(catalog.dict("MarkInfo")?.bool("Marked")).toBe(true);
    expect(catalog.dict("ViewerPreferences")?.bool("DisplayDocTitle")).toBe(true);
    expect(info.getProperties("http://purl.org/dc/elements/1.1/").title).toBe("Hello");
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

describe("a document that follows only some of the standards", () => {
  const { warn } = console;
  const { NODE_ENV } = process.env;
  let warnings: string[] = [];

  beforeEach(() => {
    warnings = [];
    console.warn = (message: string) => warnings.push(message);
    process.env.NODE_ENV = "production";
  });

  afterEach(() => {
    console.warn = warn;
    process.env.NODE_ENV = NODE_ENV;
  });

  const standardsOf = (pdf: PdfDocument): string[] => PdfDocument.load(pdf.save()).standards;

  it("says so in the file, and as the result", () => {
    const { pdf, page } = create();

    page.annotations.addNote({ ...AT, contents: "" });
    expect(verifyStandards(pdf, ["PDF/A-3a", "PDF/UA-1"], WORDS)).toEqual(["PDF/A-3a"]);
    expect(pdf.standards).toEqual(["PDF/A-3a"]);
    expect(standardsOf(pdf)).toEqual(["PDF/A-3a"]);
    expect(warnings).toEqual([
      "kradat: The document cannot be PDF/UA-1:\n" +
        '- Page 1: it has a comment without words. Set its "contents"\n' +
        "It does not say that it is",
    ]);
  });

  it("is told what is wrong for each of them", () => {
    const { pdf, page } = create();

    page.drawText("Hello", { ...AT, tag: "H2" });
    expect(verifyStandards(pdf, ["PDF/A-3a", "PDF/UA-1"], WORDS)).toEqual([]);
    expect(standardsOf(pdf)).toEqual([]);
    expect(warnings[0].match(/^(?:kradat: )?The document cannot .*$/gm)).toEqual([
      "kradat: The document cannot be PDF/A-3a:",
      "The document cannot be PDF/UA-1:",
    ]);
  });

  it("is looked at again when it is saved", () => {
    const { pdf, page } = create();

    expect(verifyStandards(pdf, ["PDF/A-3a", "PDF/UA-1"], WORDS)).toHaveLength(2);
    page.drawRectangle({ ...BOX, fill: { cmyk: [1, 0, 0, 0] } });
    expect(standardsOf(pdf)).toEqual(["PDF/UA-1"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("The file was saved, but does not say that it is");
  });

  it("goes on with wrong names", () => {
    const { pdf } = create();

    // @ts-expect-error No such list
    expect(verifyStandards(pdf, ["PDF/A-1b", "PDF/UA-1"], WORDS)).toEqual(["PDF/UA-1"]);
    // @ts-expect-error No such list
    expect(verifyStandards(pdf, ["PDF/A-2a", "PDF/A-3u"], WORDS)).toEqual(["PDF/A-2a"]);
    expect(warnings).toHaveLength(2);
  });

  it("can stop to say it", () => {
    const { pdf } = create();

    verifyStandards(pdf, ["PDF/UA-1"], WORDS);
    expect(verifyStandards(pdf, [])).toEqual([]);
    expect(standardsOf(pdf)).toEqual([]);
    expect(warnings).toEqual([]);
  });
});

describe("a picture without words", () => {
  const { warn } = console;
  let warnings: string[] = [];

  beforeEach(() => {
    warnings = [];
    console.warn = (message: string) => warnings.push(message);
  });

  afterEach(() => {
    console.warn = warn;
  });

  const image = makePng({
    ...{ width: 1, height: 1, bits: 8, type: 0, data: deflateSync(Uint8Array.of(0, 0)) },
  });

  it("is decoration, but that could be a mistake", () => {
    const { pdf, page } = create();
    const other = pdf.addPage();

    page.drawImage(image, AT);
    page.drawImage(image, { ...AT, alt: "" });
    page.drawImage(image, { ...AT, tag: "Artifact" });
    page.drawImage(image, { ...AT, alt: "A dot" });
    expect(problemsOf(pdf)).toEqual([]);
    expect(warnings).toEqual([
      'kradat: A picture has no "alt", so screen readers leave it out: page 1. ' +
        'Say what it shows, or that it is decoration, with alt: ""',
    ]);

    // Each of them is told once
    other.drawImage(image, AT);
    page.drawStamp(pdf.createStamp({ width: 9, height: 9 }), AT);
    expect(problemsOf(pdf)).toEqual([]);
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toContain("2 pictures have");
    expect(warnings[1]).toContain("page 1, 2.");
  });

  it("is right in a group that has them, and where somebody says so", () => {
    const { pdf, page } = create();

    page.drawGroup({ ...AT, alt: "A house" }, group => group.drawImage(image, { x: 0, y: 0 }));
    page.drawGroup({ ...AT, tag: "Artifact" }, group => group.drawImage(image, { x: 0, y: 0 }));
    expect(problemsOf(pdf)).toEqual([]);

    const opened = PdfDocument.load(pdf.save(), { autoTag: false });

    opened.pages[0].drawImage(image, AT);
    expect(problemsOf(opened)).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("is counted once in a table, and not at all on a page that is gone", () => {
    const { pdf, page } = create();
    const cell = { draw: (canvas: Canvas) => canvas.drawImage(image, { x: 0, y: 0 }) };

    pdf.addPage().drawImage(image, AT);
    pdf.removePage(1);
    page.drawTable([[cell]], { ...AT, width: 100 });
    expect(problemsOf(pdf)).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("A picture has");
  });

  it("is no matter for PDF/A", () => {
    const { pdf, page } = create();

    page.drawImage(image, AT);
    expect(problemsOf(pdf, "PDF/A-3a")).toEqual([]);
    expect(warnings).toEqual([]);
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

  it("finds the text for such signs in the tags", () => {
    const show = (more: string) => {
      const { pdf, page } = create();

      page.drawText("\ue001", { ...AT, font });
      pdf.save();

      const { dict } = pdf.tags;
      const [paragraph] = dict.array("K")!.map(item => (item as PdfRef).value as PdfDict);

      if (more) {
        (more === "inside" ? paragraph : dict).set("ActualText", PdfString.ofText("Phone"));
      }

      return problemsOf(pdf, "PDF/A-3a");
    };

    expect(show("")).toHaveLength(1);
    expect(show("inside")).toEqual([]);
    expect(show("around")).toEqual([]);
  });

  it("does not ask for a title, as PDF/UA does", () => {
    const { pdf } = create();

    pdf.info.title = undefined;
    expect(problemsOf(pdf, "PDF/A-2a")).toEqual([]);
    expect(problemsOf(pdf)).toHaveLength(1);
  });
});
