import { makePdf, makeTrueType, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { getAttachments } from "../document/attachments";
import { addBookmark } from "../document/bookmarks";
import { createPdf } from "../document/create";
import type { PdfDocument } from "../document/document";
import { flattenPdf } from "../document/flatten";
import { loadPdf, type LoadPdfOptions } from "../document/load";
import { pageContent } from "../document/page-content";
import { addPage } from "../document/pages";
import { savePdf } from "../document/save";
import { updatePage } from "../document/update-page";
import { loadFont } from "../fonts/font";
import { drawText, layoutText } from "../graphics/draw-text";
import { type Box, Matrix } from "../graphics/matrix";
import { createStamp } from "../graphics/stamp";
import { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { PdfDict, PdfName, PdfStream } from "../syntax/values";
import { extractText, findText } from "../text/extract-text";
import { extractTextIn } from "../text/page-text";
import {
  addFileAnnotation,
  addMarkup,
  addNote,
  addReply,
  addStampAnnotation,
  addTextBoxAnnotation,
} from "./add-comments";
import { addLink } from "./add-link";
import {
  addEllipseAnnotation,
  addInkAnnotation,
  addLineAnnotation,
  addPolygonAnnotation,
  addPolyLineAnnotation,
  addRectangleAnnotation,
} from "./add-shapes";
import {
  annotationOf,
  type AnnotationType,
  getAnnotations,
  type PdfAnnotation,
  type PdfLink,
  type PdfTextMarkup,
  removeAnnotation,
} from "./annotation";
import { flattenAnnotation, flattenAnnotations } from "./flatten-annotations";
import { updateAnnotation } from "./update-annotation";

/** A page of 200 × 100 with annotations, which are the objects from 10 on */
function withAnnotations(
  sources: string[],
  {
    page = "",
    objects = {},
    ...options
  }: LoadPdfOptions & { page?: string; objects?: Record<number, string> } = {},
): PdfDocument {
  const annotations = sources.map((source, i) => [10 + i, `<</Type/Annot${source}>>`] as const);

  return loadPdf(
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
    options,
  );
}

const only = (pdf: PdfDocument) => getAnnotations(pdf.pages[0])[0];

/** The numbers do not have to be the same to the last digit */
const rounded = ({ x, y, width, height }: Box): number[] =>
  [x, y, width, height].map(value => Math.round(value * 100) / 100);

const SQUARE = streamSource("0 0 10 10 re f", "/BBox[0 0 10 10]");

// They do not say how they look
const LINE = "/Subtype/Line/Rect[0 0 200 100]/L[10 50 110 50]";
const HIGHLIGHT = "/Subtype/Highlight/Rect[10 40 90 50]/QuadPoints[10 50 90 50 10 40 90 40]";

const newPage = (rotation?: 90) =>
  addPage(createPdf(), { size: { width: 200, height: 100 }, rotation });

/** What flattening adds to an empty page */
function flattened(pdf: PdfDocument): string[] {
  const [page] = pdf.pages;

  flattenAnnotations(page);
  savePdf(pdf);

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
    const annotations = getAnnotations(pdf.pages[0]);
    const [note] = annotations;

    expect(annotations.map(({ type }) => type)).toEqual([
      "Text",
      "FreeText",
      "StrikeOut",
      "PolyLine",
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

    expect(getAnnotations(pdf.pages[0]).length).toBe(1);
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
    const links = getAnnotations(pdf.pages[0]) as PdfLink[];
    const [page] = pdf.pages;

    expect(links.map(({ target }) => target?.url)).toEqual([
      "https://example.com/",
      undefined,
      undefined,
      undefined,
    ]);
    expect(links[1].target).toEqual({ page, x: 0, y: 30 });
    expect(links[2].target).toEqual({ page, fit: "Fit" });
    expect(links[3].target).toBeUndefined();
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

      expect(only(pdf).quads).toEqual([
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
  it("adds links to web addresses and places", () => {
    const page = newPage();
    const web = addLink(page, {
      area: { x: 10, y: 10, width: 50, height: 20 },
      target: { url: "https://example.com/" },
    });
    const place = addLink(page, {
      area: { x: 0, y: 0, width: 5, height: 5 },
      target: { page, y: 40 },
    });

    expect(web.target).toEqual({ url: "https://example.com/" });
    expect(web.dict.numbers("Rect")).toEqual([10, 70, 60, 90]);
    // Viewers draw a frame if this is missing
    expect(web.dict.numbers("Border")).toEqual([0, 0, 0]);
    expect(place.target).toEqual({ page, y: 40 });
    expect(getAnnotations(page).length).toBe(2);

    updateAnnotation(place, { target: { url: "https://example.org/" } });

    expect(place.target).toEqual({ url: "https://example.org/" });
  });

  // Screen readers went on to say the old one
  it("say their address in words, but not instead of the words of the file", () => {
    const page = addPage(createPdf({ tagged: true }));
    const area = { x: 10, y: 10, width: 50, height: 20 };
    const [link, own] = [1, 2].map(() =>
      addLink(page, { area, target: { url: "https://example.com/" } }),
    );

    updateAnnotation(own, { contents: "Our shop" });
    [link, own].forEach(item =>
      updateAnnotation(item, { target: { url: "https://example.org/" } }),
    );
    expect([link.contents, own.contents]).toEqual(["https://example.org/", "Our shop"]);
    [link, own].forEach(item => updateAnnotation(item, { target: { page } }));
    expect([link.contents, own.contents]).toEqual([undefined, "Our shop"]);
  });

  // Only what addLink() gives had them, and a note got an address that no viewer opens
  it("says where the links of a page lead to, and changes only links", () => {
    const told: string[] = [];
    const page = addPage(createPdf({ onError: ({ message }) => told.push(message) }));
    const area = { x: 0, y: 0, width: 5, height: 5 };

    addLink(page, { area, target: { url: "https://old.example" } });
    addLink(page, { area, target: { page, y: 40 } });
    addNote(page, { x: 1, y: 1, contents: "Hi" });
    getAnnotations(page).forEach(item =>
      // Apps without TypeScript do that
      updateAnnotation(item as PdfLink, { target: { url: "https://example.com" } }),
    );
    expect(told).toEqual(["Only a link can have a target, not a Text"]);
    expect(getAnnotations(page).map(({ target }) => target?.url)).toEqual([
      ...["https://example.com", "https://example.com", undefined],
    ]);
    expect(getAnnotations(page)[2].dict.has("A")).toBe(false);
  });

  // The types took any name for a kind and a target for any of them, so only a warning said that it did nothing
  it("does not fit its type", () => {
    const page = addPage(createPdf());
    const link = addLink(page, { area: { x: 0, y: 0, width: 5, height: 5 }, target: { page } });
    const note = addNote(page, { x: 1, y: 1, contents: "Hi" });
    const [any] = getAnnotations(page);
    const compile = (_: () => void): void => {};

    compile(() => {
      updateAnnotation(link, { target: { url: "https://example.com" } });
      updateAnnotation(note, { contents: null, author: "Mali", visible: false });
      updateAnnotation(any, { contents: "Hi", target: undefined });

      // The type of an annotation tells what it can have
      if (any.type === "Link") {
        updateAnnotation(any, { target: { page, y: 40 } });
      }

      // @ts-expect-error A note leads to nothing
      updateAnnotation(note, { target: { page } });
      // @ts-expect-error Nobody knows if it is a link
      updateAnnotation(any, { target: { page } });
      // @ts-expect-error There is always a place
      updateAnnotation(link, { target: null });
      // @ts-expect-error There is no such kind
      expect(any.type === "Highlights").toBe(false);
    });
    expect([link.type, note.type, any.type]).toEqual(["Link", "Text", "Link"]);
  });

  // They came to the same place of the wrong page
  it("does not mark or link what was found on another page", () => {
    const pdf = createPdf();
    const [page, other] = [addPage(pdf), addPage(pdf)];

    drawText(page, { text: "word", x: 10, y: 10 });

    const [match] = findText(pdf, "word");
    const target = { url: "https://example.com" };

    expect(() => addMarkup(other, match)).toThrow("The area is on another page");
    expect(() => addLink(other, { area: match, target })).toThrow("The area is on another page");
    expect(getAnnotations(other)).toEqual([]);
    addMarkup(other, { quads: match.quads });
    addMarkup(page, match);
    expect([page, other].map(({ dict }) => dict.array("Annots")?.length)).toEqual([1, 1]);
  });

  it("writes web addresses in ASCII", () => {
    const page = newPage();
    const area = { x: 0, y: 0, width: 5, height: 5 };
    const urlFor = (url: string) =>
      textOf(addLink(page, { area, target: { url } }).dict.dict("A")!.string("URI")!.bytes);

    expect(urlFor("https://example.com/ค้น หา?a=%20b")).toBe(
      "https://example.com/%E0%B8%84%E0%B9%89%E0%B8%99%20%E0%B8%AB%E0%B8%B2?a=%20b",
    );
    expect(urlFor("https://ไทย.example/")).toBe("https://xn--o3cw4h.example/");
    expect(urlFor("page.html?q=น้ำ")).toBe("page.html?q=%E0%B8%99%E0%B9%89%E0%B8%B3");
    // Half of a letter was a URIError
    expect(urlFor("page.html?q=\ud83d")).toBe("page.html?q=%EF%BF%BD");
    expect(urlFor("page.html?q=😀")).toBe("page.html?q=%F0%9F%98%80");
  });

  it("marks text that was found, on all of its lines", () => {
    const page = newPage();

    drawText(page, { text: "Read this\nand that", x: 10, y: 10 });

    const [match] = findText(page, "this and");
    const { quads, contents, box, type } = addMarkup(page, match, {
      contents: "Really",
    });

    expect(type).toBe("Highlight");
    expect(contents).toBe("Really");
    expect(quads).toHaveLength(2);
    expect(rounded(box)).toEqual(rounded(match.box));
    expect(extractTextIn(extractText(page), { quads })).toBe("this\nand");
  });

  it("writes the corners in the order that programs expect", () => {
    const page = newPage();
    const { dict } = addMarkup(page, { x: 10, y: 50, width: 80, height: 10 });

    expect(dict.numbers("QuadPoints")).toEqual([10, 50, 90, 50, 10, 40, 90, 40]);
  });

  it("draws every kind in a way of its own", () => {
    const page = newPage();
    const area = { x: 10, y: 50, width: 40, height: 10 };
    const styles = ["Highlight", "Underline", "StrikeOut", "Squiggly"] as const;
    const looks = styles.map(style => addMarkup(page, area, { style }).dict);

    page.context.settle();

    const contents = looks.map(dict => textOf(decodeStream(dict.dict("AP")!.stream("N")!).data));

    expect(looks.map(dict => dict.name("Subtype"))).toEqual([...styles]);
    expect(new Set(contents).size).toBe(4);
    // Text under a highlight stays as dark as it is
    expect(looks[0].dict("AP")!.dict("N")!.dict("Resources")!.dict("ExtGState")!.size).toBe(1);
  });

  it("stands upright on turned pages", () => {
    const page = newPage(90);
    const { dict } = addTextBoxAnnotation(
      page,
      { text: "Hi", x: 10, y: 20 },
      { width: 40, height: 10 },
    );
    const look = dict.dict("AP")!.dict("N")!;

    expect(getAnnotations(page).length).toBe(1);
    expect(rounded(getAnnotations(page)[0].box)).toEqual([10, 20, 40, 10]);
    expect(look.numbers("BBox")).toEqual([0, 0, 40, 10]);
    expect(look.numbers("Matrix")).toEqual([0, 1, -1, 0, 0, 0]);
  });

  it("gives text boxes the size that the text needs", () => {
    const page = newPage();
    const { width, height } = layoutText(createPdf(), "Hello\nyou");
    const left = addTextBoxAnnotation(page, { text: "Hello\nyou", x: 10, y: 10 });
    const right = addTextBoxAnnotation(
      page,
      { text: "Hello\nyou", x: 10, y: 10 },
      { align: "right" },
    );

    expect(rounded(left.box)).toEqual(
      rounded({ x: 10, y: 10, width: width + 8, height: height + 8 }),
    );
    expect(rounded(right.box)).toEqual(rounded(left.box));
    expect(left.contents).toBe("Hello\nyou");
    expect(textOf(left.dict.string("DA")!.bytes)).toBe("/Helv 12 Tf 0 0 0 rg");

    // What others write into it can have only one color
    const { dict } = addTextBoxAnnotation(
      page,
      { text: "Hello", x: 10, y: 10 },
      { color: { linear: ["#f00", "#00f"] } },
    );

    expect(textOf(dict.string("DA")!.bytes)).toBe("/Helv 12 Tf 1 0 0 rg");
  });

  it("adds notes and stamps", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const stamp = createStamp(pdf, { width: 100, height: 50 });

    addNote(page, { x: 10, y: 10, contents: "Check this" }, { author: "Mali" });
    addStampAnnotation(page, { stamp, x: 50, y: 50 }, { width: 40, contents: "Paid" });

    const [note, paid] = getAnnotations(loadPdf(savePdf(pdf)).pages[0]);

    expect([note.type, note.contents, note.author]).toEqual(["Text", "Check this", "Mali"]);
    expect(note.created).toBeInstanceOf(Date);
    expect([paid.type, paid.contents]).toEqual(["Stamp", "Paid"]);
    expect(rounded(paid.box)).toEqual([50, 50, 40, 20]);
  });
});

describe("text boxes", () => {
  const PLACE = { x: 10, y: 10 };
  const LOOK = { color: "#00f", fill: "#ff0", stroke: "#f00" } as const;
  const drawnIn = (pdf: PdfDocument) => {
    flattenAnnotations(pdf.pages[0]);

    return extractText(loadPdf(savePdf(pdf)).pages[0]).text;
  };

  // It was that of the area, so that a copy of the comment had yellow letters
  it("have the color of their text", () => {
    const pdf = createPdf();
    const page = addPage(pdf);

    addTextBoxAnnotation(page, { text: "a", ...PLACE }, LOOK);

    const { color, fill, stroke } = only(loadPdf(savePdf(pdf)));

    expect([color, fill]).toEqual([{ rgb: [0, 0, 1] }, { rgb: [1, 1, 0] }]);
    // Files say nothing about it
    expect(stroke).toBeUndefined();

    const colorOf = (look: string) =>
      only(withAnnotations([`/Subtype/FreeText/Rect[0 0 9 9]${look}`])).color;

    expect(colorOf("/DA(0.5 g 1 0 0 rg /Helv 12 Tf)")).toEqual({ rgb: [1, 0, 0] });
    expect(colorOf("/DA(/g 12 Tf 0 0 0 1 k)")).toEqual({ cmyk: [0, 0, 0, 1] });
    expect(colorOf("/DA(/Helv 12 Tf)")).toBeUndefined();
    expect(colorOf("")).toBeUndefined();
  });

  // The page went on to show the old one
  it("show the text that they get", () => {
    for (const rotation of [0, 90] as const) {
      const pdf = createPdf();
      const page = addPage(pdf, { rotation });
      const own = addTextBoxAnnotation(page, { text: "Hello", ...PLACE }, LOOK);

      updateAnnotation(own, { contents: "World" });
      expect(own.contents).toBe("World");

      const again = loadPdf(savePdf(pdf));
      const look = textOf(decodeStream(own.dict.dict("AP")!.stream("N")!).data);

      // As it was made
      expect(look).toContain("1 0 0 RG");
      expect(look).toContain("0 0 1 rg");

      updateAnnotation(only(again), { contents: "Other" });
      expect(drawnIn(again)).toBe("Other");
      expect(drawnIn(pdf)).toBe("World");
    }
  });

  // Those that were just added were drawn upright, and across the place that they had
  it("stay as they are if their page is turned before they get another text", () => {
    for (const isSaved of [false, true]) {
      const added = createPdf();
      const place = { text: "Hello", x: 10, y: 20 };

      addTextBoxAnnotation(addPage(added), place, { width: 80 });

      const pdf = isSaved ? loadPdf(savePdf(added)) : added;
      const [page] = pdf.pages;
      const box = only(pdf);
      const before = box.dict.numbers("Rect");

      updatePage(page, { rotation: 90 });
      updateAnnotation(box, { contents: "World" });
      expect(box.dict.numbers("Rect")).toEqual(before);

      updatePage(page, { rotation: 0 });
      flattenAnnotations(page);

      const [{ box: word }] = findText(page, "World");

      expect(word.width).toBeGreaterThan(word.height);
      expect([word.x > 10, word.x + word.width < 90, word.y > 20, word.y < 30]).toEqual(
        Array(4).fill(true),
      );
    }
  });

  // Those of a file kept the old text, and those that were just added did not, as form fields and all others
  it("take letters that no font has, as everything else", () => {
    const told: string[] = [];
    const pdf = createPdf();

    addTextBoxAnnotation(addPage(pdf), { text: "Hello", ...PLACE });

    const again = loadPdf(savePdf(pdf), { onError: error => told.push(error.message) });
    const box = only(again);

    updateAnnotation(box, { contents: "มะลิ" });
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("Helvetica has no glyph for ม");
    expect([box.contents, drawnIn(again)]).toEqual(["มะลิ", "มะลิ"]);

    // Nothing changes if somebody stops there
    const [own, other] = [pdf, loadPdf(savePdf(pdf))].map(only);

    expect(() => updateAnnotation(own, { contents: "มะลิ" })).toThrow("has no glyph");
    expect(() => updateAnnotation(other, { contents: "มะลิ" })).toThrow("has no glyph");
    expect([own.contents, other.contents]).toEqual(["Hello", "Hello"]);
  });

  // Each font counted as a look, and each way to write a color
  it("do not have several looks because of letters that only one font has", () => {
    const told: string[] = [];
    const thai = loadFont(
      makeTrueType([
        { name: ".notdef", width: 500 },
        { chars: "ก", width: 600, box: [50, 0, 550, 500] },
      ]),
    );
    const pdf = createPdf();

    addTextBoxAnnotation(
      addPage(pdf),
      { text: "One ก", ...PLACE },
      { font: ["Helvetica", thai], color: { gray: 0 } },
    );

    const again = loadPdf(savePdf(pdf), { onWarning: ({ message }) => told.push(message) });

    updateAnnotation(only(again), { contents: "ก One" });
    expect(told).toEqual([]);
    expect(drawnIn(again)).toBe("ก One");
  });

  it("have the color of their line, and not one that was only for something else", () => {
    const box =
      "/Subtype/FreeText/Rect[20 30 120 80]/DA(/Helv 10 Tf)/Contents(Hello)/AP<</N 5 0 R>>";
    // It contains itself as well
    const look = "q 1 0 0 RG 0 0 1 1 re Q /Me Do 0 0 1 RG 0 0 9 9 re S /Me Do";
    const pdf = withAnnotations([box], {
      objects: {
        5: streamSource(look, "/Subtype/Form/BBox[0 0 100 50]/Resources<</XObject<</Me 5 0 R>>>>"),
      },
    });

    // Also if it changes twice before the file is written
    updateAnnotation(only(pdf), { contents: "Bye" });
    updateAnnotation(only(pdf), { contents: "Hi" });
    savePdf(pdf);
    expect(textOf(decodeStream(only(pdf).dict.dict("AP")!.stream("N")!).data)).toContain(
      "0 0 1 RG",
    );
  });

  // The file says nothing about a line, which means one. But nobody saw it before the text was changed
  it("have a line around them only if they had one", () => {
    const box =
      "/Subtype/FreeText/Rect[20 30 120 80]/DA(/Helv 10 Tf)/Contents(Hello)/AP<</N 5 0 R>>";

    for (const [look, more, expected] of [
      ["BT (Hello) Tj ET", "", false],
      ["0 0 9 9 re S BT (Hello) Tj ET", "", true],
      // Gradients and other colors that have a name
      ["/P CS /P0 SCN 0 0 9 9 re S BT (Hello) Tj ET", "", true],
      ["BT (Hello) Tj ET", "/BS<</W 1>>", true],
      ["BT (Hello) Tj ET", "/Border[0 0 1]", true],
    ] as const) {
      const pdf = withAnnotations([box + more], {
        objects: { 5: streamSource(look, "/Subtype/Form/BBox[0 0 100 50]") },
      });

      // The second time, it is a drawing of Kradat
      updateAnnotation(only(pdf), { contents: "Bye" });
      updateAnnotation(only(pdf), { contents: "Hi" });
      savePdf(pdf);

      const drawn = textOf(decodeStream(only(pdf).dict.dict("AP")!.stream("N")!).data);

      expect(/ re\n[Ss]\n/.test(drawn)).toBe(expected);
    }
  });

  // Copying all comments, or saving a window without a change, was an error, and lost words in bold
  it("stay as they are with the same text", () => {
    const pdf = withAnnotations([
      "/Subtype/FreeText/Rect[20 30 120 80]/DA(/Helv 10 Tf)/Contents<FEFF0E2A0E27>/T(Ann)/RC(bold)/M(old)",
    ]);
    const box = only(pdf);

    updateAnnotation(box, { contents: "สว" });
    updateAnnotation(box, { author: "Ann" });
    expect(["RC", "M"].map(key => box.dict.text(key))).toEqual(["bold", "old"]);
    updateAnnotation(box, { author: "Bea" });
    expect(box.dict.text("M")).not.toBe("old");
  });

  // They became Helvetica, with a line in the color of the text, and text in Thai was an error
  it("keep their font and the color of their line in a file", () => {
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 500 },
        { chars: "ก", width: 600, box: [50, 0, 550, 500] },
        { chars: "ข", width: 600, box: [50, 0, 550, 500] },
        { chars: "น", width: 600, box: [50, 0, 550, 500] },
      ]),
    );
    const told: string[] = [];
    const pdf = createPdf();
    const page = addPage(pdf);

    addTextBoxAnnotation(page, { text: "กขน", ...PLACE }, { ...LOOK, font });
    addTextBoxAnnotation(page, { text: "One", ...PLACE }, { ...LOOK, font: "Times-Bold" });

    const again = loadPdf(savePdf(pdf), { onWarning: ({ message }) => told.push(message) });
    const [thai, bold] = getAnnotations(again.pages[0]);
    const namesOf = ({ dict }: PdfAnnotation) => {
      const fonts = dict.dict("AP")?.stream("N")?.dict.dict("Resources")?.dict("Font");

      return fonts?.keys().map(key => fonts.dict(key)?.name("BaseFont")?.replace(/^.*\+/, ""));
    };

    expect(bold.dict.text("DA")).toContain("/TiBo 12 Tf");
    updateAnnotation(thai, { contents: "ขก" });
    updateAnnotation(thai, { contents: "ขน" });
    updateAnnotation(bold, { contents: "Two" });
    savePdf(again);

    for (const { dict } of [thai, bold]) {
      expect(textOf(decodeStream(dict.dict("AP")!.stream("N")!).data)).toContain("1 0 0 RG");
    }

    expect([thai, bold].map(namesOf)).toEqual([[font.name], ["Times-Bold"]]);
    expect(told).toEqual([]);

    // The font has none of these letters
    updateAnnotation(thai, { contents: "No" });
    expect(told).toEqual([
      "A text box has another font now, because the font in the file does not have all letters of the new text",
    ]);
    expect(drawnIn(again)).toContain("No");
  });

  // They got those of `/DA`, which other programs leave as they were when somebody changes the look of all words
  it("keep the size and the color that people saw", () => {
    const SPACES = "/ColorSpace<</Ink[/Separation/Gold/DeviceCMYK 6 0 R]>>";
    const shownAfter = (look: string, box = "0 0 100 50"): [size: string, color: string] => {
      const pdf = withAnnotations(
        [
          "/Subtype/FreeText/Rect[20 30 120 80]/DA(/Helv 10 Tf 1 0 0 rg)/Contents(Hello)/AP<</N 5 0 R>>",
        ],
        {
          objects: {
            5: streamSource(
              look,
              `/Subtype/Form/BBox[${box}]/Resources<<${SPACES}/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>>>`,
            ),
            6: "<</FunctionType 2/Domain[0 1]/C0[0 0 0 0]/C1[0 .2 .8 0]/N 1>>",
          },
        },
      );

      updateAnnotation(only(pdf), { contents: "Bye" });
      savePdf(pdf);

      const text = textOf(decodeStream(only(pdf).dict.dict("AP")!.stream("N")!).data);

      return [/ ([\d.]+) Tf/.exec(text)![1], / ?([\d. ]+ (?:g|rg|k))\n/.exec(text)![1]];
    };

    expect(shownAfter("BT 0 0 1 rg /F 20 Tf (Hello) Tj ET")).toEqual(["20", "0 0 1 rg"]);
    // The size can also be in a matrix, or in that of what is around it
    expect(shownAfter("q 2 0 0 2 0 0 cm BT /F 1 Tf 0 9 -9 0 0 0 Tm (Hello) Tj ET Q")).toEqual([
      "18",
      "0 g",
    ]);
    expect(shownAfter("BT /F 10.25 Tf .5 g (Hel) Tj (lo) Tj ET", "0 0 50 25")).toEqual([
      "20.5",
      "0.5 g",
    ]);
    // A 1 is all of an ink here, and not white
    expect(shownAfter("/Ink cs 1 scn BT /F 20 Tf (Hello) Tj ET")).toEqual(["20", "1 0 0 rg"]);
    expect(shownAfter("/DeviceRGB cs 0 1 0 sc BT /F 20 Tf (Hello) Tj ET")).toEqual([
      "20",
      "0 1 0 rg",
    ]);
    // Several looks: there is a warning, and what the file says for the whole box counts
    expect(shownAfter("BT /F 20 Tf (Hel) Tj /F 30 Tf (lo) Tj ET")).toEqual(["10", "1 0 0 rg"]);
  });

  // A text in black has the same look in all of them
  it("do not have several looks because of several ways to write a color", () => {
    const told: string[] = [];
    const pdf = withAnnotations(
      ["/Subtype/FreeText/Rect[20 30 120 80]/DA(/Helv 10 Tf 0 g)/Contents(Hello)/AP<</N 5 0 R>>"],
      {
        onWarning: ({ message }) => told.push(message),
        objects: {
          5: streamSource(
            "BT /F 10 Tf 0 g (H) Tj 0 0 0 rg (e) Tj 0 0 0 1 k (l) Tj 10 0 0 10 0 0 Tm /F 1 Tf (lo) Tj ET",
            "/Subtype/Form/BBox[0 0 100 50]/Resources<</Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>>>",
          ),
        },
      },
    );

    updateAnnotation(only(pdf), { contents: "Bye" });
    expect(told).toEqual([]);
  });

  it("tell if their words had several looks", () => {
    const told: string[] = [];
    const listeners = { onWarning: ({ message }: PdfError) => told.push(message) };
    const pdf = createPdf(listeners);
    const text = ["One ", { text: "two", font: "Helvetica-Bold" }] as const;
    const box = addTextBoxAnnotation(addPage(pdf), { text, ...PLACE });

    updateAnnotation(box, { contents: "One two" });
    expect(told).toEqual([]);
    updateAnnotation(box, { contents: "Two one" });
    expect(told).toEqual([
      "All words of a text box have the same look now, because Kradat cannot know which words had another look",
    ]);
    updateAnnotation(box, { contents: "One" });
    expect(told).toHaveLength(1);

    updateAnnotation(only(loadPdf(savePdf(pdf), listeners)), { contents: "Two" });
    expect(told).toHaveLength(1);

    addTextBoxAnnotation(pdf.pages[0], { text, ...PLACE });
    updateAnnotation(getAnnotations(loadPdf(savePdf(pdf), listeners).pages[0])[1], {
      contents: "Two",
    });
    expect(told).toHaveLength(2);
  });

  it("tell if their end cannot be seen", () => {
    const told: string[] = [];
    const listeners = { onWarning: (warning: PdfError) => told.push(warning.message) };
    const pdf = createPdf(listeners);
    const long = "This is much longer than before";
    const page = addPage(pdf);
    const box = addTextBoxAnnotation(page, { text: "Hello", ...PLACE });
    const before = box.box;

    // Nobody said how large it is
    updateAnnotation(box, { contents: long });
    expect(box.box.width).toBeGreaterThan(before.width);
    expect(rounded({ ...box.box, width: 0 })).toEqual(rounded({ ...before, width: 0 }));
    expect(told).toEqual([]);

    updateAnnotation(
      addTextBoxAnnotation(page, { text: "Hello", ...PLACE }, { width: 45, height: 25 }),
      { contents: long },
    );
    expect(told).toHaveLength(1);
    addTextBoxAnnotation(page, { text: long, ...PLACE }, { width: 40, height: 20 });
    expect(told).toHaveLength(2);

    const again = loadPdf(savePdf(pdf), listeners);

    updateAnnotation(getAnnotations(again.pages[0])[1], { contents: `${long}, and longer` });
    expect(told).toHaveLength(3);
    expect(told[2]).toBe(
      "A text box is too small for its text, so viewers do not show the end of the text",
    );
  });
});

