import { bytesOf, makePdf, makePng, makeTrueType, streamSource, textOf } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { deflateSync } from "node:zlib";

import { addNote } from "../annotations/add-comments";
import { addLink } from "../annotations/add-link";
import { addAttachment } from "../document/attachments";
import { createPdf } from "../document/create";
import type { PdfDocument } from "../document/document";
import { getXmpProperties } from "../document/info-entries";
import { loadPdf } from "../document/load";
import { extractPages, mergePdfs } from "../document/merge";
import type { PdfPage } from "../document/page";
import { contentStreams } from "../document/page-content";
import { addPage, movePage, removePage } from "../document/pages";
import { protectPdf } from "../document/protect";
import { savePdf } from "../document/save";
import { saveSignedPdf } from "../document/save-signed";
import type { PdfStandard } from "../document/standards";
import { updateInfo } from "../document/update-info";
import { updatePdf } from "../document/update-pdf";
import { loadFont } from "../fonts/font";
import { addTextField } from "../forms/add-field";
import type { Canvas } from "../graphics/canvas";
import { drawGroup } from "../graphics/draw-group";
import { drawImage, drawStamp } from "../graphics/draw-image";
import { drawRectangle } from "../graphics/draw-shapes";
import { drawText } from "../graphics/draw-text";
import { createStamp } from "../graphics/stamp";
import { drawTable, type PlacedTable } from "../graphics/table";
import { addTag } from "../graphics/tags";
import type { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { type PdfDict, PdfName, type PdfRef, type PdfStream, PdfString } from "../syntax/values";
import { setTargetStandards, type StandardList } from "./target-standards";

const font = loadFont(
  makeTrueType([
    { name: ".notdef", width: 500 },
    { chars: "Helo", width: 600, box: [50, 0, 550, 500] },
    { chars: "\ue001", width: 600, box: [50, 0, 550, 500] },
  ]),
);
const AT = { x: 10, y: 10 };
const BOX = { ...AT, width: 50, height: 20 };
const WORDS = { title: "Hello", language: "en" };
const DC = "http://purl.org/dc/elements/1.1/";

function create(): { pdf: PdfDocument; page: PdfPage } {
  const pdf = createPdf({ tagged: true });

  updateInfo(pdf, { title: "Hello" });
  updatePdf(pdf, { language: "en" });

  return { pdf, page: addPage(pdf, { size: { width: 200, height: 100 } }) };
}

/** Save a document with these standards as its target, and give those that it has reached */
function follow(
  pdf: PdfDocument,
  standards: StandardList,
  { title = pdf.info.title, language = pdf.language }: Partial<typeof WORDS> = {},
): readonly string[] {
  updateInfo(pdf, { title });
  updatePdf(pdf, { language });
  setTargetStandards(pdf, standards);
  savePdf(pdf);

  return pdf.standards;
}

/** What Kradat says about a document that cannot follow a standard */
function problemsOf(pdf: PdfDocument, standard: PdfStandard = "PDF/UA-1"): string[] {
  try {
    setTargetStandards(pdf, [standard]);
    savePdf(pdf, { incremental: false });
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
  loadPdf(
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

    drawText(page, { text: "Hello", ...AT }, { font });
    expect(follow(pdf, ["PDF/A-3a", "PDF/UA-1"], WORDS)).toEqual(["PDF/A-3a", "PDF/UA-1"]);

    const saved = loadPdf(savePdf(pdf));

    expect(saved.standards).toEqual(["PDF/A-3a", "PDF/UA-1"]);
    expect(getXmpProperties(saved, "http://www.aiim.org/pdfua/ns/id/")).toEqual({ part: "1" });
    setTargetStandards(saved, ["PDF/A-2u"]);
    expect(loadPdf(savePdf(saved)).standards).toEqual(["PDF/A-2u"]);
    expect(getXmpProperties(saved, "http://www.aiim.org/pdfua/ns/id/")).toEqual({});
    expect(textOf(decodeStream(saved.catalog.stream("Metadata")!).data)).not.toContain("pdfua");
  });

  it("is still right after documents were merged and divided, and pages moved", () => {
    const { pdf, page } = create();
    const size = { width: 200, height: 100 };
    let rest: PlacedTable["rows"] | undefined = [
      ["Hello", { text: "Helo".repeat(12), rowSpan: 2 }],
      ["Hello"],
      ["Helo".repeat(9), "Hello"],
    ];

    drawText(page, { text: "Hello", ...AT }, { font, tag: "H1" });
    addTextField(pdf, { name: "name", page, ...BOX, y: 50 }, { font, label: "Hello" });
    drawText(
      page,
      { text: "Hello", ...AT, y: 80 },
      { font, tag: addTag(addTag(pdf.tags, "P"), "Note") },
    );

    while (rest) {
      ({ rest } = drawTable(
        addPage(pdf, { size }),
        { rows: rest, ...AT },
        { width: 90, height: 70, font, fontSize: 12, splitRows: true },
      ));
    }

    expect(pdf.pages.length).toBeGreaterThan(3);
    expect(problemsOf(pdf)).toEqual([]);

    for (const i of pdf.pages.keys()) {
      expect(problemsOf(extractPages(pdf, [i]))).toEqual([
        "The document: it has no title. Set it with updateInfo()",
      ]);
    }

    const merged = mergePdfs([pdf, savePdf(pdf), extractPages(pdf, [2, 0, 0])]);

    movePage(merged, { page: merged.pages[merged.pages.length - 1], to: 0 });
    expect(follow(merged, ["PDF/A-3a", "PDF/UA-1"], WORDS)).toEqual(["PDF/A-3a", "PDF/UA-1"]);
  });

  it("does not ask for what only archives need", () => {
    const { pdf, page } = create();

    drawRectangle(page, BOX, { fill: { cmyk: [1, 0, 0, 0] } });
    addAttachment(pdf, { name: "notes.txt", data: new Uint8Array(1) });

    expect(problemsOf(pdf)).toEqual([]);
    expect(loadPdf(savePdf(pdf)).catalog.has("OutputIntents")).toBe(false);
    expect(problemsOf(pdf, "PDF/A-2a")).toHaveLength(2);

    const other = (): PdfDocument =>
      withTags(
        "7 0 R",
        {
          8: "<</Length 0/Subtype/Image/Interpolate true/F(a.jpg)>>stream\n\nendstream",
          10: "<</Type/Filespec/UF(a.txt)/EF<</F 11 0 R>>>>",
          11: streamSource("a"),
        },
        {
          content: "/Artifact BMC /X Do EMC",
          page: "/Resources<</XObject<</X 8 0 R>>>>",
          catalog: "/Names<</JavaScript<<>>>>/Files[10 0 R]",
        },
      );
    const access = other();

    expect(problemsOf(access)).toEqual([]);
    expect(problemsOf(other(), "PDF/A-3a")).toEqual([
      "The document: it has JavaScript",
      "The document: some of it is in another file",
    ]);

    // Nothing is changed that is right, and each file has its name in both ways (7.11)
    const [image, attachment] = [8, 10].map(number => access.objects.ref(number).value);

    expect((image as PdfStream).dict.has("Interpolate")).toBe(true);
    expect((attachment as PdfDict).text("F")).toBe("a.txt");
    expect((attachment as PdfDict).has("AFRelationship")).toBe(false);
  });

  it("has nothing in other files, and languages that there are", () => {
    const show = (content: string, more = "") =>
      problemsOf(
        withTags(
          "7 0 R",
          { 8: streamSource("", `/Subtype/Form/BBox[0 0 9 9]${more}`) },
          {
            content,
            page: "/Resources<</XObject<</X 8 0 R>>>>",
          },
        ),
      );
    const wrong = 'Page 1: "ไทย" is not the code of a language, such as "en" or "pt-BR"';

    expect(show("/X Do")).toEqual([]);
    expect(show("/X Do", "/Ref<<>>")).toEqual(["Page 1: a part of it is in another file"]);
    expect(show("/Span<</Lang(??)>>BDC EMC")).toEqual([wrong.replace("ไทย", "??")]);
    expect(problemsOf(withTags(element("P", "", "/Lang(??)")))).toEqual([
      wrong.replace("ไทย", "??"),
    ]);
    expect(problemsOf(withTags("7 0 R", {}, { catalog: "/MarkInfo<</Suspects true>>" }))).toEqual([
      "The document: the program that made it was not sure about its tags",
    ]);
  });

  it("needs tags, a title and a language", () => {
    const empty = createPdf();

    addPage(empty);
    expect(problemsOf(empty)).toEqual([
      "The document: it has no title. Set it with updateInfo()",
      'The document: it does not say which language it is in. Set it with updatePdf(), such as to "en"',
      "The document: it has no tags. Create it with createPdf({ tagged: true })",
    ]);

    const { pdf } = create();

    updatePdf(pdf, { language: "English (US)" });
    expect(problemsOf(pdf)).toEqual([
      'The document: "English (US)" is not the code of a language, such as "en" or "pt-BR"',
    ]);
  });

  it("needs a title and a language, also if they come later", () => {
    const pdf = createPdf({ tagged: true });

    addPage(pdf);
    setTargetStandards(pdf, ["PDF/UA-1"]);
    expect(() => savePdf(pdf)).toThrow("Set it with updateInfo()");
    updateInfo(pdf, { title: "Bill" });
    expect(() => savePdf(pdf)).toThrow("Set it with updatePdf()");
    updatePdf(pdf, { language: "th" });
    savePdf(pdf);
    expect(pdf.standards).toEqual(["PDF/UA-1"]);
  });

  it("keeps titles in several languages", () => {
    const pdf = withTags("7 0 R");

    pdf.info.createXmp();

    const stream = pdf.catalog.stream("Metadata")!;
    const xml = (): string => new TextDecoder().decode(decodeStream(stream).data);
    const describe = (more: string): void =>
      stream.setData(
        new TextEncoder().encode(
          `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="${DC}">` +
            `${more}</rdf:Description></rdf:RDF>`,
        ),
      );

    // Only the older place has it
    describe("");
    follow(pdf, ["PDF/UA-1"], WORDS);
    expect(getXmpProperties(pdf, DC).title).toBe("Hello");

    describe(
      '<dc:title><rdf:Alt><rdf:li xml:lang="x-default">Hello</rdf:li><rdf:li xml:lang="th">สวัสดี</rdf:li></rdf:Alt></dc:title>',
    );
    follow(pdf, ["PDF/UA-1"], WORDS);
    expect(xml()).toContain("สวัสดี");
    follow(pdf, ["PDF/UA-1"], { ...WORDS, title: "Bye" });
    expect(xml()).not.toContain("สวัสดี");
    expect(problemsOf(withTags("7 0 R", { 9: "<</Title( )>>" }))).toEqual([
      "The document: it has no title. Set it with updateInfo()",
    ]);
  });

  it("can have a password, if screen readers can read it", () => {
    const { pdf } = create();
    const secret = { userPassword: "secret" };

    protectPdf(pdf, { ...secret, algorithm: "aes-128", permissions: { copy: false } });
    expect(problemsOf(pdf)).toEqual([]);
    protectPdf(pdf, { ...secret, algorithm: "aes-128", permissions: { accessibility: false } });
    expect(problemsOf(pdf)).toEqual(["The document: its protection does not allow screen readers"]);
    protectPdf(pdf, secret);
    expect(problemsOf(pdf)).toEqual([
      'The document: its protection is newer than PDF/UA-1. Use "aes-128"',
    ]);
    expect(problemsOf(pdf, "PDF/A-2a")).toEqual([
      "The document: it is protected. Remove the protection with unprotectPdf()",
    ]);
  });

  it("needs fonts in the file", () => {
    const { pdf, page } = create();

    drawText(page, { text: "Hello", ...AT });
    expect(problemsOf(pdf)).toEqual([
      "Page 1: the font Helvetica is not embedded. Draw the text with a font from loadFont()",
    ]);
  });

  it("needs words for what is not text", () => {
    const { pdf, page } = create();
    const place = { page, ...BOX };

    drawRectangle(page, BOX, { tag: "Figure" });
    addNote(page, { ...AT, contents: "" });
    addLink(page, { area: BOX, target: { page } });
    addTextField(pdf, { name: "name", ...place }, { font });

    expect(problemsOf(pdf)).toEqual([
      'Page 1: it has an image without alternative text. Describe the image with "alt", or use alt: "" for decoration',
      'Page 1: it has a comment without a text. Set its "contents"',
      'Page 1: it has a link that does not say where it leads to. Set its "contents"',
      'Page 1: the form field "name" has no "label"',
    ]);
  });

  it("takes words from the tags, too", () => {
    const show = (page: string, tag: string) =>
      problemsOf(
        withTags(
          "7 0 R",
          { 7: tag },
          { page: `/Annots[<</StructParent 1/Rect[1 1 9 9]${page}>>]` },
        ),
      );
    const field = "/Subtype/Widget/FT/Tx/T(a)";

    expect(show(field, "<</S/Form/P 6 0 R/K<</Type/OBJR>>/Alt(Name)>>")).toEqual([]);
    expect(show(field, "<</S/Form/P 6 0 R/K<</Type/OBJR>>>>")).toEqual([
      'Page 1: the form field "a" has no "label"',
    ]);
    expect(show("/Subtype/Square", "<</S/Annot/P 6 0 R/Alt(A box)>>")).toEqual([]);
    expect(show("/Subtype/Square", "<</S/Annot/P 6 0 R>>")).toHaveLength(1);
    // A field can have its name and its label above it
    expect(
      show("/Subtype/Widget/Parent<</FT/Tx/T(a)/TU(Name)>>", "<</S/Form/P 6 0 R/K<</Type/OBJR>>>>"),
    ).toEqual([]);
    expect(problemsOf(withTags(element("Figure", "", "/ActualText(1/2)")))).toEqual([]);
    expect(problemsOf(withTags(element("Formula")))).toEqual([
      'Page 1: it has a formula without alternative text. Describe the formula with "alt"',
    ]);
  });

  it("has comments, links and fields with tags of their kind", () => {
    const show = (page: string, tag = "P") =>
      problemsOf(
        withTags(
          "7 0 R",
          { 7: `<</S/${tag}/P 6 0 R/K 0>>` },
          {
            page: `/Annots[<</StructParent 1/Contents(Hi)/TU(Name)/T(a)/Rect[1 1 9 9]${page}>>]`,
          },
        ),
      );

    expect(show("/Subtype/Link", "Link")).toEqual([]);
    expect(show("/Subtype/Link")).toEqual(["Page 1: it has a link without a tag"]);
    expect(show("/Subtype/Widget")).toEqual(["Page 1: it has a form field without a tag"]);
    expect(show("/Subtype/Circle")).toEqual(["Page 1: it has a comment without a tag"]);
    expect(show("/Subtype/TrapNet")).toEqual(["Page 1: it has a layer for a printer, a TrapNet"]);
    expect(show("/Subtype/PrinterMark")).toEqual([
      "Page 1: it has a mark for a printer with a tag",
    ]);
    expect(show("/Subtype/PrinterMark/StructParent 9")).toEqual([]);
  });

  it("does not have a form in the format XFA, which only few programs show", () => {
    const form = (more: string) =>
      problemsOf(
        withTags(
          "7 0 R",
          {
            8: streamSource("<config><dynamicRender>required</dynamicRender></config>"),
            10: streamSource("<config/>"),
          },
          { catalog: more },
        ),
      );
    const wrong = ["The document: its form is in the format XFA"];

    expect(form("/AcroForm<</XFA[(config)8 0 R]>>")).toEqual(wrong);
    expect(form("/AcroForm<</XFA 8 0 R>>")).toEqual(wrong);
    expect(form("/NeedsRendering true")).toEqual(wrong);
    // This one has all of its fields, also for programs that do not know XFA
    expect(form("/AcroForm<</XFA 10 0 R>>")).toEqual([]);
  });

  it("has titles without gaps between their levels", () => {
    const { pdf, page } = create();

    for (const tag of ["H1", "H2", "H3", "H2", "H1", "H3"] as const) {
      drawText(page, { text: "Hello", ...AT }, { font, tag });
    }

    expect(problemsOf(pdf)).toEqual([
      'Page 1: there is an "H3" after an "H1", so a level is missing',
    ]);
    expect(problemsOf(withTags("7 0 R", { 7: element("H2", "0") }))).toEqual([
      'Page 1: the first heading is an "H2", and not an "H1"',
    ]);
    expect(problemsOf(withTags(`${element("H1")}${element("H")}`))).toEqual([
      "The document: only some of its headings have a level",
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
    // Two cells are in the same place
    expect(table(cell() + cell("/RowSpan 2"), cell("/ColSpan 2"))).toEqual([wrong]);
    expect(table(cell("/ColSpan 2000000000"))).toEqual([]);
    expect(table(element("TH") + cell())).toEqual([
      "Page 1: the header cells of a table do not say if they are for a row or for a column",
    ]);
  });

  it("has titles, notes and groups of rows at their places", () => {
    const show = (type: string, ...kids: string[]) =>
      problemsOf(withTags(element(type, kids.map(kid => element(kid)).join(""))));

    expect(show("Table", "Caption", "THead", "TBody", "TFoot")).toEqual([]);
    expect(show("Table", "TBody", "Caption")).toEqual([]);
    expect(show("Table", "THead", "Caption", "TBody")).toEqual([
      "Page 1: the caption of a table is not at its beginning or end",
    ]);
    expect(show("Table", "THead", "THead", "TBody")).toEqual([
      "Page 1: a table has more than one head, foot or caption",
    ]);
    expect(show("Table", "THead")).toEqual([
      'Page 1: a table has the tag "THead" or "TFoot", but no "TBody"',
    ]);
    expect(show("L", "Caption", "LI")).toEqual([]);
    expect(show("L", "LI", "Caption")).toEqual([
      "Page 1: the caption of a list is not at its beginning",
    ]);
    expect(show("Sect", "H", "H")).toEqual([
      "Page 1: a part of it has more than one heading without a level",
    ]);

    const note = "Page 1: it has a note without an ID of its own";
    const withId = (id: string) => element("Note", "", `/ID(${id})`);

    expect(problemsOf(withTags(withId("a") + withId("b")))).toEqual([]);
    expect(problemsOf(withTags(withId("a") + withId("a")))).toEqual([note]);
    expect(show("P", "Note")).toEqual([note]);
  });

  it("has form fields that share their tag with nothing", () => {
    const wrong = "Page 1: it has a form field that shares its tag with something else";
    const show = (kids: string, more = "") => problemsOf(withTags(element("Form", kids, more)));
    const field = "<</Type/OBJR/Obj 9 0 R>>";

    expect(show(field)).toEqual([]);
    expect(show(field + field)).toEqual([wrong]);
    expect(show(`${field}0`)).toEqual([wrong]);
    // It says which kind of field it is, for a form that people fill in on paper
    expect(show(`${field}0`, "/A<</O/PrintField/Role/tv>>")).toEqual([]);
  });

  it("knows what cells say about others", () => {
    const table = (head: string, cell: string, root = "") =>
      problemsOf(
        withTags(
          element("Table", element("TR", element("TH", "", head) + element("TD", "", cell))),
          {},
          { root },
        ),
      );

    expect(table("", "")).toHaveLength(1);
    expect(table("/A<</O/Table/Scope/Row>>", "")).toEqual([]);
    expect(table("/A[<</O/Layout>><</O/Table/Scope/Row>>]", "")).toEqual([]);
    expect(table("", "/A<</O/Table/Headers[(a)]>>")).toEqual([]);
    expect(table("/C/Title", "", "/ClassMap<</Title<</O/Table/Scope/Column>>>>")).toEqual([]);
  });

  it("finds the page of a tag that does not say it", () => {
    const item = `<</S/LI/P 6 0 R/K[${element("LBody")}]>>`;

    expect(problemsOf(withTags(item))).toEqual([
      'Page 1: the tag "LI" is in "Document", and not in "L"',
    ]);
  });

  it("does not go on forever in damaged files", () => {
    const pdf = withTags("7 0 R 7 0 R", { 7: "<</S/Sect/P 6 0 R/Pg 3 0 R/K[7 0 R 7 0 R 6 0 R]>>" });

    expect(problemsOf(pdf)).toEqual([]);
  });

  it("has tags where they can be, with names that programs know", () => {
    expect(problemsOf(withTags(element("Table", element("P"))))).toEqual([
      'Page 1: the tag "P" cannot be in "Table"',
    ]);
    expect(problemsOf(withTags(element("LI")))).toEqual([
      'Page 1: the tag "LI" is in "Document", and not in "L"',
    ]);
    expect(problemsOf(withTags(element("Chapter")))).toEqual([
      'Page 1: the tag "Chapter" is not a standard one, and the document does not say what it means',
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
    const none =
      'Page 1: some of its content has no tag. Draw it again, or mark it as an "Artifact"';
    const form = (more = "") => streamSource("0 0 9 9 re f", `/Subtype/Form/BBox[0 0 9 9]${more}`);
    const object = "/Resources<</XObject<</X 8 0 R>>>>";

    expect(show("/P<</MCID 0>>BDC 0 0 9 9 re f EMC /Artifact BMC 0 0 9 9 re f EMC")).toEqual([]);
    expect(show("0 0 9 9 re W n BT ET () Tj")).toEqual([]);
    expect(show("0 0 9 9 re f")).toEqual([none]);
    expect(show("BT (a) Tj ET")).toContain(none);
    expect(show("BT [(a) 9] TJ ET")).toContain(none);
    expect(
      show("/P/M BDC 0 0 9 9 re f EMC", {}, "/Resources<</Properties<</M<</MCID 0>>>>>>"),
    ).toEqual([]);
    // No element has this number
    expect(show("/P<</MCID 1>>BDC 0 0 9 9 re f EMC")).toEqual([none]);
    expect(show("/P<</MCID 0>>BDC /Artifact BMC 0 0 9 9 re f EMC EMC")).toEqual([
      "Page 1: it has an artifact inside a tag, or a tag inside an artifact",
    ]);
    expect(show("/X Do", { 8: form() }, object)).toEqual([none]);
    expect(show("/P<</MCID 0>>BDC /X Do /X Do EMC", { 8: form() }, object)).toEqual([]);
    expect(show("/X Do", { 8: "<</Length 0/Subtype/Image>>stream\n\nendstream" }, object)).toEqual([
      none,
    ]);

    // Old forms use what the page has, and others have their own
    const inner = (more: string) => ({
      8: streamSource(
        "/P/M BDC 0 0 9 9 re f EMC",
        `/Subtype/Form/BBox[0 0 9 9]/StructParents 0${more}`,
      ),
    });
    const outer = "/Resources<</XObject<</X 8 0 R>>/Properties<</M<</MCID 0>>>>>>";

    expect(show("/X Do", inner(""), outer)).toEqual([]);
    expect(show("/X Do", inner("/Resources<</Properties<</M<</MCID 5>>>>>>"), outer)).toEqual([
      none,
    ]);

    const marked = streamSource(
      "/P<</MCID 0>>BDC 0 0 9 9 re f EMC",
      "/Subtype/Form/BBox[0 0 9 9]/StructParents 0",
    );

    expect(show("/X Do", { 8: marked }, object)).toEqual([]);
    expect(show("/X Do /X Do", { 8: marked }, object)).toEqual([
      "Page 1: it has tagged content that is drawn more than once",
    ]);
  });

  it("needs words for videos and sounds", () => {
    const clip = (more: string) =>
      problemsOf(withTags("7 0 R", { 8: `<</S/MCD${more}>>` }, { catalog: "/Clip 8 0 R" }));

    expect(clip("/CT(video/mp4)/Alt[(en)(How to pay)]")).toEqual([]);
    expect(clip("/CT(video/mp4)/Alt[(en)()]")).toEqual([
      "The document: it has a video or a sound without alternative text",
    ]);
    expect(clip("/Alt[(en)(How to pay)]")).toEqual([
      "The document: it has a video or a sound, but not the type of its file",
    ]);
    // PDF/A allows no such actions, and says nothing about the words
    expect(
      problemsOf(withTags("7 0 R", { 8: "<</S/MCD>>" }, { catalog: "/Clip 8 0 R" }), "PDF/A-3a"),
    ).toEqual([]);
  });

  it("removes roles that say nothing", () => {
    const pdf = withTags(element("LI"), {}, { root: "/RoleMap<</LI/LI/Item/LI>>" });

    // Only that the item is in no list
    expect(problemsOf(pdf)).toHaveLength(1);
    expect(pdf.catalog.dict("StructTreeRoot")?.dict("RoleMap")?.entries()).toHaveLength(1);
    expect(problemsOf(withTags("7 0 R", {}, { root: "/RoleMap<</P/Sect>>" }))).toEqual([
      'The document: it gives the standard tag "P" another meaning',
    ]);
  });

  it("adds what files only forgot to say", () => {
    const note = "<</Subtype/Text/Rect[1 1 9 9]/Contents(Hi)/StructParent 1/F 4>>";
    const pdf = withTags("7 0 R", { 7: "<</S/Annot/Pg 3 0 R>>" }, { page: `/Annots[${note}]` });

    expect(problemsOf(pdf)).toEqual([]);

    const again = loadPdf(savePdf(pdf));
    const { catalog, pages } = again;

    expect(catalog.dict("MarkInfo")?.bool("Marked")).toBe(true);
    expect(catalog.dict("ViewerPreferences")?.bool("DisplayDocTitle")).toBe(true);
    expect(getXmpProperties(again, DC).title).toBe("Hello");
    // The one that the element is in
    expect((pdf.objects.ref(7).value as PdfDict).dict("P")?.name("S")).toBe("Document");
    expect(pages[0].dict.name("Tabs")).toBe("S");
  });

  it("does not look at comments that nobody sees", () => {
    const comments = (more: string) =>
      problemsOf(withTags("7 0 R", {}, { page: `/Annots[<</Subtype/Square${more}>>]` }));

    expect(comments("/Rect[1 1 9 9]")).toHaveLength(2);
    expect(comments("/Rect[1 1 9 9]/F 2")).toEqual([]);
    expect(comments("/Rect[1 -99 9 -9]")).toEqual([]);

    // The part of the page that people see can be smaller, and can stand above the page
    const cropped = withTags(
      "7 0 R",
      { 2: "<</Type/Pages/Kids[3 0 R]/Count 1/CropBox[50 0 99 99]>>" },
      {
        page: "/Annots[<</Subtype/Square/Rect[1 1 9 9]>>]",
      },
    );

    expect(problemsOf(cropped)).toEqual([]);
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

  const standardsOf = (pdf: PdfDocument): readonly string[] => loadPdf(savePdf(pdf)).standards;

  it("says so in the file, and in the document that was saved", () => {
    const { pdf, page } = create();

    addNote(page, { ...AT, contents: "" });
    expect(follow(pdf, ["PDF/A-3a", "PDF/UA-1"], WORDS)).toEqual(["PDF/A-3a"]);
    expect(standardsOf(pdf)).toEqual(["PDF/A-3a"]);
    expect(warnings).toEqual([
      "kradat: The document does not follow PDF/UA-1:\n" +
        '- Page 1: it has a comment without a text. Set its "contents"\n' +
        "The file does not say that it does",
    ]);
  });

  it("is told what is wrong for each of them", () => {
    const { pdf, page } = create();

    drawText(page, { text: "Hello", ...AT }, { tag: "H2" });
    expect(follow(pdf, ["PDF/A-3a", "PDF/UA-1"], WORDS)).toEqual([]);
    expect(standardsOf(pdf)).toEqual([]);
    expect(warnings[0].match(/^(?:kradat: )?The document does not follow .*$/gm)).toEqual([
      "kradat: The document does not follow PDF/A-3a:",
      "The document does not follow PDF/UA-1:",
    ]);
  });

  it("is looked at each time that it is saved", () => {
    const { pdf, page } = create();

    expect(follow(pdf, ["PDF/A-3a", "PDF/UA-1"], WORDS)).toHaveLength(2);
    drawRectangle(page, BOX, { fill: { cmyk: [1, 0, 0, 0] } });
    expect(standardsOf(pdf)).toEqual(["PDF/UA-1"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("The file does not say that it does");
  });

  // The metadata had another order after the second time, which was a change behind the signature
  it("changes nothing in a signed file that is saved again", async () => {
    const { pdf, page } = create();
    const parts = {
      entries: { Filter: PdfName.of("Adobe.PPKLite") },
      size: 9,
      sign: async () => new Uint8Array(9),
    };

    drawText(page, { text: "Hello", ...AT }, { font });
    setTargetStandards(pdf, ["PDF/A-3a", "PDF/UA-1"]);

    const signed = await saveSignedPdf(pdf, parts);

    expect(pdf.standards).toEqual(["PDF/A-3a", "PDF/UA-1"]);
    expect(savePdf(pdf)).toEqual(signed);
  });

  it("depends on how a signed file is saved", async () => {
    const { pdf } = create();
    const parts = {
      entries: { Filter: PdfName.of("Adobe.PPKLite") },
      size: 9,
      sign: async () => new Uint8Array(9),
    };
    const signed = await saveSignedPdf(pdf, parts);
    const again = loadPdf(signed);

    expect(follow(again, ["PDF/A-3a", "PDF/UA-1"], WORDS)).toHaveLength(2);
    // Only an archive needs signatures that are still right
    expect(loadPdf(savePdf(again, { incremental: false })).standards).toEqual(["PDF/UA-1"]);

    // Changes come behind a signed file, which keeps its version then
    const newer = loadPdf(bytesOf(textOf(signed).replace("%PDF-1.7", "%PDF-2.0")));

    expect(follow(newer, ["PDF/UA-1"], WORDS)).toEqual([]);
  });

  it("goes on with wrong names", () => {
    const { pdf } = create();

    // @ts-expect-error No such list
    expect(follow(pdf, ["PDF/A-1b", "PDF/UA-1"], WORDS)).toEqual(["PDF/UA-1"]);
    // @ts-expect-error No such list
    expect(follow(pdf, ["PDF/A-2a", "PDF/A-3u"], WORDS)).toEqual(["PDF/A-2a"]);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain("Kradat can only create");
    expect(warnings[0]).toContain("The file will not say that it does");
  });

  it("can stop to say it", () => {
    const { pdf } = create();

    follow(pdf, ["PDF/UA-1"], WORDS);
    expect(follow(pdf, [])).toEqual([]);
    expect(standardsOf(pdf)).toEqual([]);
    expect(warnings).toEqual([]);
  });
});

describe("a picture without words", () => {
  const image = makePng({
    ...{ width: 1, height: 1, bits: 8, type: 0, data: deflateSync(Uint8Array.of(0, 0)) },
  });
  const problem = (page: number) =>
    `Page ${page}: it has an image without alternative text. Describe the image with "alt", or use alt: "" for decoration`;

  it("is a mistake, unless somebody says that it is decoration", () => {
    const { pdf, page } = create();

    drawImage(page, { image, ...AT }, { alt: "" });
    drawImage(page, { image, ...AT }, { tag: "Artifact" });
    drawImage(page, { image, ...AT }, { alt: "A dot" });
    expect(problemsOf(pdf)).toEqual([]);

    // These were decoration, and only a warning
    drawImage(page, { image, ...AT });
    drawStamp(addPage(pdf), { stamp: createStamp(pdf, { width: 9, height: 9 }), ...AT });
    expect(problemsOf(pdf)).toEqual([problem(1), problem(2)]);
    // PDF/A only recommends the words, for its level "a" (ISO 19005-2, 6.7.5)
    expect(problemsOf(pdf, "PDF/A-3a")).toEqual([problem(1), problem(2)]);
    expect(problemsOf(pdf, "PDF/A-3u")).toEqual([]);
  });

  it("is right in a group that has them, and where somebody says so", () => {
    const { pdf, page } = create();

    drawGroup(page, { ...AT, alt: "A house" }, group => drawImage(group, { image, x: 0, y: 0 }));
    drawGroup(page, { ...AT, tag: "Artifact" }, group => drawImage(group, { image, x: 0, y: 0 }));
    expect(problemsOf(pdf)).toEqual([]);

    const opened = loadPdf(savePdf(pdf), { autoTag: false });

    drawImage(opened.pages[0], { image, ...AT });
    expect(problemsOf(opened)).toEqual([]);
  });

  it("is a mistake in a cell, but not on a page that is gone", () => {
    const { pdf, page } = create();
    const cell = { draw: (canvas: Canvas) => drawImage(canvas, { image, x: 0, y: 0 }) };

    drawImage(addPage(pdf), { image, ...AT });
    removePage(pdf, pdf.pages[1]);
    expect(problemsOf(pdf)).toEqual([]);

    drawTable(page, { rows: [[cell]], ...AT }, { width: 100 });
    expect(problemsOf(pdf)).toEqual([problem(1)]);
  });
});

describe('PDF/A with the level "a"', () => {
  it("needs tags, and a text for signs that only a font knows", () => {
    const { pdf, page } = create();

    drawText(page, { text: "Hello", ...AT }, { font });
    expect(problemsOf(pdf, "PDF/A-3a")).toEqual([]);
    drawText(page, { text: "\ue001", ...AT }, { font });
    expect(problemsOf(pdf, "PDF/A-3u")).toEqual([]);
    expect(problemsOf(pdf, "PDF/A-3a")).toHaveLength(1);

    const other = createPdf();

    addPage(other);
    expect(problemsOf(other, "PDF/A-3a")[0]).toContain("it has no tags");
  });

  it("finds the text for such signs in the tags", () => {
    const show = (more: string) => {
      const { pdf, page } = create();

      drawText(page, { text: "\ue001", ...AT }, { font });
      savePdf(pdf);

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

  it("finds the text for such signs in the content", () => {
    const { pdf, page } = create();

    drawText(page, { text: "\ue001", ...AT }, { font });
    savePdf(pdf);

    const read = (stream: PdfStream): string => textOf(decodeStream(stream).data);
    const stream = contentStreams(page.dict).find(part => /T[jJ]/.test(read(part)))!;
    const content = read(stream);
    const show = (text: string) => {
      stream.setData(bytesOf(text));

      return problemsOf(pdf, "PDF/A-3a");
    };

    expect(show(`/Span<</ActualText(Phone)>>BDC ${content} EMC`)).toEqual([]);
    expect(show(`/Span<</ActualText(Phone)>>BDC EMC ${content}`)).toHaveLength(1);
  });

  it("does not ask for a title, as PDF/UA does", () => {
    const { pdf } = create();

    updateInfo(pdf, { title: null });
    expect(problemsOf(pdf, "PDF/A-2a")).toEqual([]);
    expect(problemsOf(pdf)).toHaveLength(1);
  });
});
