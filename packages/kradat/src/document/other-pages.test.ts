/** What is on one page, and belongs to others: it must not come along, get lost, or lead somewhere else. */

import { makePdf, streamSource } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { getAnnotations, removeAnnotation } from "../annotations/annotation";
import { flattenAnnotations } from "../annotations/flatten-annotations";
import { getFormValues } from "../forms/fill-form";
import { flattenField, flattenForm } from "../forms/flatten-form";
import { getField, getFields, getTextField } from "../forms/get-fields";
import { removeField } from "../forms/remove-field";
import { updateField } from "../forms/update-field";
import { drawText } from "../graphics/draw-text";
import { deref, PdfDict, toDict } from "../syntax/values";
import { extractText } from "../text/extract-text";
import { addPagesFrom } from "./add-pages-from";
import { getBookmarks } from "./bookmarks";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { drawPage } from "./draw-page";
import { flattenPdf } from "./flatten";
import { loadPdf } from "./load";
import { extractPages } from "./merge";
import type { PdfPage } from "./page";
import { addPage, movePage, removePage } from "./pages";
import { redact } from "./redact";
import { savePdf } from "./save";

const ON_PAGE = "/Type/Annot/Rect[10 10 90 30]";
const WIDGET = `/Subtype/Widget${ON_PAGE}`;

interface Parts {
  /** What the catalog has as well */
  catalog?: string;
  /** What each page has as well */
  pages: readonly string[];
  /** What the list of pages has for all of them */
  above?: string;
  /** Objects from 20 on */
  objects?: Record<number, string>;
}