describe("comments that are lines and shapes", () => {
  /** What the file says how it looks */
  function lookOf(annotation: PdfAnnotation): string[] {
    annotation.page.context.settle();

    const look = annotation.dict.dict("AP")?.stream("N");

    return look ? textOf(decodeStream(look).data).split("\n") : [];
  }

  it("are lines with arrows", () => {
    const page = newPage();

    const line = addLineAnnotation(
      page,
      { from: { x: 20, y: 30 }, to: { x: 120, y: 30 } },
      {
        end: "ClosedArrow",
        stroke: "#00f",
        strokeWidth: 2,
        dash: [4, 2],
        contents: "Look",
        author: "Mali",
      },
    );
    const { dict } = line;

    expect([line.type, line.contents, line.author]).toEqual(["Line", "Look", "Mali"]);
    expect([line.stroke, line.fill, line.color]).toEqual([
      { rgb: [0, 0, 1] },
      { rgb: [0, 0, 1] },
      undefined,
    ]);
    expect(dict.numbers("L")).toEqual([20, 70, 120, 70]);
    expect(dict.array("LE")).toEqual([PdfName.of("None"), PdfName.of("ClosedArrow")]);
    // The arrow is filled with the color of the line
    expect(dict.numbers("IC")).toEqual([0, 0, 1]);
    expect(dict.dict("BS")?.numbers("D")).toEqual([4, 2]);
    // It has space for the arrow
    expect(line.box).toEqual({ x: -1, y: 9, width: 142, height: 42 });
    expect(lookOf(line)).toContain("2 0 0 2 121 21 cm");

    const plain = addLineAnnotation(page, { from: { x: 0, y: 0 }, to: { x: 10, y: 0 } });

    expect(plain.dict.has("LE")).toBe(false);
    expect([plain.stroke, plain.fill]).toEqual([{ rgb: [0.8784, 0, 0] }, undefined]);
  });

  it("are areas, with the line around them on both sides of the edge", () => {
    const box = { x: 20, y: 30, width: 60, height: 40 };
    const page = newPage();

    const square = addRectangleAnnotation(page, box, { strokeWidth: 4 });
    const filled = addRectangleAnnotation(page, box, { fill: "#ff0", opacity: 0.5 });
    const circle = addEllipseAnnotation(page, { x: 50, y: 50, radius: 20 }, { stroke: "#000" });

    // What it was given, and not with the line. It would grow each time that somebody copies it
    expect(square.box).toEqual(box);
    expect(square.dict.numbers("Rect")).toEqual([18, 28, 82, 72]);
    expect(lookOf(square)).toContain("2 2 m");
    expect(square.dict.has("IC")).toBe(false);
    expect(filled.box).toEqual(box);
    // Viewers draw a black line if there is nothing about it
    expect(filled.dict.array("C")).toEqual([]);
    expect(filled.dict.number("CA")).toBe(0.5);
    expect(circle.type).toBe("Circle");
    expect(circle.box).toEqual({ x: 30, y: 30, width: 40, height: 40 });
    expect(circle.dict.numbers("Rect")).toEqual([29.5, 29.5, 70.5, 70.5]);
    expect([square.stroke, square.fill]).toEqual([{ rgb: [0.8784, 0, 0] }, undefined]);
    expect([filled.stroke, filled.fill]).toEqual([undefined, { rgb: [1, 1, 0] }]);
    expect(addEllipseAnnotation(page, { x: 50, y: 50, radiusX: 9.5, radiusY: 4.5 }).box).toEqual({
      ...{ x: 40.5, y: 45.5, width: 19, height: 9 },
    });
  });

  it("are corners, and lines that somebody drew", () => {
    const points = [
      { x: 20, y: 30 },
      { x: 60, y: 30 },
      { x: 60, y: 50 },
    ];
    const page = newPage();

    const polygon = addPolygonAnnotation(page, points, { fill: "#fff" });
    const ink = addInkAnnotation(page, [points, [{ x: 5, y: 5 }]], { strokeWidth: 2 });

    expect(polygon.dict.numbers("Vertices")).toEqual([20, 70, 60, 70, 60, 50]);
    expect(lookOf(polygon)).toContain("40 20 l");
    expect(ink.dict.array("InkList")).toEqual([
      [20, 70, 60, 70, 60, 50],
      [5, 95],
    ]);
    expect(ink.box).toEqual({ x: 4, y: 4, width: 57, height: 47 });
    expect([polygon.type, ink.type]).toEqual(["Polygon", "Ink"]);
  });

  it("stand where they should on turned pages", () => {
    const page = newPage(90);
    const line = addLineAnnotation(page, { from: { x: 20, y: 30 }, to: { x: 60, y: 30 } });

    expect(line.box).toEqual({ x: 19.5, y: 29.5, width: 41, height: 1 });
    // From the top left of what people see
    expect(line.dict.numbers("L")).toEqual([30, 20, 30, 60]);
    expect(lookOf(line)).toContain("0.5 0.5 m");
    expect(lookOf(line)).toContain("40.5 0.5 l");
  });

  it("have ends of any kind, with a color of their own inside", () => {
    const [from, to] = [
      { x: 50, y: 50 },
      { x: 90, y: 50 },
    ];
    const ends = [
      ...(["OpenArrow", "ClosedArrow", "ROpenArrow", "RClosedArrow", "Circle"] as const),
      ...(["Square", "Diamond", "Butt", "Slash"] as const),
    ];
    const page = newPage();

    const lines = ends.map(end => addLineAnnotation(page, { from, to }, { end, stroke: "#00f" }));

    expect(lines.map(({ dict }) => dict.array("LE")?.[1])).toEqual(
      ends.map(end => PdfName.of(end)),
    );
    expect(new Set(lines.map(line => lookOf(line).join())).size).toBe(ends.length);

    const line = addLineAnnotation(
      page,
      { from, to },
      { start: "Circle", stroke: "#00f", fill: "#fff" },
    );

    expect(line.dict.numbers("IC")).toEqual([1, 1, 1]);
    expect(lookOf(line)).toContain("1 1 1 rg");
    // Without an end, there is nothing to fill
    expect(addLineAnnotation(page, { from, to }, { fill: "#fff" }).dict.has("IC")).toBe(false);
  });

  // The corners of an arrow are further away from its tip than the line is long
  it("have all of their arrow in their box, wherever it goes to", () => {
    const page = newPage();
    const from = { x: 100, y: 50 };

    for (const end of ["ClosedArrow", "RClosedArrow"] as const) {
      for (let angle = 0; angle < 360; angle += 10) {
        const turn = Matrix.rotate(angle);
        const to = turn.andThen(Matrix.translate(100, 50)).apply({ x: 0.1, y: 0 });
        const { box } = addLineAnnotation(page, { from, to }, { end });

        for (const [x, y] of [
          [8, 4.6],
          [8, -4.6],
        ]) {
          // Its line has a sharp corner there, which stands out by its width
          const far = 1 + 1 / Math.hypot(x, y);
          const side = end === "ClosedArrow" ? -far : far;
          const corner = turn.apply({ x: x * side, y: y * side });

          expect(Math.abs(to.x + corner.x - box.x - box.width / 2)).toBeLessThan(box.width / 2);
          expect(Math.abs(to.y + corner.y - box.y - box.height / 2)).toBeLessThan(box.height / 2);
        }
      }
    }
  });

  it("are lines with corners, which can have arrows too", () => {
    const page = newPage();
    const points = [
      { x: 20, y: 30 },
      { x: 60, y: 30 },
      { x: 60, y: 70 },
    ];
    const line = addPolyLineAnnotation(page, points, {
      end: "OpenArrow",
      contents: "Around it",
    });
    const { dict } = line;

    expect([line.type, line.contents]).toEqual(["PolyLine", "Around it"]);
    expect(dict.numbers("Vertices")).toEqual([20, 70, 60, 70, 60, 30]);
    expect(dict.array("LE")).toEqual([PdfName.of("None"), PdfName.of("OpenArrow")]);
    // The arrow goes down
    expect(lookOf(line)).toContain("0 1 -1 0 50.5 50.5 cm");

    const plain = addPolyLineAnnotation(page, points);

    expect(plain.box).toEqual({ x: 15, y: 25, width: 50, height: 50 });
    expect(plain.dict.has("LE")).toBe(false);
  });

  it("have the box that viewers draw, also in files of others", () => {
    const boxOf = (source: string) => rounded(only(withAnnotations([source])).box);

    expect(boxOf("/Subtype/Square/Rect[10 10 50 40]/BS<</W 4>>")).toEqual([12, 62, 36, 26]);
    expect(boxOf("/Subtype/Circle/Rect[10 10 50 40]/BS<</W 2>>/RD[1 2 3 4]")).toEqual([
      ...[12, 65, 34, 22],
    ]);
    // Nothing is left of it with this line
    expect(boxOf("/Subtype/Square/Rect[10 10 50 40]/BS<</W 99>>")).toEqual([10, 60, 40, 30]);
    // This is not about shapes
    expect(boxOf("/Subtype/Stamp/Rect[10 10 50 40]/BS<</W 4>>")).toEqual([10, 60, 40, 30]);
  });

  // They were twice as wide on this page, and cut off at the edge of their box
  it("have lines of the right width on pages with large units", () => {
    const pdf = withAnnotations([], { page: "/UserUnit 2" });
    const box = { x: 20, y: 30, width: 60, height: 40 };
    const square = addRectangleAnnotation(pdf.pages[0], box, { strokeWidth: 6, dash: [4, 2] });
    const text = addTextBoxAnnotation(
      pdf.pages[0],
      { text: "Hi", x: 20, y: 30 },
      { width: 60, height: 40, stroke: "#000", strokeWidth: 3, fontSize: 10 },
    );

    expect(square.dict.dict("BS")?.number("W")).toBe(3);
    expect(square.dict.dict("BS")?.numbers("D")).toEqual([2, 1]);
    expect(square.box).toEqual(box);
    expect(square.dict.numbers("Rect")).toEqual([8.5, 63.5, 41.5, 86.5]);
    expect(lookOf(square)).toContain("6 w");
    expect(lookOf(square)).toContain("[4 2] 0 d");
    expect(lookOf(square)).toContain("3 3 m");
    // Viewers draw the text again when someone changes it
    expect(text.dict.dict("BS")?.number("W")).toBe(1.5);
    expect(textOf(text.dict.string("DA")!.bytes)).toBe("/Helv 5 Tf 0 0 0 rg");
  });

  it("leave out lines without a point, as from a screen that was only touched", () => {
    const page = newPage();
    const ink = addInkAnnotation(page, [[], [{ x: 5, y: 5 }], []]);

    expect(ink.dict.array("InkList")).toEqual([[5, 95]]);
  });

  it("cannot be without a size", () => {
    const [from, to] = [
      { x: 0, y: 0 },
      { x: 9, y: 9 },
    ];

    const page = newPage();

    for (const add of [
      () => addLineAnnotation(page, { from, to }, { strokeWidth: -1 }),
      () => addLineAnnotation(page, { from, to }, { dash: [0] }),
      () => addLineAnnotation(page, { from, to: { x: NaN, y: 0 } }),
      () => addLineAnnotation(page, { from, to }, { opacity: 2 }),
      () => addLineAnnotation(page, { from, to }, { stroke: "#red" }),
      // @ts-expect-error It needs both, or a radius
      () => addEllipseAnnotation(page, { x: 9, y: 9, radiusX: 5 }),
      () => addPolygonAnnotation(page, [from, to]),
      () => addPolyLineAnnotation(page, [from]),
      () => addInkAnnotation(page, []),
      () => addInkAnnotation(page, [[], []]),
      () => addNote(page, { x: NaN, y: 0, contents: "Here" }),
      () =>
        addMarkup(page, { x: 0, y: 0, width: 5, height: 5 }, { style: "highlight" as "Highlight" }),
    ]) {
      expect(add).toThrow(PdfError);
    }

    expect(getAnnotations(page).length).toBe(0);
  });
});

