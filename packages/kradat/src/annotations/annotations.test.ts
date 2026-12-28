import { makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { PdfDocument } from "../document/document";
import { pageContent } from "../document/page-content";
import type { Box } from "../graphics/matrix";
import { decodeStream } from "../syntax/filters";
import { PdfDict, PdfName, PdfStream } from "../syntax/values";
import type { PdfLink, PdfTextMarkup } from "./annotation";

/** A page of 200 × 100 with annotations, which are the objects from 10 on */
function withAnnotations(
  sources: string[],
  { page = "", objects = {} }: { page?: string; objects?: Record<number, string> } = {},
): PdfDocument {
  const annotations = sources.map((source, i) => [10 + i, `<</Type/Annot${source}>>`] as const);

  return PdfDocument.load(
    makePdf({
      objects: {
        ...ONE_PAGE,
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]${page}/Annots[${annotations
          .map(([num]) => `${num} 0 R`)
          .join(" ")}]>>`,
        ...Object.fromEntries(annotations),
        ...objects,
      },
    }),
  );
}

const only = (pdf: PdfDocument) => [...pdf.pages[0].annotations][0];

/** The numbers do not have to be the same to the last digit */
const rounded = ({ x, y, width, height }: Box): number[] =>
  [x, y, width, height].map(value => Math.round(value * 100) / 100);

const SQUARE = streamSource("0 0 10 10 re f", "/BBox[0 0 10 10]");

/** What flattening adds to an empty page */
function flattened(pdf: PdfDocument): string[] {
  const [page] = pdf.pages;

  page.annotations.flatten();
  pdf.save();

  return textOf(pageContent(page.dict)).split("\n").filter(Boolean);
}

describe("reading annotations", () => {
  it("tells what they are", () => {
    const pdf = withAnnotations([
      "/Subtype/Text/Rect[10 20 30 40]/Contents(Hello)/T(Somchai)/C[1 0 0]/M(D:20260102030405Z)",
      "/Subtype/FreeText/Rect[0 0 1 1]",
      "/Subtype/StrikeOut/Rect[0 0 1 1]",
      "/Subtype/PolyLine/Rect[0 0 1 1]",
    ]);
    const annotations = [...pdf.pages[0].annotations];
    const [note] = annotations;

    expect(annotations.map(({ type }) => type)).toEqual([
      "note",
      "textBox",
      "strikeout",
      "polyLine",
    ]);
    expect(note.box).toEqual({ x: 10, y: 60, width: 20, height: 20 });
    expect(note.contents).toBe("Hello");
    expect(note.author).toBe("Somchai");
    expect(note.color).toEqual({ rgb: [1, 0, 0] });
    expect(note.modified).toEqual(new Date("2026-01-02T03:04:05Z"));
    expect(note.visible).toBe(true);
  });

  it("gives positions on what people see", () => {
    const pdf = withAnnotations(["/Subtype/Text/Rect[30 20 50 30]"], {
      page: "/Rotate 90/CropBox[10 10 110 60]",
    });

    expect(pdf.pages[0].width).toBe(50);
    expect(only(pdf).box).toEqual({ x: 10, y: 20, width: 10, height: 20 });
  });

  it("leaves out form fields and the windows of comments", () => {
    const pdf = withAnnotations([
      "/Subtype/Text/Rect[0 0 9 9]",
      "/Subtype/Popup/Rect[0 0 9 9]/Parent 10 0 R",
      "/Subtype/Widget/Rect[0 0 9 9]",
      "",
    ]);

    expect(pdf.pages[0].annotations.size).toBe(1);
  });

  it("gives the same object each time", () => {
    const pdf = withAnnotations(["/Subtype/Text/Rect[0 0 9 9]"]);

    expect(only(pdf)).toBe(only(pdf));
  });

  it("reads where links lead to", () => {
    const pdf = withAnnotations([
      "/Subtype/Link/Rect[0 0 9 9]/A<</S/URI/URI(https://example.com/)>>",
      "/Subtype/Link/Rect[0 0 9 9]/A<</S/GoTo/D[3 0 R/XYZ 0 70 null]>>",
      "/Subtype/Link/Rect[0 0 9 9]/Dest[3 0 R/Fit]",
      "/Subtype/Link/Rect[0 0 9 9]/A<</S/Launch>>",
    ]);
    const links = [...pdf.pages[0].annotations] as PdfLink[];
    const [page] = pdf.pages;

    expect(links.map(({ url }) => url)).toEqual([
      "https://example.com/",
      undefined,
      undefined,
      undefined,
    ]);
    expect(links[1].destination).toEqual({ page, x: 0, y: 30 });
    expect(links[2].destination).toEqual({ page, fit: "page" });
    expect(links[3].destination).toBeUndefined();
  });

  it("finds the corners of marked text in any order", () => {
    const order = {
      // As all programs do it: both ends of the top, and then of the bottom
      usual: "10 50 90 50 10 40 90 40",
      // As the specification says: around it, from the bottom left
      around: "10 40 90 40 90 50 10 50",
      bottomFirst: "10 40 90 40 10 50 90 50",
    };

    for (const points of Object.values(order)) {
      const pdf = withAnnotations([`/Subtype/Highlight/Rect[10 40 90 50]/QuadPoints[${points}]`]);

      expect((only(pdf) as PdfTextMarkup).quads).toEqual([
        [
          { x: 10, y: 50 },
          { x: 90, y: 50 },
          { x: 90, y: 60 },
          { x: 10, y: 60 },
        ],
      ]);
    }
  });
});

describe("adding annotations", () => {
  const newPage = (rotation?: 90) =>
    PdfDocument.create().addPage({ size: { width: 200, height: 100 }, rotation });

  it("adds links to web addresses and places", () => {
    const page = newPage();
    const web = page.annotations.addLink(
      { x: 10, y: 10, width: 50, height: 20 },
      { url: "https://example.com/" },
    );
    const place = page.annotations.addLink({ x: 0, y: 0, width: 5, height: 5 }, { page, y: 40 });

    expect(web.url).toBe("https://example.com/");
    expect(web.dict.numbers("Rect")).toEqual([10, 70, 60, 90]);
    // Viewers draw a frame if this is missing
    expect(web.dict.numbers("Border")).toEqual([0, 0, 0]);
    expect(place.destination).toEqual({ page, y: 40 });
    expect(page.annotations.size).toBe(2);

    place.setTarget({ url: "https://example.org/" });

    expect(place.destination).toBeUndefined();
    expect(place.url).toBe("https://example.org/");
  });

  it("writes web addresses in ASCII", () => {
    const page = newPage();
    const area = { x: 0, y: 0, width: 5, height: 5 };
    const urlFor = (url: string) =>
      textOf(page.annotations.addLink(area, { url }).dict.dict("A")!.string("URI")!.bytes);

    expect(urlFor("https://example.com/ค้น หา?a=%20b")).toBe(
      "https://example.com/%E0%B8%84%E0%B9%89%E0%B8%99%20%E0%B8%AB%E0%B8%B2?a=%20b",
    );
    expect(urlFor("https://ไทย.example/")).toBe("https://xn--o3cw4h.example/");
    expect(urlFor("page.html?q=น้ำ")).toBe("page.html?q=%E0%B8%99%E0%B9%89%E0%B8%B3");
  });

  it("marks text that was found, on all of its lines", () => {
    const page = newPage();

    page.drawText("Read this\nand that", { x: 10, y: 10 });

    const [match] = page.readText().find("this and");
    const { quads, contents, box, type } = page.annotations.addMarkup(match, {
      contents: "Really",
    });

    expect(type).toBe("highlight");
    expect(contents).toBe("Really");
    expect(quads).toHaveLength(2);
    expect(rounded(box)).toEqual(rounded(match.box));
    expect(page.readText().textIn({ quads })).toBe("this\nand");
  });

  it("writes the corners in the order that programs expect", () => {
    const page = newPage();
    const { dict } = page.annotations.addMarkup({ x: 10, y: 50, width: 80, height: 10 });

    expect(dict.numbers("QuadPoints")).toEqual([10, 50, 90, 50, 10, 40, 90, 40]);
  });

  it("draws every kind in a way of its own", () => {
    const page = newPage();
    const area = { x: 10, y: 50, width: 40, height: 10 };
    const styles = ["highlight", "underline", "strikeout", "squiggly"] as const;
    const looks = styles.map(style => page.annotations.addMarkup(area, { style }).dict);

    page.context.settle();

    const contents = looks.map(dict => textOf(decodeStream(dict.dict("AP")!.stream("N")!).data));

    expect(looks.map(dict => dict.name("Subtype"))).toEqual([
      "Highlight",
      "Underline",
      "StrikeOut",
      "Squiggly",
    ]);
    expect(new Set(contents).size).toBe(4);
    // Text under a highlight stays as dark as it is
    expect(looks[0].dict("AP")!.dict("N")!.dict("Resources")!.dict("ExtGState")!.size).toBe(1);
  });

  it("stands upright on turned pages", () => {
    const page = newPage(90);
    const box = { x: 10, y: 20, width: 40, height: 10 };
    const { dict } = page.annotations.addTextBox("Hi", box);
    const look = dict.dict("AP")!.dict("N")!;

    expect(page.annotations.size).toBe(1);
    expect(rounded([...page.annotations][0].box)).toEqual([10, 20, 40, 10]);
    expect(look.numbers("BBox")).toEqual([0, 0, 40, 10]);
    expect(look.numbers("Matrix")).toEqual([0, 1, -1, 0, 0, 0]);
  });

  it("gives text boxes the size that the text needs", () => {
    const page = newPage();
    const { width, height } = PdfDocument.create().layoutText("Hello\nyou");
    const left = page.annotations.addTextBox("Hello\nyou", { x: 10, y: 10 });
    const right = page.annotations.addTextBox("Hello\nyou", { x: 10, y: 10, align: "right" });

    expect(rounded(left.box)).toEqual(
      rounded({ x: 10, y: 10, width: width + 8, height: height + 8 }),
    );
    expect(rounded(right.box)).toEqual(rounded(left.box));
    expect(left.contents).toBe("Hello\nyou");
    expect(textOf(left.dict.string("DA")!.bytes)).toBe("/Helv 12 Tf 0 0 0 rg");
  });

  it("adds notes and stamps", () => {
    const pdf = PdfDocument.create();
    const page = pdf.addPage();
    const stamp = pdf.createStamp({ width: 100, height: 50 });

    page.annotations.addNote({ x: 10, y: 10, contents: "Check this", author: "Mali" });
    page.annotations.addStamp(stamp, { x: 50, y: 50, width: 40, contents: "Paid" });

    const [note, paid] = PdfDocument.load(pdf.save()).pages[0].annotations;

    expect([note.type, note.contents, note.author]).toEqual(["note", "Check this", "Mali"]);
    expect(note.created).toBeInstanceOf(Date);
    expect([paid.type, paid.contents]).toEqual(["stamp", "Paid"]);
    expect(rounded(paid.box)).toEqual([50, 50, 40, 20]);
  });
});

describe("changing annotations", () => {
  it("changes the text, and removes its formatting", () => {
    const annotation = only(
      withAnnotations(["/Subtype/Text/Rect[0 0 9 9]/Contents(Old)/RC(<p>Old</p>)"]),
    );

    annotation.contents = "ใหม่";
    annotation.author = "Mali";

    expect(annotation.contents).toBe("ใหม่");
    expect(annotation.author).toBe("Mali");
    expect(annotation.dict.has("RC")).toBe(false);
    expect(annotation.modified).toBeInstanceOf(Date);
  });

  it("hides and shows them", () => {
    const annotation = only(withAnnotations(["/Subtype/Text/Rect[0 0 9 9]/F 36"]));

    expect(annotation.visible).toBe(false);
    annotation.visible = true;
    expect(annotation.dict.number("F")).toBe(4);
    annotation.visible = false;
    expect(annotation.visible).toBe(false);
  });

  it("removes one with its window and the answers to it", () => {
    const pdf = withAnnotations([
      "/Subtype/Text/Rect[0 0 9 9]/Popup 11 0 R",
      "/Subtype/Popup/Rect[0 0 9 9]/Parent 10 0 R",
      "/Subtype/Text/Rect[0 0 9 9]/IRT 10 0 R",
      "/Subtype/Link/Rect[0 0 9 9]",
    ]);
    const [page] = pdf.pages;

    only(pdf).remove();

    expect(page.dict.array("Annots")).toHaveLength(1);
    expect(only(pdf).type).toBe("link");

    only(pdf).remove();

    expect(page.dict.has("Annots")).toBe(false);
  });
});

describe("flattening annotations", () => {
  it("draws what they look like where they are", () => {
    // The box of the drawing is turned by a quarter, moved and stretched (algorithm 8.1)
    const pdf = withAnnotations(["/Subtype/Stamp/Rect[20 30 60 50]/AP<</N 20 0 R>>"], {
      objects: { 20: streamSource("0 0 5 10 re f", "/BBox[0 0 5 10]/Matrix[0 1 -1 0 7 0]") },
    });

    expect(flattened(pdf)).toEqual([
      ...["q", "1 0 0 -1 0 100 cm", "q", "q"],
      // The turned box goes from (-3, 0) to (7, 5), and has to go from (20, 30) to (60, 50)
      "4 0 0 -4 32 70 cm",
      ...["/X1 Do", "Q", "Q", "Q"],
    ]);
    expect(pdf.pages[0].annotations.size).toBe(0);
  });

  it("draws the state that they are in", () => {
    const states = "/AP<</N<</On 20 0 R/Off 21 0 R>>>>";
    const objects = { 20: SQUARE, 21: SQUARE };
    const refOf = (pdf: PdfDocument): string | undefined => {
      flattened(pdf);

      return pdf.pages[0].dict.dict("Resources")?.dict("XObject")?.ref("X1")?.toString();
    };

    expect(
      refOf(withAnnotations([`/Subtype/Stamp/Rect[0 0 9 9]/AS/On${states}`], { objects })),
    ).toBe("20 0 R");
    expect(refOf(withAnnotations([`/Subtype/Stamp/Rect[0 0 9 9]${states}`], { objects }))).toBe(
      "21 0 R",
    );
  });

  it("does not draw what nobody sees", () => {
    const look = "/Subtype/Stamp/AP<</N 20 0 R>>";
    const pdf = withAnnotations(
      [`${look}/Rect[0 0 9 9]/F 2`, `${look}/Rect[0 0 9 9]/F 32`, `${look}/Rect[5 5 5 5]`],
      { objects: { 20: SQUARE } },
    );

    expect(flattened(pdf)).toEqual([]);
    expect(pdf.pages[0].annotations.size).toBe(0);
  });

  it("keeps them in their layer", () => {
    const pdf = withAnnotations(["/Subtype/Stamp/Rect[0 0 10 10]/OC 21 0 R/AP<</N 20 0 R>>"], {
      objects: { 20: SQUARE, 21: "<</Type/OCG/Name(Draft)>>" },
    });

    expect(flattened(pdf)).toContain("/OC /L1 BDC");
  });

  it("makes an object of a drawing that does not say that it is one", () => {
    // Annotations do not need the entry, but viewers draw nothing without it on a page
    const pdf = withAnnotations(["/Subtype/Stamp/Rect[0 0 10 10]/AP<</N 20 0 R>>"], {
      objects: { 20: SQUARE },
    });

    flattened(pdf);

    const drawing = pdf.objects.get(20);

    expect(drawing).toBeInstanceOf(PdfStream);
    expect((drawing as PdfStream).dict.get("Subtype")).toBe(PdfName.of("Form"));
  });

  it("takes the answers to a comment and its window away with it", () => {
    const pdf = withAnnotations(
      [
        "/Subtype/Stamp/Rect[0 0 9 9]/AP<</N 20 0 R>>/Popup 11 0 R",
        "/Subtype/Popup/Rect[0 0 9 9]",
        "/Subtype/Text/Rect[0 0 9 9]/IRT 10 0 R",
        "/Subtype/Popup/Rect[0 0 9 9]/Parent 10 0 R",
        "/Subtype/Text/Rect[0 0 9 9]",
      ],
      { objects: { 20: SQUARE } },
    );
    const { annotations, dict } = pdf.pages[0];

    // Neither says how it looks
    expect(annotations.flatten()).toHaveLength(2);
    expect(dict.array("Annots")?.map(String)).toEqual(["14 0 R"]);
  });

  it("keeps links, and gives back what it cannot draw", () => {
    const pdf = withAnnotations([
      "/Subtype/Link/Rect[0 0 9 9]/A<</S/URI/URI(x)>>",
      "/Subtype/Ink/Rect[0 0 9 9]",
      "/Subtype/Highlight/Rect[10 40 90 50]/QuadPoints[10 50 90 50 10 40 90 40]/C[0 1 0]",
    ]);
    const [page] = pdf.pages;

    expect(page.annotations.flatten().map(({ type }) => type)).toEqual(["ink"]);
    expect([...page.annotations].map(({ type }) => type)).toEqual(["link", "ink"]);

    pdf.save();

    // The program that made the highlight left it to viewers how it looks
    expect(textOf(pageContent(page.dict))).toContain("0 1 0 rg\n10 50 m\n90 50 l\n90 60 l");
  });
});

describe("text in an area", () => {
  it("has what is mostly in there", () => {
    const page = PdfDocument.create().addPage();

    page.drawText("Name: Somchai\nCity: Trang", { x: 40, y: 40 });

    const text = page.readText();
    const [{ box }] = text.find("Trang");

    expect(text.textIn(box)).toBe("Trang");
    expect(text.textIn({ ...box, y: 40, height: 40 })).toBe("e: Som\nTrang");
    expect(text.textIn({ x: 0, y: 0, width: 10, height: 10 })).toBe("");
  });
});

it("writes the addresses of bookmarks in ASCII", () => {
  // They were written as UTF-16, which viewers do not expect in an address
  const pdf = PdfDocument.create();
  const { dict, url } = pdf.bookmarks.add({ title: "Map", url: "https://example.com/แผนที่" });

  expect(url).toBe("https://example.com/%E0%B9%81%E0%B8%9C%E0%B8%99%E0%B8%97%E0%B8%B5%E0%B9%88");
  expect(dict.dict("A")).toBeInstanceOf(PdfDict);
});