/** A document whose pages are as wide as 100, 101, 102 and so on, to know them again */
const withPages = ({ catalog = "", pages, above = "", objects = {} }: Parts): Uint8Array =>
  makePdf({
    objects: {
      1: `<</Type/Catalog/Pages 2 0 R${catalog}>>`,
      2: `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${i + 3} 0 R`).join(" ")}]${above}>>`,
      ...Object.fromEntries(
        pages.map((page, i) => [
          i + 3,
          `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${100 + i} 100]${page}>>`,
        ]),
      ),
      ...objects,
    },
  });

const getAnnotationDicts = ({ dict }: PdfPage): PdfDict[] =>
  dict.array("Annots")!.map(item => deref(item) as PdfDict);

const textIn = (pdf: PdfDocument): string =>
  new TextDecoder("latin1").decode(savePdf(pdf, { objectStreams: false }));

describe("what is on a page that is not taken", () => {
  const FORM = "/AcroForm<</Fields[20 0 R 21 0 R]/CO[21 0 R]>>";
  const field = `<<${WIDGET}/FT/Tx/T(salary)/V(SECRET)/P 4 0 R>>`;
  const note = `<<${ON_PAGE}/Subtype/Text/Contents(SECRET)/P 4 0 R>>`;
  const button = (actions: string): string => `<<${WIDGET}/FT/Btn/Ff 65536/T(button)${actions}>>`;
  const both = { catalog: FORM, pages: ["/Annots[20 0 R]", "/Annots[21 0 R]"] };

  // The value of the field was in the new file: whoever got only the first page could read it. And comments that had an
  // answer on the other page were still in the document after the page was removed
  for (const [name, parts] of Object.entries<Parts>({
    "a field that a button empties": {
      ...both,
      objects: { 20: button("/A<</S/ResetForm/Fields[21 0 R]>>"), 21: field },
    },
    "a field that a button sends after something else": {
      ...both,
      objects: {
        20: button("/A<</S/Named/N/Print/Next[<</S/SubmitForm/F(x)/Fields[21 0 R]>>]>>"),
        21: field,
      },
    },
    "a field that a button hides when the mouse is on it": {
      ...both,
      objects: { 20: button("/AA<</E<</S/Hide/T 21 0 R>>>>"), 21: field },
    },
    "a field that the page empties when it opens": {
      ...both,
      pages: ["/AA<</O<</S/ResetForm/Fields[21 0 R]>>>>", "/Annots[21 0 R]"],
      objects: { 20: button(""), 21: field },
    },
    "the group of a field that a button empties": {
      catalog: "/AcroForm<</Fields[20 0 R 22 0 R]>>",
      pages: both.pages,
      objects: {
        20: button("/A<</S/ResetForm/Fields[22 0 R]>>"),
        21: `<<${WIDGET}/FT/Tx/T(salary)/V(SECRET)/Parent 22 0 R>>`,
        22: "<</T(group)/Kids[21 0 R]>>",
      },
    },
    "a comment that a button hides": {
      catalog: "/AcroForm<</Fields[20 0 R]>>",
      pages: both.pages,
      objects: { 20: button("/A<</S/Hide/T 21 0 R>>"), 21: note },
    },
    "a comment that another one answers": {
      pages: both.pages,
      objects: { 20: `<<${ON_PAGE}/Subtype/Text/IRT 21 0 R>>`, 21: note },
    },
    "a comment with its window on this page": {
      pages: both.pages,
      objects: { 20: `<<${ON_PAGE}/Subtype/Popup/Parent 21 0 R>>`, 21: note },
    },
    // The list of all parts was in the new file, such as with the names of all customers
    "the part of the document for another customer": {
      catalog: "/DPartRoot<</Type/DPartRoot/DPartRootNode 20 0 R>>",
      pages: ["/DPart 22 0 R", "/DPart 24 0 R"],
      objects: {
        20: "<</Type/DPart/DParts[[21 0 R 23 0 R]]>>",
        21: "<</Type/DPart/Parent 20 0 R/DParts[[22 0 R]]>>",
        22: "<</Type/DPart/Parent 21 0 R/Start 3 0 R/DPM<</Name(Mali)>>>>",
        23: "<</Type/DPart/Parent 20 0 R/DParts[[24 0 R]]/DPM<</Name(SECRET)>>>>",
        24: "<</Type/DPart/Parent 23 0 R/Start 4 0 R/DPM<</Name(SECRET)>>>>",
      },
    },
  })) {
    it(`does not come along: ${name}`, () => {
      const file = withPages(parts);

      expect(textIn(loadPdf(file))).toContain("SECRET");
      expect(textIn(extractPages(loadPdf(file), [0]))).not.toContain("SECRET");
    });

    it(`does not stay when its page is removed: ${name}`, () => {
      const pdf = loadPdf(withPages(parts));

      removePage(pdf, pdf.pages[1]);
      expect(textIn(pdf)).not.toContain("SECRET");
      expect(textIn(loadPdf(savePdf(pdf)))).not.toContain("SECRET");
    });
  }

  it("does not come along with an article that goes on there", () => {
    const article = {
      20: "<</Type/Thread/F 21 0 R/I<</Title(SECRET)>>>>",
      21: "<</Type/Bead/T 20 0 R/N 22 0 R/V 22 0 R/P 3 0 R/R[0 0 9 9]>>",
      22: "<</Type/Bead/N 21 0 R/V 21 0 R/P 4 0 R/R[0 0 9 9]>>",
    };

    for (const page of [
      "/B[21 0 R]",
      "/Annots[<</Type/Annot/Subtype/Link/Rect[0 0 9 9]/A<</S/Thread/D 20 0 R/B 22 0 R>>>>]",
    ]) {
      const file = withPages({
        catalog: "/Threads[20 0 R]",
        pages: [page, "/B[22 0 R]"],
        objects: article,
      });

      expect(textIn(extractPages(loadPdf(file), [0]))).not.toContain("SECRET");
    }
  });

  it("stays in the part of the document with the pages that are left", () => {
    const pdf = loadPdf(
      withPages({
        catalog: "/DPartRoot<</Type/DPartRoot/DPartRootNode 20 0 R>>",
        pages: Array(3).fill("/DPart 21 0 R"),
        objects: {
          20: "<</Type/DPart/DParts[[21 0 R]]>>",
          21: "<</Type/DPart/Parent 20 0 R/Start 3 0 R/End 5 0 R/DPM<</Name(Mali)>>>>",
        },
      }),
    );
    const [first, second, third] = pdf.pages;
    const part = first.dict.dict("DPart")!;

    removePage(pdf, third);
    savePdf(pdf);
    expect([part.ref("Start"), part.ref("End")]).toEqual([first.ref, second.ref]);
    removePage(pdf, first);
    savePdf(pdf);
    expect([part.ref("Start"), part.ref("End")]).toEqual([second.ref, undefined]);
    expect(textIn(pdf)).toContain("Mali");
  });

  it("is still what a button empties, by its name", () => {
    const file = withPages({
      ...both,
      objects: { 20: button("/A<</S/ResetForm/Fields[21 0 R 20 0 R]>>"), 21: field },
    });
    const fieldsOf = (pdf: PdfDocument) =>
      getFields(pdf)
        .find(({ name }) => name === "button")!
        .dict.dict("A")!
        .array("Fields")!
        .map(item => {
          const value = deref(item);

          return value instanceof PdfDict ? value.text("T") : (value as { text: string }).text;
        });

    expect(fieldsOf(extractPages(loadPdf(file), [0]))).toEqual(["salary", "button"]);

    // The other page can come later
    const pdf = createPdf();
    const source = loadPdf(file);

    addPagesFrom(pdf, source, { pages: [0] });
    addPagesFrom(pdf, source, { pages: [1] });
    expect(getFormValues(loadPdf(savePdf(pdf)))).toEqual({ salary: "SECRET" });
  });

  it("stays if it is on another page as well", () => {
    const pdf = loadPdf(
      withPages({ pages: ["/Annots[20 0 R]", "/Annots[20 0 R]"], objects: { 20: note } }),
    );

    removePage(pdf, pdf.pages[1]);
    expect(getAnnotations(loadPdf(savePdf(pdf)).pages[0]).map(a => a.contents)).toEqual(["SECRET"]);
  });

  // It counted as one that is on several pages also when the others were gone, and stayed in the file with its value
  it("does not stay when the last of its pages is removed", () => {
    for (const order of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]) {
      const pdf = loadPdf(
        withPages({
          catalog: "/AcroForm<</Fields[20 0 R]>>",
          pages: [...Array(3).fill("/Annots[20 0 R]"), ""],
          objects: { 20: `<<${WIDGET}/FT/Tx/T(salary)/V(SECRET)>>` },
        }),
      );
      const pages = [...pdf.pages];

      for (const [i, number] of order.entries()) {
        expect(getFormValues(pdf)).toEqual({ salary: "SECRET" });
        removePage(pdf, pages[number]);
        expect(textIn(pdf).includes("SECRET")).toBe(i < 2);
      }

      expect(getFormValues(loadPdf(savePdf(pdf)))).toEqual({});
    }
  });

  // With the name of the field, all places of it were hidden, also those that nobody wanted to hide (12.6.4.10)
  describe("one of the places of a field that is hidden", () => {
    const places = {
      20: "<</FT/Tx/T(name)/V(Jane)/Kids[21 0 R 22 0 R]>>",
      21: `<<${WIDGET}/Parent 20 0 R>>`,
      22: `<<${WIDGET}/Parent 20 0 R>>`,
    };

    it("is left out if its page is", () => {
      const pdf = loadPdf(
        withPages({
          catalog: "/AcroForm<</Fields[20 0 R 23 0 R]>>",
          pages: ["/Annots[21 0 R 23 0 R]", "/Annots[22 0 R]"],
          objects: { ...places, 23: button("/A<</S/Hide/T[21 0 R 22 0 R]>>") },
        }),
      );
      const [copy] = loadPdf(savePdf(extractPages(pdf, [0]))).pages;
      const [shown, hides] = getAnnotationDicts(copy);

      expect(hides.dict("A")!.array("T")!.map(deref)).toEqual([shown, null]);
    });

    it("is still the same if the page hides it", () => {
      const pdf = loadPdf(
        withPages({
          catalog: "/AcroForm<</Fields[20 0 R 23 0 R]>>",
          pages: [
            "/AA<</O<</S/Hide/T 21 0 R>>/C 25 0 R>>/Annots[21 0 R 23 0 R 24 0 R]",
            "/Annots[22 0 R]",
          ],
          objects: {
            ...places,
            23: button("/A 25 0 R"),
            24: `<<${ON_PAGE}/Subtype/Text/Contents(note)>>`,
            // The page and the button share it
            25: "<</S/Hide/T 24 0 R>>",
          },
        }),
      );
      const [copy] = loadPdf(savePdf(extractPages(pdf, [0, 1]))).pages;
      const [place, hides, hidden] = getAnnotationDicts(copy);
      const events = copy.dict.dict("AA")!;

      expect(events.dict("O")!.get("T")).toBe(place);
      expect([events.dict("C")!.get("T"), hides.dict("A")!.get("T")]).toEqual([hidden, hidden]);
    });
  });
});

// It went with the last one below it, and its value too
it("a field of a damaged file stays without those below it if it is on a page itself", () => {
  const pdf = loadPdf(
    withPages({
      catalog: "/AcroForm<</Fields[20 0 R]>>",
      pages: ["/Annots[20 0 R]", "/Annots[21 0 R]"],
      objects: {
        20: `<<${WIDGET}/FT/Tx/T(top)/V(Jane)/Kids[21 0 R]>>`,
        21: `<<${WIDGET}/FT/Tx/T(below)/V(Joe)/Parent 20 0 R>>`,
      },
    }),
  );

  expect(getFormValues(pdf)).toEqual({ top: "Jane", "top.below": "Joe" });
  removePage(pdf, pdf.pages[1]);
  expect(getFormValues(pdf)).toEqual({ top: "Jane" });
  expect(getFormValues(loadPdf(savePdf(pdf)))).toEqual({ top: "Jane" });
});

// Only the last of the pages had them in the new file. The others had empty dictionaries in their place
describe("a list of resources for all pages", () => {
  const image = (data: string): string =>
    streamSource(
      data,
      "/Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8",
    );
  const drawing = (content: string, more: string): string =>
    streamSource(content, `/Subtype/Form/BBox[0 0 9 9]${more}`);
  /** The first page draws the logo in many ways, and the second one has all secrets */
  const objects = {
    20: "<</XObject 21 0 R/Font<</T3 26 0 R/T4 27 0 R>>/Pattern<</P1 28 0 R/P2 29 0 R>>/ExtGState<</G1<</SMask<</S/Alpha/G 30 0 R>>>>/G2<</SMask<</S/Alpha/G 31 0 R>>>>>>/Properties<</L1<</Type/OCG/Name(LOGO layer)>>/L2<</Type/OCG/Name(SECRET layer)>>>>/ColorSpace<</DefaultGray[/CalGray<</WhitePoint[1 1 1]>>]>>>>",
    21: "<</I1 22 0 R/I2 23 0 R/F1 24 0 R/F2 25 0 R/A1 34 0 R>>",
    22: image("LOGO"),
    23: image("SECRET image"),
    24: drawing("/I1 Do (LOGO form) Tj", "/Resources 20 0 R"),
    25: drawing("/I2 Do (SECRET form) Tj", "/Resources 20 0 R"),
    26: "<</Type/Font/Subtype/Type3/Resources 20 0 R/CharProcs<</a 32 0 R>>>>",
    27: "<</Type/Font/Subtype/Type3/Resources 20 0 R/CharProcs<</a 33 0 R>>>>",
    28: streamSource("/I1 Do (LOGO pattern) Tj", "/PatternType 1/Resources 20 0 R"),
    29: streamSource("/I2 Do (SECRET pattern) Tj", "/PatternType 1/Resources 20 0 R"),
    30: drawing("/F1 Do (LOGO mask) Tj", "/Resources 20 0 R"),
    31: drawing("/F2 Do (SECRET mask) Tj", "/Resources 20 0 R"),
    32: streamSource("/I1 Do (LOGO glyph) Tj"),
    33: streamSource("/I2 Do (SECRET glyph) Tj"),
    34: image("LOGO of an annotation"),
    35: drawing("/A1 Do", ""),
    36: `<<${ON_PAGE}/Subtype/Stamp/AP<</N 35 0 R>>>>`,
    37: streamSource("/OC /L1 BDC /I1 Do /F1 Do /T3 9 Tf /P1 scn /G1 gs EMC"),
    38: streamSource("/OC /L2 BDC /I2 Do /F2 Do /T4 9 Tf /P2 scn /G2 gs EMC"),
  };
  const PAGES = ["/Contents 37 0 R/Annots[36 0 R]", "/Contents 38 0 R", "", "/Contents 38 0 R"];
  const FILES = {
    "that all pages refer to": withPages({
      pages: PAGES.map(page => `${page}/Resources 20 0 R`),
      objects,
    }),
    "that all pages have from above": withPages({
      pages: PAGES,
      objects,
      above: "/Resources 20 0 R",
    }),
  };
  const LOGOS = ["", " form", " pattern", " mask", " glyph"].map(what => `LOGO${what}`);

  // Files of jsPDF and others are like that. Whoever got one page also got the images of all others
  for (const [name, file] of Object.entries(FILES)) {
    it(`${name} only comes along with what a page uses`, () => {
      const [added, drawn, left] = [createPdf(), createPdf(), loadPdf(file)];
      const source = loadPdf(file);

      addPagesFrom(added, source, { pages: [0, 2] });
      drawPage(addPage(drawn), { page: source.pages[0], x: 0, y: 0 });
      removePage(left, left.pages[3]);
      removePage(left, left.pages[1]);

      for (const pdf of [extractPages(source, [0]), added, left]) {
        const text = textIn(pdf);

        expect(text).not.toContain("SECRET");
        [...LOGOS, "LOGO layer", "LOGO of an annotation"].forEach(logo =>
          expect(text).toContain(logo),
        );
        expect(text).toContain("DefaultGray");
      }

      const text = textIn(drawn);

      expect(text).not.toContain("SECRET");
      LOGOS.forEach(logo => expect(text).toContain(logo));
      expect(textIn(extractPages(source, [2]))).not.toMatch(/SECRET|LOGO/);
    });

    it(`${name} stays right for a page that is drawn on again after saving`, () => {
      const pdf = loadPdf(file);
      const [page] = pdf.pages;

      drawText(page, { text: "First", x: 9, y: 9 });
      removePage(pdf, pdf.pages[1]);
      removePage(pdf, pdf.pages[2]);
      savePdf(pdf);
      // Its font got a name in the list that the page had before, and so the text was not there
      drawText(page, { text: "Second", x: 9, y: 30 }, { font: "Times-Roman" });

      const fonts = loadPdf(savePdf(pdf)).pages[0].dict.dict("Resources")?.dict("Font");

      expect(fonts?.entries().flatMap(([, font]) => toDict(font)?.name("BaseFont") ?? [])).toEqual([
        "Helvetica",
        "Times-Roman",
      ]);
      expect(textIn(pdf)).not.toContain("SECRET");
    });

    it(`${name} stays as it is if all pages stay`, () => {
      const [pdf, removed] = [loadPdf(file), loadPdf(file)];

      expect(textIn(extractPages(pdf, [0, 1, 2, 3]))).toContain("SECRET image");
      // The last page still draws all of it
      removePage(removed, removed.pages[1]);
      expect(textIn(removed)).toContain("SECRET image");
      expect(textIn(removed)).toContain("SECRET glyph");
      // It is still in the list of the document, but on none of its pages
      removePage(removed, removed.pages[2]);
      expect(textIn(extractPages(removed, [0, 1]))).not.toContain("SECRET");
    });
  }
});

describe("a list of resources that lacks something", () => {
  const image = (data: string): string => streamSource(data, "/Subtype/Image/Width 1/Height 1");
  const parts = {
    above: "/Resources<</XObject<</I 20 0 R/X 21 0 R/S 22 0 R>>/Font<</F 23 0 R/G 24 0 R>>>>",
    objects: {
      20: image("LOGO"),
      22: image("SECRET"),
      23: "<</Type/Font/Subtype/Type1/BaseFont/Courier>>",
      24: "<</Type/Font/Subtype/Type1/BaseFont/SECRET>>",
      30: streamSource("/X Do"),
      31: streamSource("/S Do /G 9 Tf"),
    },
  };

  // Chrome takes a kind from the page that is not in the list of a form. The image was not there anymore
  it("keeps what a form takes from the page", () => {
    const file = withPages({
      ...parts,
      pages: ["/Contents 30 0 R", "/Contents 31 0 R"],
      objects: {
        ...parts.objects,
        21: streamSource(
          "/Inner Do /F 9 Tf",
          "/Subtype/Form/BBox[0 0 9 9]/Resources<</XObject<</Inner 25 0 R>>>>",
        ),
        25: streamSource("/I Do /F 9 Tf", "/Subtype/Form/BBox[0 0 9 9]/Resources<</Font<<>>>>"),
      },
    });
    const left = loadPdf(file);

    removePage(left, left.pages[1]);

    for (const pdf of [left, extractPages(loadPdf(file), [0])]) {
      const saved = loadPdf(savePdf(pdf));
      const list = saved.pages[0].dict.dict("Resources");

      expect([list?.dict("Font")?.keys(), list?.dict("XObject")?.has("X")]).toEqual([["F"], true]);
      expect(textIn(pdf)).not.toContain("SECRET");
    }
  });

  it("keeps nothing for a page without content", () => {
    const pdf = loadPdf(
      withPages({
        ...parts,
        pages: ["", "/Contents 31 0 R"],
        objects: { ...parts.objects, 21: image("LOGO") },
      }),
    );

    removePage(pdf, pdf.pages[1]);
    // The names of fonts stayed
    expect(textIn(pdf)).not.toMatch(/SECRET|LOGO/);
  });
});

describe("something that is on two pages of a damaged file", () => {
  const look = (text: string) =>
    streamSource(
      `BT /F1 9 Tf (${text}) Tj ET`,
      "/Type/XObject/Subtype/Form/BBox[0 0 80 20]/Resources<</Font<</F1 24 0 R>>>>",
    );
  const load = () =>
    loadPdf(
      withPages({
        catalog: "/AcroForm<</Fields[21 0 R]>>",
        pages: ["/Annots[20 0 R 21 0 R]", "/Annots[20 0 R 21 0 R]"],
        objects: {
          20: `<<${ON_PAGE}/Subtype/Stamp/Contents(PAID)/AP<</N 22 0 R>>>>`,
          21: `<<${WIDGET}/FT/Tx/T(name)/V(Mali)/AP<</N 23 0 R>>>>`,
          22: look("PAID"),
          23: look("Mali"),
          24: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
        },
      }),
    );
  /** The text of each page, and what else is on it */
  const shownIn = (pdf: PdfDocument) =>
    loadPdf(savePdf(pdf)).pages.map(page => [
      ...extractText(page).text.split("\n").filter(Boolean),
      ...(page.dict.array("Annots") ?? []).map(item => (deref(item) as PdfDict).name("Subtype")),
    ]);
  const ALL = { x: 0, y: 0, width: 200, height: 100 };

  // Its object was removed with the first page, so that nothing was left on the other one
  for (const [name, change, expected] of [
    ["flattenPdf()", flattenPdf, [["PAIDMali"], ["PAIDMali"]]],
    [
      "flattenForm()",
      flattenForm,
      [
        ["Mali", "Stamp"],
        ["Mali", "Stamp"],
      ],
    ],
    [
      "flattenField()",
      pdf => flattenField(pdf, getField(pdf, "name")!),
      [
        ["Mali", "Stamp"],
        ["Mali", "Stamp"],
      ],
    ],
    ["removeField()", pdf => removeField(pdf, getField(pdf, "name")!), [["Stamp"], ["Stamp"]]],
    [
      "flattenAnnotations()",
      pdf => void flattenAnnotations(pdf.pages[0]),
      [
        ["PAID", "Widget"],
        ["Stamp", "Widget"],
      ],
    ],
    [
      "removeAnnotation()",
      ({ pages: [page] }) => removeAnnotation(page, getAnnotations(page)[0]),
      [["Widget"], ["Stamp", "Widget"]],
    ],
    // All places of a field show its value, so they are all removed
    ["redact()", ({ pages: [page] }) => redact(page, ALL), [[], []]],
  ] as Array<[string, (pdf: PdfDocument) => void, string[][]]>) {
    it(`is still right on both of them after ${name}`, () => {
      const pdf = load();

      change(pdf);
      expect(shownIn(pdf)).toEqual(expected);
    });
  }

  it("is a place on each of them", () => {
    const pdf = load();
    const { places } = getField(pdf, "name")!;

    expect(places.map(({ page }) => page)).toEqual([...pdf.pages]);
    expect(getField(pdf, "name")!.places).toEqual(places);
    removePage(pdf, pdf.pages[0]);
    expect(getField(pdf, "name")!.places.map(({ page }) => page)).toEqual([...pdf.pages]);
  });

  it("is removed when both of them lose it", () => {
    const pdf = load();

    pdf.pages.forEach(page => removeAnnotation(page, getAnnotations(page)[0]));
    expect(textIn(pdf)).not.toContain("PAID");
  });
});

describe("what several pages have together", () => {
  const annotationsOf = (pdf: PdfDocument) =>
    loadPdf(savePdf(pdf)).pages.map(page => [
      ...getAnnotations(page).map(({ contents }) => contents),
      ...(page.dict.array("Annots") ?? []).flatMap(item => {
        const dict = deref(item) as PdfDict;

        return dict.name("Subtype") === "Widget"
          ? [dict.text("T")]
          : dict.size > 0
            ? []
            : ["empty"];
      }),
    ]);

  const files: Record<string, Parts> = {
    "the same annotations": {
      catalog: "/AcroForm<</Fields[21 0 R]>>",
      pages: Array(3).fill("/Annots[20 0 R 21 0 R]"),
    },
    "the same list": {
      catalog: "/AcroForm<</Fields[21 0 R]>>",
      pages: Array(3).fill("/Annots 22 0 R"),
    },
  };

  for (const [name, parts] of Object.entries(files)) {
    it(`is on all copies of them: ${name}`, () => {
      const pdf = loadPdf(
        withPages({
          ...parts,
          objects: {
            20: `<<${ON_PAGE}/Subtype/Text/Contents(Draft)>>`,
            21: `<<${WIDGET}/FT/Tx/T(name)/V(Jane)>>`,
            22: "[20 0 R 21 0 R]",
          },
        }),
      );
      const all = ["Draft", "name"];

      expect(annotationsOf(extractPages(pdf, [0, 1, 2]))).toEqual([all, all, all]);

      const some = extractPages(pdf, [0, 2]);

      expect(annotationsOf(some)).toEqual([all, all]);
      expect(getFormValues(some)).toEqual({ name: "Jane" });
      updateField(getTextField(some, "name"), { value: "Joe" });
      expect(getFormValues(loadPdf(savePdf(some)))).toEqual({ name: "Joe" });

      // A page that is there twice still has fields of its own
      expect(getFormValues(extractPages(pdf, [0, 0]))).toEqual({
        name: "Jane",
        "name (2)": "Jane",
      });
    });
  }
});

// ISO 32000-1 allows it only for links to other files, but viewers follow it. After a page was added, moved or removed in
// front of the one that they lead to, they led to another one. Copies led to a page of the other document with that number
describe("links with the number of a page", () => {
  const file = withPages({
    catalog: "/OpenAction[2/Fit]/Outlines 30 0 R/Dests<</old[2/Fit]>>/Names<</Dests 32 0 R>>",
    pages: ["/Annots[20 0 R 21 0 R 22 0 R 23 0 R 24 0 R]", "", "", ""],
    objects: {
      20: `<<${ON_PAGE}/Subtype/Link/Dest[2/Fit]>>`,
      21: `<<${ON_PAGE}/Subtype/Link/A<</S/GoTo/D[2/XYZ 0 100 0]>>>>`,
      22: `<<${ON_PAGE}/Subtype/Link/Dest(new)>>`,
      23: `<<${ON_PAGE}/Subtype/Link/Dest/old>>`,
      // The other file has pages of its own
      24: `<<${ON_PAGE}/Subtype/Link/A<</S/GoToR/F(other.pdf)/D[2/Fit]>>>>`,
      30: "<</First 31 0 R/Last 31 0 R/Count 1>>",
      31: "<</Title(Two)/Parent 30 0 R/Dest[2/Fit]>>",
      32: "<</Names[(new)<</D[2/Fit]>>]>>",
    },
  });
  /** How wide the pages are that links and bookmarks lead to */
  const targetsIn = (pdf: PdfDocument) =>
    [
      ...pdf.pages.flatMap(page => getAnnotations(page).map(({ target }) => target)),
      ...getBookmarks(pdf).map(({ target }) => target),
    ].map(target => target?.page?.width);
  const RIGHT = [102, 102, 102, 102, undefined, 102];

  for (const [name, change, wanted] of [
    ["was added", (pdf: PdfDocument) => addPage(pdf, { at: 0 }), RIGHT],
    ["was added at the end", (pdf: PdfDocument) => addPage(pdf), RIGHT],
    ["was removed", (pdf: PdfDocument) => removePage(pdf, pdf.pages[1]), RIGHT],
    ["was moved", (pdf: PdfDocument) => movePage(pdf, { page: pdf.pages[2], to: 0 }), RIGHT],
    [
      "came from another document",
      (pdf: PdfDocument) => addPagesFrom(pdf, loadPdf(withPages({ pages: ["", ""] })), { at: 1 }),
      RIGHT,
    ],
    [
      "was removed that they lead to",
      (pdf: PdfDocument) => removePage(pdf, pdf.pages[2]),
      Array(6).fill(undefined),
    ],
  ] as const) {
    it(`lead to the same one after a page ${name}`, () => {
      for (const incremental of [false, true]) {
        const pdf = loadPdf(file, { onWarning: () => {} });

        change(pdf);
        expect(targetsIn(pdf)).toEqual([...wanted]);

        const saved = savePdf(pdf, { incremental });
        const again = loadPdf(saved, { onWarning: () => {} });

        expect(targetsIn(again)).toEqual([...wanted]);

        const opened = deref(again.catalog.array("OpenAction")![0]);
        const first = typeof opened === "number" ? again.pages[opened].dict : opened;

        expect((first as PdfDict | null)?.array("MediaBox")?.[2]).toBe(wanted[0]);
        expect(
          getAnnotations(again.pages.find(page => page.width === 100)!)[4]
            .dict.dict("A")!
            .array("D")![0],
        ).toBe(2);

        // It can go on after it was saved
        addPage(pdf, { at: 0 });
        expect(targetsIn(pdf)).toEqual([...wanted]);
        expect(targetsIn(loadPdf(savePdf(pdf)))).toEqual([...wanted]);
      }
    });
  }

  it("lead to the same one in another document", () => {
    const pdf = createPdf({ onWarning: () => {} });

    addPage(pdf);
    addPagesFrom(pdf, loadPdf(file), { pages: [2, 0] });
    expect(targetsIn(loadPdf(savePdf(pdf)))).toEqual(RIGHT);

    const warnings: string[] = [];
    const without = extractPages(loadPdf(file), [0, 1], {
      onWarning: w => warnings.push(w.message),
    });

    expect(targetsIn(loadPdf(savePdf(without)))).toEqual(Array(5).fill(undefined));
    expect(warnings).toEqual([
      "4 links lead to pages that were not copied, so nothing happens when somebody clicks on them",
    ]);
  });

  // It led to nowhere until the document was saved, and then to a page that was added at the end
  it("have no page before there are so many", () => {
    const numbered = withPages({
      pages: ["/Annots[20 0 R]", ""],
      objects: { 20: `<<${ON_PAGE}/Subtype/Link/Dest[2/Fit]>>` },
    });
    const pdf = loadPdf(numbered, { onWarning: () => {} });

    expect(targetsIn(pdf)).toEqual([undefined]);
    addPage(pdf, { size: { width: 300, height: 100 } });
    expect(targetsIn(pdf)).toEqual([300]);
    expect(targetsIn(loadPdf(savePdf(pdf)))).toEqual([300]);
    movePage(pdf, { page: pdf.pages[2], to: 0 });
    expect(targetsIn(pdf)).toEqual([300]);
    expect(targetsIn(loadPdf(savePdf(pdf)))).toEqual([300]);

    // The next one is another one than the file means
    const other = loadPdf(numbered, { onWarning: () => {} });

    addPage(other, { at: 0 });
    addPage(other);
    expect(targetsIn(other)).toEqual([undefined]);
    expect(targetsIn(loadPdf(savePdf(other)))).toEqual([undefined]);
  });

  // Programs that make files smaller do that. The link to the other file got a page of this one
  it("can share the place with links to another file", () => {
    const pdf = loadPdf(
      withPages({
        catalog: "/Names<</Dests<</Names[(new)23 0 R]>>>>",
        pages: ["/Annots[20 0 R 21 0 R 22 0 R]", "", ""],
        objects: {
          20: `<<${ON_PAGE}/Subtype/Link/A<</S/GoTo/D 23 0 R>>>>`,
          21: `<<${ON_PAGE}/Subtype/Link/A<</S/GoToR/F(other.pdf)/D 23 0 R>>>>`,
          22: `<<${ON_PAGE}/Subtype/Link/Dest(new)>>`,
          23: "[2/Fit]",
        },
      }),
    );

    removePage(pdf, pdf.pages[1]);

    const again = loadPdf(savePdf(pdf));

    expect(targetsIn(again)).toEqual([102, undefined, 102]);
    expect(getAnnotationDicts(again.pages[0])[1].dict("A")!.array("D")![0]).toBe(2);
  });

  it("keeps what comes after a click, also by a name", () => {
    const pdf = loadPdf(
      withPages({
        catalog: "/Names<</Dests<</Names[(new)[4 0 R/Fit]]>>>>",
        pages: ["/Annots[20 0 R]", ""],
        objects: {
          20: `<<${ON_PAGE}/Subtype/Link/A<</S/Named/N/Print/Next<</S/GoTo/D(new)>>>>>>`,
        },
      }),
    );
    const again = loadPdf(savePdf(extractPages(pdf, [0, 1])));
    const next = getAnnotations(again.pages[0])[0].dict.dict("A")!.dict("Next")!;

    expect(next.array("D")![0]).toBe(again.pages[1].ref);
  });
});