describe("annotations as options", () => {
  // The color came along, but not the name, because a copy with "..." only has the own properties of an object
  it("pass on who wrote them", () => {
    const page = newPage();
    const place = { x: 10, y: 10 };
    const box = { ...place, width: 20, height: 10 };
    const line = { from: place, to: { x: 50, y: 50 } };
    const first = addNote(page, { contents: "One", ...place }, { author: "Mali", color: "#0f0" });

    for (const next of [
      addNote(page, { contents: "Two", ...place }, first),
      addMarkup(page, box, first),
      addLineAnnotation(page, line, first),
      addRectangleAnnotation(page, box, first),
      addTextBoxAnnotation(page, { text: "Three", ...place }, first),
    ]) {
      expect(next.author).toBe("Mali");
    }
  });
});

describe("answers to comments", () => {
  it("know what they answer", () => {
    const pdf = withAnnotations([
      "/Subtype/Highlight/Rect[0 0 9 9]/Contents(Right?)",
      "/Subtype/Text/Rect[0 0 9 9]/IRT 10 0 R/Contents(Yes)",
      "/Subtype/Text/Rect[0 0 9 9]/IRT 11 0 R/RT/R/Contents(Thanks)",
      "/Subtype/Text/Rect[0 0 9 9]/IRT 10 0 R/Contents(No)",
      // A comment that is made of two parts
      "/Subtype/Caret/Rect[0 0 9 9]/IRT 10 0 R/RT/Group",
    ]);
    const [question, yes, thanks, no, part] = getAnnotations(pdf.pages[0]);

    expect(question.replies).toEqual([yes, no]);
    expect(yes.replies).toEqual([thanks]);
    expect(thanks.replyTo).toBe(yes);
    expect(no.replyTo).toBe(question);
    expect([question.replyTo, part.replyTo]).toEqual([undefined, undefined]);

    removeAnnotation(question.page, question);
    // It answers a comment that is not there anymore
    expect(no.replyTo).toBeUndefined();
    expect(getAnnotations(pdf.pages[0]).length).toBe(0);
  });

  it("are found if comments are no objects of their own", () => {
    const pdf = withAnnotations(["/Subtype/Text/Rect[0 0 9 9]/IRT 20 0 R"], {
      objects: { 20: "<</Subtype/Text/Rect[0 0 9 9]>>" },
    });
    const { dict } = pdf.pages[0];

    // What it answers is not on the page
    expect(only(pdf).replyTo).toBeUndefined();

    dict.set("Annots", [...dict.array("Annots")!, new PdfDict({ Subtype: PdfName.of("Text") })]);

    const [answer, other] = getAnnotations(pdf.pages[0]);

    expect(annotationOf(pdf.pages[0], other.dict)).toBe(other);
    answer.dict.set("IRT", other.dict);
    expect([answer.replyTo, other.replies]).toEqual([other, [answer]]);

    // Only answers that name the object with its number went with it
    removeAnnotation(other.page, other);
    expect(getAnnotations(pdf.pages[0])).toEqual([]);
  });

  // Each of them made a list of all comments, which took 1.5 seconds here, and 2 milliseconds now
  it("are quick to find among thousands", () => {
    const pdf = withAnnotations(
      Array.from({ length: 3000 }, (_, i) =>
        i === 0 ? "/Subtype/Square/Rect[0 0 9 9]" : "/Subtype/Square/Rect[0 0 9 9]/IRT 10 0 R",
      ),
    );
    const [first, ...others] = getAnnotations(pdf.pages[0]);

    expect(first.replies).toHaveLength(others.length);

    const start = performance.now();

    expect(others.every(({ replyTo }) => replyTo === first)).toBe(true);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe("changing annotations", () => {
  it("get answers, which viewers show together with them", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: { width: 200, height: 100 } });
    const note = addNote(page, { x: 10, y: 20, contents: "Is this right?" });
    const yes = addReply(note, "Yes", { author: "Mali" });

    addReply(yes, "Thanks");
    addReply(note, "No");
    expect(note.replies).toHaveLength(2);
    expect(yes.author).toBe("Mali");
    // Viewers that do not know answers would draw them over the comment
    expect(yes.box).toEqual({ x: 20, y: 30, width: 0, height: 0 });

    const [saved] = loadPdf(savePdf(pdf)).pages;
    const [question, first, second, last] = getAnnotations(saved);

    expect(question.replies.map(({ contents }) => contents)).toEqual(["Yes", "No"]);
    expect(second.replyTo).toBe(first);
    expect(last.replyTo).toBe(question);
    expect(first.created).toBeInstanceOf(Date);

    removeAnnotation(question.page, question);
    expect(getAnnotations(saved).length).toBe(0);
  });

  it("get answers also if nothing in the file can refer to them", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]/Annots[<</Subtype/Text/Rect[0 0 9 9]>>]>>",
        },
      }),
    );

    addReply(only(pdf), "Yes");

    const [comment] = getAnnotations(loadPdf(savePdf(pdf)).pages[0]);

    expect(comment.replies.map(({ contents }) => contents)).toEqual(["Yes"]);
  });

  // Chrome and Firefox draw a sign over the comment if an answer has no look of its own
  it("get answers that have an empty look, so that no viewer draws them", () => {
    const page = addPage(createPdf());
    const answer = addReply(addNote(page, { x: 0, y: 0, contents: "Why?" }), "So");
    const look = answer.dict.dict("AP")?.stream("N");

    expect(look?.dict.name("Subtype")).toBe("Form");
    expect(look?.data).toHaveLength(0);
    // PDF/A does not allow hidden ones
    expect(answer.dict.number("F")).toBe(4);
  });

  // Viewers look for them only there
  it("get answers at the first one of a group", () => {
    const pdf = withAnnotations([
      "/Subtype/Caret/Rect[0 0 9 9]/Contents(new word)",
      "/Subtype/StrikeOut/Rect[0 0 9 9]/QuadPoints[0 9 9 9 0 0 9 0]/IRT 10 0 R/RT/Group",
      // Its first one is not on the page
      "/Subtype/StrikeOut/Rect[0 0 9 9]/QuadPoints[0 9 9 9 0 0 9 0]/IRT 99 0 R/RT/Group",
    ]);
    const [caret, line, other] = getAnnotations(pdf.pages[0]);

    expect(addReply(line, "No").replyTo).toBe(caret);
    expect(caret.replies).toHaveLength(1);
    expect(addReply(other, "No").replyTo).toBe(other);
  });

  it("get answers also if damaged ones answer each other", () => {
    const pdf = withAnnotations([
      "/Subtype/Text/Rect[0 0 9 9]/IRT 11 0 R",
      "/Subtype/Text/Rect[0 0 9 9]/IRT 10 0 R",
    ]);
    const [first] = getAnnotations(pdf.pages[0]);

    addReply(first, "Yes");
    expect(first.replies).toHaveLength(2);
  });

  it("get no answers if they are links, or gone", () => {
    const page = addPage(createPdf());
    const link = addLink(page, {
      area: { x: 0, y: 0, width: 9, height: 9 },
      target: { url: "x:y" },
    });
    const note = addNote(page, { x: 0, y: 0, contents: "Gone" });

    removeAnnotation(note.page, note);

    expect(() => addReply(link, "Yes")).toThrow("A link cannot have replies");
    expect(() => addReply(note, "Yes")).toThrow("The comment was removed from its page");
  });

  it("can have a file", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: { width: 200, height: 100 } });
    const data = Uint8Array.from([1, 2, 3]);

    addFileAnnotation(page, { name: "plan.txt", data, x: 10, y: 20 }, { mimeType: "text/plain" });
    addNote(page, { x: 50, y: 20, contents: "Without one" });
    data.fill(0);

    const saved = loadPdf(savePdf(pdf));
    const [comment, note] = getAnnotations(saved.pages[0]);

    expect(comment.type).toBe("FileAttachment");
    expect(comment.contents).toBe("plan.txt");
    expect(comment.file?.name).toBe("plan.txt");
    expect(comment.file?.mimeType).toBe("text/plain");
    expect([...(comment.file?.data ?? [])]).toEqual([1, 2, 3]);
    expect(note.file).toBeUndefined();
    // Those are for the whole document
    expect(getAttachments(saved).length).toBe(0);
  });

  it("have no file if it is only named", () => {
    const pdf = withAnnotations([
      "/Subtype/FileAttachment/Rect[0 0 9 9]/FS(C:/plan.txt)",
      "/Subtype/FileAttachment/Rect[0 0 9 9]/FS<</F(plan.txt)>>",
    ]);

    expect(getAnnotations(pdf.pages[0]).map(({ file }) => file)).toEqual([undefined, undefined]);
  });

  it("changes the text, and removes its formatting", () => {
    const annotation = only(
      withAnnotations(["/Subtype/Text/Rect[0 0 9 9]/Contents(Old)/RC(<p>Old</p>)"]),
    );

    updateAnnotation(annotation, { contents: "ใหม่" });
    updateAnnotation(annotation, { author: "Mali" });

    expect(annotation.contents).toBe("ใหม่");
    expect(annotation.author).toBe("Mali");
    expect(annotation.dict.has("RC")).toBe(false);
    expect(annotation.modified).toBeInstanceOf(Date);
  });

  it("hides and shows them", () => {
    const annotation = only(withAnnotations(["/Subtype/Text/Rect[0 0 9 9]/F 36"]));

    expect(annotation.visible).toBe(false);
    updateAnnotation(annotation, { visible: true });
    expect(annotation.dict.number("F")).toBe(4);
    updateAnnotation(annotation, { visible: false });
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

    removeAnnotation(page, only(pdf));

    expect(page.dict.array("Annots")).toHaveLength(1);
    expect(only(pdf).type).toBe("Link");

    removeAnnotation(page, only(pdf));

    expect(page.dict.has("Annots")).toBe(false);
  });

  // These stayed on the page, without what they answer
  it("removes the answers to answers, in any order", () => {
    const pdf = withAnnotations([
      "/Subtype/Text/Rect[0 0 9 9]/IRT 11 0 R/Contents(Thanks)/Popup 14 0 R",
      "/Subtype/Text/Rect[0 0 9 9]/IRT 12 0 R/Contents(Yes)",
      "/Subtype/Text/Rect[0 0 9 9]/Contents(Is this right?)",
      "/Subtype/Text/Rect[0 0 9 9]/Contents(Another)",
      "/Subtype/Popup/Rect[0 0 9 9]/Parent 10 0 R",
    ]);
    const [page] = pdf.pages;

    removeAnnotation(page, getAnnotations(page)[2]);

    expect(only(pdf).contents).toBe("Another");
    expect(page.dict.array("Annots")).toHaveLength(1);
  });

  it("removes and flattens one once, and only on its own page", () => {
    const pdf = createPdf();
    const [page, other] = [addPage(pdf), addPage(pdf)];
    const box = { x: 10, y: 20, width: 30, height: 40 };
    const square = addRectangleAnnotation(page, box);

    // It was gone from its own page, which the caller did not name
    expect(() => removeAnnotation(other, square)).toThrow("on another page");
    expect(() => flattenAnnotation(other, square)).toThrow("on another page");
    expect(getAnnotations(page)).toHaveLength(1);

    expect(flattenAnnotation(page, square)).toBe(true);
    // It was drawn on the page once more
    expect(flattenAnnotation(page, square)).toBe(false);
    removeAnnotation(page, square);
    page.context.settle();
    expect(textOf(pageContent(page.dict)).match(/ Do$/gm)).toHaveLength(1);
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
    expect(getAnnotations(pdf.pages[0]).length).toBe(0);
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
    expect(getAnnotations(pdf.pages[0]).length).toBe(0);
  });

  it("keeps them in their layer", () => {
    const pdf = withAnnotations(["/Subtype/Stamp/Rect[0 0 10 10]/OC 21 0 R/AP<</N 20 0 R>>"], {
      objects: { 20: SQUARE, 21: "<</Type/OCG/Name(Draft)>>" },
    });

    expect(flattened(pdf)).toContain("/OC /L1 BDC");

    // Those without a look were always seen
    const line = withAnnotations([`${LINE}/OC 21 0 R`, `${LINE}/F 2`, `${HIGHLIGHT}/F 2`], {
      objects: { 21: "<</Type/OCG/Name(Draft)>>" },
    });
    const content = flattened(line);

    expect(content[2]).toBe("/OC /L1 BDC");
    expect(content.filter(item => item === "S" || item === "f")).toEqual(["S"]);
    expect(getAnnotations(line.pages[0]).length).toBe(0);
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
    const { dict } = pdf.pages[0];

    // It does not say how it looks. The result had the answer too, which was gone
    expect(flattenAnnotations(pdf.pages[0]).map(({ ref }) => String(ref))).toEqual(["14 0 R"]);
    expect(dict.array("Annots")?.map(String)).toEqual(["14 0 R"]);
  });

  it("does not lose answers without their comment", () => {
    const pdf = withAnnotations(["/Subtype/Text/Rect[0 0 9 9]/Contents(No look)"]);
    const answer = addReply(only(pdf), "Yes");

    expect(flattenAnnotation(answer.page, answer)).toBe(false);
    expect(flattenAnnotations(pdf.pages[0])).toEqual([only(pdf)]);
    expect(only(pdf).replies).toHaveLength(1);
  });

  // Only the paper clip was left, and nothing said that the file is gone
  it("keeps files, but not the one that is asked for", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const data = Uint8Array.of(1, 2);

    addNote(page, { x: 0, y: 0, contents: "Here" });
    addReply(addFileAnnotation(page, { name: "a.txt", data, x: 30, y: 0 }), "Thanks");
    addFileAnnotation(page, { name: "b.txt", data, x: 60, y: 0 });

    expect(flattenAnnotations(page)).toEqual([]);
    expect(getAnnotations(page).map(({ file, contents }) => file?.name ?? contents)).toEqual([
      ...["a.txt", "Thanks", "b.txt"],
    ]);

    const [first] = getAnnotations(page);

    expect(flattenAnnotation(first.page, first)).toBe(true);
    expect(getAnnotations(page).map(({ file }) => file?.name)).toEqual(["b.txt"]);
  });

  it("does not keep files that are only named", () => {
    const pdf = withAnnotations(["/Subtype/FileAttachment/Rect[0 0 9 9]/FS(a)/AP<</N 20 0 R>>"], {
      objects: { 20: SQUARE },
    });

    expect(flattenPdf(pdf)).toEqual([]);
    expect(getAnnotations(pdf.pages[0]).length).toBe(0);
  });

  // It gave nothing, so that nobody knew that something is left
  it("tells what is left on all pages", () => {
    const pdf = createPdf();

    for (const contents of ["One", "Two"]) {
      const page = addPage(pdf);

      addNote(page, { x: 0, y: 0, contents }).dict.delete("AP");
      addNote(page, { x: 0, y: 0, contents: "Drawn" });
    }

    expect(flattenPdf(pdf).map(({ page, contents }) => [page, contents])).toEqual([
      [pdf.pages[0], "One"],
      [pdf.pages[1], "Two"],
    ]);
  });

  it("keeps links, and gives back what it cannot draw", () => {
    const pdf = withAnnotations([
      "/Subtype/Link/Rect[0 0 9 9]/A<</S/URI/URI(x)>>",
      "/Subtype/Text/Rect[0 0 9 9]",
      // The measures of a drawing, with lines and a text that the file does not have
      `${LINE}/LL 10`,
      `${LINE}/Cap true/Contents(5 m)`,
      `${HIGHLIGHT}/C[0 1 0]`,
    ]);
    const [page] = pdf.pages;
    const left: AnnotationType[] = ["Text", "Line", "Line"];

    expect(flattenAnnotations(page).map(({ type }) => type)).toEqual(left);
    expect(getAnnotations(page).map(({ type }) => type)).toEqual(["Link", ...left]);

    savePdf(pdf);

    // The program that made the highlight left it to viewers how it looks
    expect(textOf(pageContent(page.dict))).toContain("0 1 0 rg\n10 50 m\n90 50 l\n90 60 l");
  });
});

// Chrome, Firefox and MuPDF show them, but they stayed comments, and flattenPdf() did not tell it
describe("text boxes that do not say how they look", () => {
  const BOX = "/Subtype/FreeText/Rect[20 30 120 80]/Contents(Hello)/DA(/Helv 10 Tf 1 0 0 rg)";
  const NO_LINE = "/Border[0 0 0]";
  const contentOf = (source: string, page?: string): string =>
    flattened(withAnnotations([source], { page })).join(" ");
  /** Where the text is, and which one, as people see the page */
  const textsOf = (source: string) => {
    const pdf = withAnnotations([source]);

    expect(flattenAnnotations(pdf.pages[0])).toEqual([]);

    return extractText(loadPdf(savePdf(pdf)).pages[0]).lines.map(line => ({
      text: line.text,
      x: Math.round(line.box.x),
      y: Math.round(line.box.y),
      width: line.box.width,
    }));
  };

  it("are their text, on their color, with a line around them", () => {
    const content = contentOf(`${BOX}/C[1 1 0]/BS<</W 2/S/D/D[4 2]>>`);

    expect(content).toContain("1 1 0 rg 1 0 0 RG 2 w [4 2] 0 d");
    expect(content).toContain("1 1 98 48 re B");
    // Below the upper side, and to the right of the left one
    expect(textsOf(BOX + NO_LINE).map(({ text, x, y }) => [text, x, y])).toEqual([
      ["Hello", 22, 23],
    ]);
    // Without a color and a line, there is only the text. It was on a black area
    expect(contentOf(BOX + NO_LINE)).not.toContain(" re ");
    // The usual line is 1 wide
    expect(contentOf(BOX)).toContain("1 0 0 RG 0.5 0.5 99 49 re S");
  });

  it("have as many lines as they need, at the side that the file says", () => {
    const words = "/Contents(Hello all of the beautiful world\\rBye)";
    const box = `/Subtype/FreeText/Rect[20 30 120 90]/DA(/Helv 10 Tf)${words}${NO_LINE}`;
    const lines = textsOf(box);
    const right = textsOf(`${box}/Q 2`);

    expect(lines.map(({ text }) => text)).toEqual(["Hello all of the", "beautiful world", "Bye"]);
    expect(right.map(({ x, width }) => Math.round(x + width))).toEqual([118, 118, 118]);
  });

  it("are 12 high, and cut off, if the file leaves that to viewers", () => {
    const box = "/Subtype/FreeText/Rect[20 30 120 40]/Contents(One\\nTwo)/DA(/Helv 0 Tf 0 g)";

    expect(contentOf(box + NO_LINE)).toMatch(/0 0 100 10 re W n .*\/F1 12 Tf/);
    expect(contentOf(BOX + NO_LINE)).not.toContain(" W n ");
  });

  it("can be turned, and so can their page", () => {
    // The first letter is at the lower left corner, the lower right one, and the upper right one
    expect(textsOf(`${BOX}${NO_LINE}/Rotate 90`).map(({ x, y }) => [x, y])).toEqual([[23, 45]]);
    expect(contentOf(`${BOX}${NO_LINE}/Rotate 90`)).toContain("0 -1 1 0 20 70 cm");
    expect(contentOf(`${BOX}${NO_LINE}/Rotate 180`)).toContain("-1 0 0 -1 120 70 cm");
    expect(contentOf(`${BOX}${NO_LINE}/Rotate -90`)).toContain("0 1 -1 0 120 20 cm");
    // As on paper that someone turns
    expect(contentOf(BOX + NO_LINE, "/Rotate 90")).toContain("0 1 -1 0 80 20 cm");
  });

  it("have a line to what they are about", () => {
    const content = contentOf(
      `${BOX}/IT/FreeTextCallout/RD[40 10 0 20]/CL[25 35 40 60 60 60]/LE/OpenArrow`,
    );

    // From (25, 35) on, and the arrow is there
    expect(content).toContain("25 65 m 40 40 l 60 40 l");
    expect(content).toContain("-8 -4.6 m 0 0 l -8 4.6 l");
    // 40 less at the left side, 10 at the bottom, and 20 at the top
    expect(content).toContain("1 0 0 1 60 40 cm q 1 0 0 RG 0.5 0.5 59 19 re S");
  });

  it("have the font that the form has for the name", () => {
    const font = "/F9<</Type/Font/Subtype/Type1/BaseFont/Courier-Bold>>";
    const box = `/Subtype/FreeText/Rect[20 30 120 80]/Contents(Hello)/DA(/F9 10 Tf)${NO_LINE}`;
    const pdf = withAnnotations([box]);

    pdf.objects.trailer
      .dict("Root")
      ?.set(
        "AcroForm",
        loadPdf(
          makePdf({ objects: { ...ONE_PAGE, 9: `<</DR<</Font<<${font}>>>>>>` } }),
        ).objects.get(9),
      );
    flattened(pdf);

    const fonts = pdf.pages[0].dict.dict("Resources")?.dict("Font");

    expect(fonts?.dict("F1")?.name("BaseFont")).toBe("Courier-Bold");
  });

  // Nothing would be left of the text
  it("stay if no font has their letters, without an error", () => {
    const thai = "/Subtype/FreeText/Rect[20 30 120 80]/DA(/Helv 10 Tf)/Contents<FEFF0E2A0E27>";
    const pdf = withAnnotations([thai, BOX]);

    const told: PdfError[] = [];
    // As in production, where letters without a font are not an error
    const other = loadPdf(savePdf(pdf), { onError: error => told.push(error) });

    for (const document of [pdf, other]) {
      expect(flattenPdf(document).map(({ contents }) => contents)).toEqual(["สว"]);
      expect(getAnnotations(document.pages[0])).toHaveLength(1);
    }

    expect(told).toEqual([]);
  });

  it("are gone if nobody can see them", () => {
    const pdf = withAnnotations([`${BOX}/F 2`, "/Subtype/FreeText/Rect[5 5 5 5]/Contents(A)"]);

    expect(flattened(pdf).join(" ")).not.toMatch(/BT|re/);
    expect(getAnnotations(pdf.pages[0])).toEqual([]);
  });
});

describe("shapes that do not say how they look", () => {
  /** What is drawn for one, without what is around it */
  const drawn = (source: string): string[] =>
    flattened(withAnnotations([source])).filter(line => !/^[qQ]$|^1 0 0 -1 0 100 cm$/.test(line));

  it("are areas with an edge that stays inside", () => {
    const box = "/Rect[10 20 60 40]/RD[1 2 3 4]/C[1 0 0]/IC[0 1 0]/BS<</W 2/S/D/D[4 2]>>";
    const look = ["0 1 0 rg", "1 0 0 RG", "2 w", "[4 2] 0 d"];

    expect(drawn(`/Subtype/Square${box}`)).toEqual([
      ...look,
      // From 11 to 57, and from 22 to 36, less half of the edge on all sides. The numbers of `/RD` are
      // left, bottom, right and top in other programs, and not as the standard says
      ...["12 65 m", "56 65 l", "56 77 l", "12 77 l", "h", "B"],
    ]);

    const circle = drawn(`/Subtype/Circle${box}`);

    expect(circle.slice(0, 5)).toEqual([...look, "12 71 m"]);
    expect(circle.filter(line => line.endsWith(" c")).map(line => line.slice(-7))).toEqual([
      ...["34 65 c", "56 71 c", "34 77 c", "12 71 c"],
    ]);
    expect(drawn("/Subtype/Square/Rect[10 20 60 40]/C[]")).toEqual([]);
    expect(drawn("/Subtype/Square/Rect[10 20 11 21]/BS<</W 9>>")).toEqual([]);
  });

  it("are as large as the units of their page say", () => {
    const pdf = withAnnotations(["/Subtype/Square/Rect[10 20 60 40]/BS<</W 2/S/D/D[4]>>"]);

    pdf.pages[0].dict.set("UserUnit", 3);

    // The page is 300 points high
    expect(flattened(pdf).join(" ")).toContain(
      "6 w [12] 0 d 33 183 m 177 183 l 177 237 l 33 237 l h S",
    );
  });

  it("are lines through points", () => {
    const points = "10 10 60 10 60 60";
    const path = ["10 90 m", "60 90 l", "60 40 l"];

    expect(drawn(`/Subtype/Polygon/Vertices[${points}]/IC[1]`)).toEqual([
      ...["1 g", "0 0 0 RG", ...path, "h", "B"],
    ]);
    expect(drawn(`/Subtype/PolyLine/Vertices[${points}]/Border[0 0 3[2]]`)).toEqual([
      ...["0 0 0 RG", "3 w", "[2] 0 d", ...path, "S"],
    ]);
    // Several lines, of which one is a dot, and one is damaged
    expect(drawn(`/Subtype/Ink/InkList[[${points}][5 5]null]/C[0]/IC[1]`)).toEqual([
      ...["0 G", "1 J", "1 j", ...path, "S"],
      ...["0 G", "1 J", "1 j", "5 95 m", "5.01 95 l", "S"],
    ]);
  });

  it("have arrows and other signs at the ends of lines", () => {
    expect(drawn(`${LINE}/LE[/OpenArrow/ClosedArrow]/BS<</W 2>>/IC[1 0 0]`)).toEqual([
      // An arrow that is closed covers the end of the line
      ...["0 0 0 RG", "2 w", "10 50 m", "94 50 l", "S"],
      ...["-2 0 0 -2 10 50 cm", "0 0 0 RG", "-8 -4.6 m", "0 0 l", "-8 4.6 l", "S"],
      ...["2 0 0 2 110 50 cm", "1 0 0 rg", "0 0 0 RG", "-8 -4.6 m", "0 0 l", "-8 4.6 l", "h", "B"],
    ]);
    // It points to where the line comes from, on a page that has its top at 100
    expect(drawn("/Subtype/PolyLine/Vertices[10 10 60 10 60 60]/LE[/None/Slash]")).toContain(
      "0 -1 1 0 60 40 cm",
    );
    expect(drawn(`${LINE}/LE[/Circle/Unknown]`)).toContain("13 50 m");
    // Every object of JavaScript has something with this name
    expect(drawn(`${LINE}/LE[/Circle/constructor]`)).toContain("13 50 m");
  });

  it("may have more color than there is", () => {
    // Flattening them was an error, and that of the whole document with them
    expect(drawn(`${LINE}/C[255 0 -1]/CA 2/Border[0 0 1[0 0]]`)).toEqual([
      ...["1 0 0 RG", "10 50 m", "110 50 l", "S"],
    ]);
    expect(drawn(`${HIGHLIGHT}/C[255 255 0]/CA 2`)).toContain("1 1 0 rg");
  });
});

describe("text in an area", () => {
  it("has what is mostly in there", () => {
    const page = addPage(createPdf());

    drawText(page, { text: "Name: Somchai\nCity: Trang", x: 40, y: 40 });

    const text = extractText(page);
    const [{ box }] = findText(text, "Trang");

    expect(extractTextIn(text, box)).toBe("Trang");
    expect(extractTextIn(text, { ...box, y: 40, height: 40 })).toBe("e: Som\nTrang");
    expect(extractTextIn(text, { x: 0, y: 0, width: 10, height: 10 })).toBe("");
  });

  it("has a space between words that are apart", () => {
    const page = addPage(createPdf());

    // Nothing is drawn between them
    drawText(page, { text: "Name", x: 40, y: 40 });
    drawText(page, { text: "Somchai", x: 90, y: 40 });

    const text = extractText(page);

    expect(extractTextIn(text, { x: 40, y: 40, width: 200, height: 20 })).toBe("Name Somchai");
    expect(extractTextIn(text, { x: 90, y: 40, width: 200, height: 20 })).toBe("Somchai");
  });

  it("can have any angle, and its corners in both directions", () => {
    const page = addPage(createPdf());

    drawText(page, { text: "Name: Somchai\nCity: Trang", x: 40, y: 40 });

    const text = extractText(page);
    const [{ box }] = findText(text, "Trang");
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    // A square that stands on a corner
    const [top, right] = [
      { x, y: y - 18 },
      { x: x + 18, y },
    ];
    const [bottom, left] = [
      { x, y: y + 18 },
      { x: x - 18, y },
    ];

    expect(extractTextIn(text, { x: x - 18, y: y - 18, width: 36, height: 36 })).toBe(
      "e: Som\nTrang",
    );
    expect(extractTextIn(text, { quads: [[top, right, bottom, left]] })).toBe("S\nTrang");
    expect(extractTextIn(text, { quads: [[left, bottom, right, top]] })).toBe("S\nTrang");
  });

  // Each area needed the place of every letter again, so 1000 areas of a page took a second
  it("is found without looking at the letters again for each area", () => {
    const page = addPage(createPdf());

    drawText(page, { text: "Name: Somchai", x: 40, y: 40 });

    const text = extractText(page);
    let count = 0;

    for (const { glyph } of text.glyphLines[0].glyphs) {
      const { x } = glyph!;

      Object.defineProperty(glyph, "x", { get: () => (count++, x) });
    }

    expect(extractTextIn(text, { x: 40, y: 40, width: 200, height: 20 })).toBe("Name: Somchai");

    const once = count;

    expect(once).toBeGreaterThan(0);
    expect(extractTextIn(text, { x: 40, y: 40, width: 30, height: 20 })).toBe("Name");
    expect(count).toBe(once);
  });
});

it("writes the addresses of bookmarks in ASCII", () => {
  // They were written as UTF-16, which viewers do not expect in an address
  const pdf = createPdf();
  const { dict, target } = addBookmark(pdf, "Map", {
    target: { url: "https://example.com/แผนที่" },
  });

  expect(target?.url).toBe(
    "https://example.com/%E0%B9%81%E0%B8%9C%E0%B8%99%E0%B8%97%E0%B8%B5%E0%B9%88",
  );
  expect(dict.dict("A")).toBeInstanceOf(PdfDict);
});
