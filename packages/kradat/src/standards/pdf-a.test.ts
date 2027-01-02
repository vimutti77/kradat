import { bytesOf, makePdf, makeTrueType, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { addFileAnnotation, addMarkup, addNote, addReply } from "../annotations/add-comments";
import { addLink } from "../annotations/add-link";
import { updateAnnotation } from "../annotations/update-annotation";
import { addAttachment, getAttachments } from "../document/attachments";
import { createPdf, type CreatePdfOptions } from "../document/create";
import type { PdfDocument } from "../document/document";
import { loadPdf } from "../document/load";
import type { PdfPage } from "../document/page";
import { contentStreams, joinContent } from "../document/page-content";
import { addPage, removePage } from "../document/pages";
import { protectPdf, unprotectPdf } from "../document/protect";
import { savePdf } from "../document/save";
import { saveSignedPdf } from "../document/save-signed";
import { loadFont } from "../fonts/font";
import { addCheckbox, addSignatureField, addTextField } from "../forms/add-field";
import { getSignatureField } from "../forms/get-fields";
import type { Canvas } from "../graphics/canvas";
import type { Color } from "../graphics/color";
import { drawGroup } from "../graphics/draw-group";
import { drawStamp } from "../graphics/draw-image";
import { drawEllipse, drawRectangle } from "../graphics/draw-shapes";
import { drawText } from "../graphics/draw-text";
import { createStamp } from "../graphics/stamp";
import type { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import { extractText } from "../text/extract-text";
import { srgbProfile } from "./srgb";
import { setTargetStandards, type StandardList } from "./target-standards";

const font = loadFont(
  makeTrueType([
    { name: ".notdef", width: 500 },
    { chars: "Helo", width: 600, box: [50, 0, 550, 500] },
  ]),
);

const create = (options: CreatePdfOptions = {}): PdfDocument => {
  const pdf = createPdf(options);

  addPage(pdf, { size: { width: 200, height: 100 } });
  setTargetStandards(pdf, ["PDF/A-3u"]);

  return pdf;
};

/** A file with one page, and what it draws */
const withPage = (page: string, content = "", objects: Record<number, string> = {}): PdfDocument =>
  loadPdf(
    makePdf({
      objects: {
        ...ONE_PAGE,
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R${page}>>`,
        4: streamSource(content),
        ...objects,
      },
    }),
  );

const reload = (pdf: PdfDocument): PdfDocument => loadPdf(savePdf(pdf));

/** Save a document with these standards as its target, and give those that it has reached */
function follow(pdf: PdfDocument, standards: StandardList): readonly string[] {
  setTargetStandards(pdf, standards);
  savePdf(pdf);

  return pdf.standards;
}

/** What Kradat says about a document that cannot be PDF/A */
function problemsOf(
  pdf: PdfDocument,
  standard: "PDF/A-2b" | "PDF/A-2u" | "PDF/A-3b" | "PDF/A-3u" = "PDF/A-3u",
): string[] {
  try {
    setTargetStandards(pdf, [standard]);
    savePdf(pdf, { incremental: false });
  } catch (error) {
    expect((error as PdfError).code).toBe("standard");

    return (error as Error).message.split("\n").slice(1);
  }

  return [];
}

// What Kradat adds and finds was compared with veraPDF, for its own test files and many others
describe("PDF/A", () => {
  it("is what the file says, and stays so", () => {
    const pdf = createPdf();

    addPage(pdf);
    expect(pdf.standards).toEqual([]);
    setTargetStandards(pdf, ["PDF/A-2u"]);
    // Nobody can know before it is saved
    expect(pdf.standards).toEqual([]);

    const saved = reload(pdf);

    expect(pdf.standards).toEqual(["PDF/A-2u"]);
    expect(saved.standards).toEqual(["PDF/A-2u"]);
    setTargetStandards(saved, ["PDF/A-3u"]);
    expect(reload(saved).standards).toEqual(["PDF/A-3u"]);
    expect(follow(saved, [])).toEqual([]);
    expect(reload(saved).standards).toEqual([]);
  });

  it("can be only what Kradat knows", () => {
    // @ts-expect-error JavaScript has no types
    expect(() => setTargetStandards(create(), ["PDF/A-1b"])).toThrow(
      "does not follow PDF/A-1b:\n- Kradat can only create PDF/A-2a, PDF/A-2b, PDF/A-2u, PDF/A-3a",
    );
    // @ts-expect-error The types ask for more
    expect(() => setTargetStandards(create(), ["PDF/A-2u", "PDF/A-3u"])).toThrow(
      "does not follow PDF/A-3u:\n- A document can only follow one version of PDF/A, and the list already has PDF/A-2u",
    );
  });

  it("has colors with a meaning", () => {
    const { catalog } = reload(create());
    const [intent] = catalog.array("OutputIntents")!.map(item => (item as PdfRef).value ?? item);
    const profile = (intent as PdfDict).stream("DestOutputProfile")!;

    expect((intent as PdfDict).name("S")).toBe("GTS_PDFA1");
    expect(profile.dict.number("N")).toBe(3);
    expect(textOf(decodeStream(profile).data.subarray(12, 24))).toBe("mntrRGB XYZ ");
  });

  it("adds these colors only once", () => {
    const pdf = reload(create());

    setTargetStandards(pdf, ["PDF/A-3u"]);
    expect(reload(pdf).catalog.array("OutputIntents")).toHaveLength(1);
  });

  it("needs fonts in the file", () => {
    const pdf = create();
    const [page] = pdf.pages;

    drawText(page, { text: "Hello", x: 10, y: 10 }, { font });
    expect(extractText(reload(pdf).pages[0]).text).toBe("Hello");

    drawText(page, { text: "Hello", x: 10, y: 50 });
    expect(problemsOf(pdf)).toEqual([
      "- Page 1: the font Helvetica is not embedded. Draw the text with a font from loadFont()",
    ]);
  });

  it("finds out where a problem is", () => {
    const pdf = create();
    const stamp = createStamp(pdf, { width: 50, height: 50 });

    drawRectangle(stamp, { x: 0, y: 0, width: 9, height: 9 }, { fill: { cmyk: [0, 1, 0, 0] } });
    drawStamp(addPage(pdf), { stamp, x: 0, y: 0 });
    expect(problemsOf(pdf)).toEqual([
      "- Page 2: it has colors in CMYK, but the colors of the document are RGB",
    ]);
  });

  it("looks at what masks and patterns draw", () => {
    const area = { x: 0, y: 0, width: 50, height: 50 };
    const problemsWith = (inMask: Color, inTile: Color) => {
      const pdf = create();
      const pattern = (canvas: Canvas) =>
        drawEllipse(canvas, { x: 0, y: 0, radius: 2 }, { fill: inTile });

      drawGroup(
        pdf.pages[0],
        { mask: mask => drawRectangle(mask, area, { fill: inMask }) },
        group => drawRectangle(group, area, { fill: { width: 5, height: 5, pattern } }),
      );

      return problemsOf(pdf);
    };
    const cmyk = { cmyk: [0, 1, 0, 0] } as const;
    const problem = "- Page 1: it has colors in CMYK, but the colors of the document are RGB";

    expect(problemsWith("#fff", "#f00")).toEqual([]);
    expect(problemsWith(cmyk, "#f00")).toEqual([problem]);
    expect(problemsWith("#fff", cmyk)).toEqual([problem]);
  });

  it("looks at the colors of gradients", () => {
    const problem = "- Page 1: it has colors in CMYK, but the colors of the document are RGB";
    const rgb = { linear: ["#f00", { gray: 1 }] } as const;
    const faded = { linear: ["#f00", { color: "#f00", opacity: 0 }] } as const;
    const cmyk = { linear: [{ cmyk: [0, 1, 0, 0] }, "#fff"] } as const;
    const box = { x: 0, y: 0, width: 9, height: 9 };
    const problemsWith = (draw: (page: PdfPage) => void) => {
      const pdf = create();

      draw(pdf.pages[0]);

      return problemsOf(pdf);
    };

    expect(
      problemsWith(page => {
        drawRectangle(page, box, { fill: rgb, stroke: rgb });
        drawText(page, { text: "Hello", x: 10, y: 10 }, { font, color: rgb });
        drawRectangle(page, box, { fill: faded, stroke: faded });
        drawText(
          page,
          { text: "Hello", x: 10, y: 10 },
          { font, color: faded, outline: { stroke: "#000" } },
        );
        drawText(page, { text: "Hello", x: 10, y: 10 }, { font, color: faded });
      }),
    ).toEqual([]);
    expect(problemsWith(page => drawRectangle(page, box, { fill: cmyk }))).toEqual([problem]);
    expect(problemsWith(page => drawRectangle(page, box, { stroke: cmyk }))).toEqual([problem]);
    expect(
      problemsWith(page => drawText(page, { text: "Hello", x: 10, y: 10 }, { font, color: cmyk })),
    ).toEqual([problem]);
  });

  // They are not in the list of pages until that is made anew
  it("looks also at pages that a damaged file does not list", () => {
    const errors: PdfError[] = [];
    const file = makePdf({
      objects: {
        ...ONE_PAGE,
        1: "<</Type/Catalog/Pages 5 0 R>>",
        3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Large 99999999999>>",
        5: "<</Type/Pages/Kids[9 0 R]/Count 1>>",
      },
    });

    for (const incremental of [false, true]) {
      const pdf = loadPdf(file, { onError: error => errors.push(error) });

      expect(pdf.pages).toHaveLength(1);
      setTargetStandards(pdf, ["PDF/A-3u"]);
      expect(loadPdf(savePdf(pdf, { incremental })).standards).toEqual([]);
      expect(errors.pop()!.message).toContain("a number that is too large");
    }
  });

  it("has numbers and inks up to the limits, and color profiles that fit", () => {
    const withSpace = (space: string, profile: Uint8Array, count = 3): PdfDocument =>
      withPage(`/Resources<</ColorSpace<</A ${space}>>>>`, "/A cs", {
        5: streamSource(textOf(profile), `/N ${count}`),
        6: "<</FunctionType 2/Domain[0 1]/N 1/C0[0 0 0]/C1[1 0 0]>>",
      });
    const inks = (count: number): string =>
      `[/DeviceN[${Array.from({ length: count }, (_, i) => `/I${i}`).join("")}]/DeviceRGB 6 0 R]`;
    const right = srgbProfile();
    const other = right.slice();

    // Of a link between two devices
    other.set(bytesOf("link"), 12);

    const BAD = ["- Page 1: it has a color profile that is damaged, or that is for other colors"];

    // The lowest number was too large
    expect(problemsOf(withPage("/A[-2147483648 2147483647]"))).toEqual([]);
    expect(problemsOf(withPage("/A -2147483649"))).toHaveLength(1);
    // Nobody looked at these
    expect(problemsOf(withSpace(inks(32), right))).toEqual([]);
    expect(problemsOf(withSpace(inks(33), right))).toEqual([
      "- Page 1: it has colors of more than 32 inks",
    ]);
    expect(problemsOf(withSpace("[/ICCBased 5 0 R]", right))).toEqual([]);
    expect(problemsOf(withSpace("[/ICCBased 5 0 R]", right, 4))).toEqual(BAD);
    expect(problemsOf(withSpace("[/ICCBased 5 0 R]", other))).toEqual(BAD);
    expect(problemsOf(withSpace("[/ICCBased 5 0 R]", bytesOf("no profile")))).toEqual(BAD);
  });

  it("does not list hundreds of problems", () => {
    const pdf = create();

    for (let i = 0; i < 30; i++) {
      drawText(addPage(pdf), { text: "a", x: 0, y: 0 });
    }

    expect(problemsOf(pdf)).toHaveLength(21);
    expect(problemsOf(pdf).at(-1)).toBe("- and 10 more");
  });

  it("can have attachments, which part 2 allows only if they are PDF/A too", () => {
    const pdf = create();

    addAttachment(
      pdf,
      { name: "data.xml", data: new TextEncoder().encode("<a/>") },
      { relationship: "Alternative" },
    );
    addAttachment(pdf, { name: "other", data: new Uint8Array(1) });

    const again = reload(pdf);
    const { catalog } = again;
    const associated = catalog.array("AF")!.map(item => (item as PdfRef).value as PdfDict);

    expect(getAttachments(again).length).toBe(2);
    expect(associated.map(item => item.name("AFRelationship"))).toEqual([
      "Alternative",
      "Unspecified",
    ]);
    expect(problemsOf(pdf, "PDF/A-2u")).toHaveLength(2);

    const other = createPdf();
    const inner = create();

    addPage(other);
    setTargetStandards(inner, ["PDF/A-2u"]);
    addAttachment(other, { name: "inner.pdf", data: savePdf(inner) });
    expect(problemsOf(other, "PDF/A-2u")).toEqual([]);
  });

  it("cannot have a password", () => {
    const pdf = create();

    protectPdf(pdf, { userPassword: "a", ownerPassword: "b" });
    expect(problemsOf(pdf)).toEqual([
      "- The document: it is protected. Remove the protection with unprotectPdf()",
    ]);
    unprotectPdf(pdf);
    expect(problemsOf(pdf)).toEqual([]);
  });

  it("can have forms, with signs that need no font", () => {
    const pdf = create();
    const [page] = pdf.pages;
    const place = { page, x: 10, width: 20, height: 20 };

    addCheckbox(pdf, { name: "a", ...place, y: 10 }, { value: true });
    addTextField(pdf, { name: "b", ...place, y: 40 }, { font, value: "Hello" });
    addSignatureField(pdf, { name: "c", page }, { x: 10, y: 70, width: 20, height: 20 });
    expect(problemsOf(pdf)).toEqual([]);

    // Before someone signs, there is nothing to see, which the file has to say
    const look = getSignatureField(pdf, "c").places[0].dict.dict("AP")!.stream("N")!;

    expect(look.dict.numbers("BBox")).toEqual([0, 0, 20, 20]);
  });

  it("can have comments that are printed", () => {
    const pdf = create();
    const [page] = pdf.pages;

    addLink(page, {
      area: { x: 1, y: 1, width: 9, height: 9 },
      target: { url: "https://example.com" },
    });
    addMarkup(page, { x: 1, y: 1, width: 9, height: 9 });
    expect(problemsOf(pdf)).toEqual([]);

    updateAnnotation(addNote(page, { x: 50, y: 50, contents: "a" }), { visible: false });
    expect(problemsOf(pdf)).toEqual(["- Page 1: it has a hidden comment"]);
  });

  it("can have answers to comments, and files on a page as it can have attachments", () => {
    const pdf = create();

    addReply(addNote(pdf.pages[0], { x: 50, y: 50, contents: "Is this right?" }), "Yes");
    expect(follow(pdf, ["PDF/A-2u"])).toEqual(["PDF/A-2u"]);

    const { file } = addFileAnnotation(pdf.pages[0], {
      name: "a.csv",
      data: Uint8Array.of(1),
      x: 80,
      y: 50,
    });

    expect(follow(pdf, ["PDF/A-3u"])).toEqual(["PDF/A-3u"]);
    expect(file?.relationship).toBe("Unspecified");
    expect(file?.mimeType).toBe("application/octet-stream");
    expect(() => follow(pdf, ["PDF/A-2u"])).toThrow("a.csv");
  });

  it("can be signed", async () => {
    const pdf = create();

    setTargetStandards(pdf, ["PDF/A-2u"]);

    const parts = {
      entries: { Filter: PdfName.of("Adobe.PPKLite") },
      size: 9,
      sign: async () => new Uint8Array(9),
    };
    const saved = loadPdf(await saveSignedPdf(pdf, parts));

    expect(saved.isSigned).toBe(true);
    expect(saved.standards).toEqual(["PDF/A-2u"]);
  });

  it("stays the same if nothing has changed", () => {
    const first = create();

    drawText(first.pages[0], { text: "Hello", x: 10, y: 10 }, { font });
    addAttachment(first, { name: "a.txt", data: new Uint8Array(1) });

    const file = savePdf(first);
    const pdf = loadPdf(file);

    setTargetStandards(pdf, ["PDF/A-3u"]);
    expect(savePdf(pdf, { incremental: true })).toEqual(file);
  });

  it("is what the file says after a change, if somebody has looked", () => {
    const { warn } = console;
    const warnings: string[] = [];
    const pdf = loadPdf(savePdf(create()));

    console.warn = (message: string) => warnings.push(message);

    drawText(pdf.pages[0], { text: "Hello", x: 10, y: 10 }, { font });
    savePdf(pdf);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("The file says that it follows PDF/A-3u, but nobody has checked");

    setTargetStandards(pdf, ["PDF/A-3u"]);
    expect(reload(pdf).standards).toEqual(["PDF/A-3u"]);
    setTargetStandards(pdf, []);
    expect(reload(pdf).standards).toEqual([]);
    console.warn = warn;
    expect(warnings).toHaveLength(1);
  });

  describe("in a document that cannot be it", () => {
    const { warn } = console;
    const { NODE_ENV } = process.env;
    const problem = "the font Helvetica is not embedded";
    let warnings: string[] = [];

    beforeEach(() => {
      warnings = [];
      console.warn = (message: string) => warnings.push(message);
    });

    afterEach(() => {
      console.warn = warn;
      process.env.NODE_ENV = NODE_ENV;
    });

    const withProblem = (options?: CreatePdfOptions) => {
      const pdf = create(options);

      drawText(pdf.pages[0], { text: "Hello", x: 10, y: 10 });

      return pdf;
    };

    it("is an error during development", () => {
      process.env.NODE_ENV = "development";
      expect(() => savePdf(withProblem())).toThrow(problem);
      expect(warnings).toEqual([]);
    });

    it("is a warning in production, and the file does not say that it is PDF/A", () => {
      process.env.NODE_ENV = "production";

      const pdf = withProblem();
      const saved = reload(pdf);

      expect(saved.standards).toEqual([]);
      expect(extractText(saved.pages[0]).text).toBe("Hello");
      savePdf(pdf);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(problem);
      expect(warnings[0]).toContain("The file does not say that it does");
    });

    it("lets the caller decide, wherever it runs", () => {
      for (const mode of ["development", "production"]) {
        process.env.NODE_ENV = mode;

        const seen: PdfError[] = [];
        const saved = reload(withProblem({ onError: error => seen.push(error) }));

        expect(saved.standards).toEqual([]);
        expect(seen.map(({ code }) => code)).toEqual(["standard"]);
        expect(seen[0].message).toContain(problem);

        const strict = withProblem({
          onError: error => {
            throw new Error("mine", { cause: error });
          },
        });

        expect(() => savePdf(strict)).toThrow("mine");
        expect(warnings).toEqual([]);
      }
    });

    it("is PDF/A again as soon as nothing is wrong", () => {
      const pdf = create({ onError: () => undefined });

      addPage(pdf, { size: { width: 2, height: 100 } });
      expect(reload(pdf).standards).toEqual([]);
      expect(pdf.standards).toEqual([]);

      removePage(pdf, pdf.pages[1]);
      expect(reload(pdf).standards).toEqual(["PDF/A-3u"]);
    });

    // `setTargetStandards()` forgot a standard that the document did not follow yet, so somebody had to call it again
    it("is still the target if it was not reached the first time", () => {
      const pdf = createPdf({ onError: () => undefined });

      setTargetStandards(pdf, ["PDF/A-3u"]);
      addPage(pdf, { size: { width: 2, height: 100 } });
      expect(reload(pdf).standards).toEqual([]);

      addPage(pdf);
      removePage(pdf, pdf.pages[0]);
      expect(reload(pdf).standards).toEqual(["PDF/A-3u"]);
    });

    it("takes away what the file said before", () => {
      const pdf = loadPdf(savePdf(create()), { onError: () => undefined });

      expect(pdf.standards).toEqual(["PDF/A-3u"]);
      drawText(pdf.pages[0], { text: "Hello", x: 10, y: 10 });
      setTargetStandards(pdf, ["PDF/A-2u"]);
      expect(reload(pdf).standards).toEqual([]);
    });

    it("keeps the version of the file", () => {
      const source = textOf(savePdf(withPage(""))).replace("%PDF-1.7", "%PDF-2.0");
      const pdf = loadPdf(bytesOf(source), { onError: () => undefined });

      drawText(pdf.pages[0], { text: "Hello", x: 10, y: 10 });
      setTargetStandards(pdf, ["PDF/A-2u"]);
      expect(reload(pdf).version).toBe("2.0");
    });
  });

  describe("for other files", () => {
    const FONT = "/Resources<</Font<</F 5 0 R>>>>";
    const type3 = (encoding: string) => ({
      5: `<</Type/Font/Subtype/Type3/FontBBox[0 0 1 1]/FontMatrix[1 0 0 1 0 0]/FirstChar 97/LastChar 97
        /Widths[1]/Encoding<</Differences[97/${encoding}]>>/CharProcs<</${encoding} 6 0 R>>>>`,
      6: streamSource("1 0 0 0 1 1 d1 0 0 1 1 re f"),
    });

    it("removes what nobody sees", () => {
      const pdf = withPage(
        `/Annots[<</Subtype/Link/Rect[0 0 9 9]/F 1>>]/Resources<</XObject<</X 5 0 R>>>>`,
        "/X Do",
        {
          5: streamSource(
            "x",
            "/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray/Interpolate true",
          ),
        },
      );

      expect(problemsOf(pdf)).toEqual([]);

      const [page] = pdf.pages;
      const [link] = page.dict.array("Annots") as [PdfDict];

      expect(link.number("F")).toBe(4);
      expect(
        page.dict.dict("Resources")!.dict("XObject")!.stream("X")!.dict.has("Interpolate"),
      ).toBe(false);
    });

    // It was only removed from the entries that were looked at, and not from the content
    it("removes hints from images inside of content", () => {
      const image = "BI /W 7 /H 1 /BPC 8 /CS /G /I true ID /I true EI";
      const changed = "BI /W 7 /H 1 /BPC 8 /CS /G         ID /I true EI";
      const contentOfPage = (dict: PdfDict) =>
        textOf(joinContent(contentStreams(dict).map(stream => decodeStream(stream).data)));
      const contentOf = (stream: PdfStream | undefined) => textOf(decodeStream(stream!).data);

      // The streams of a page can end anywhere between two words
      const page = withPage("", "", {
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents[4 0 R 5 0 R 6 0 R]
          /Resources<</XObject<</X 7 0 R>>>>>>`,
        4: streamSource("BI /W 7 /H 1 /BPC 8 /CS /G /I"),
        5: streamSource("true ID /I true EI"),
        6: streamSource("/X Do"),
        7: streamSource(image, "/Subtype/Form/BBox[0 0 9 9]"),
      });

      expect(problemsOf(page)).toEqual([]);

      const { dict } = reload(page).pages[0];

      expect(contentOfPage(dict)).toBe(
        "BI /W 7 /H 1 /BPC 8 /CS /G   \n     ID /I true EI\n/X Do\n",
      );
      expect(contentOf(dict.dict("Resources")!.dict("XObject")!.stream("X"))).toBe(changed);

      const glyph = withPage(FONT, "BT /F 9 Tf (a) Tj ET", {
        ...type3("a"),
        6: streamSource(`1 0 0 0 1 1 d1 ${image}`),
      });

      expect(problemsOf(glyph)).toEqual([]);
      expect(contentOf(fontOf(reload(glyph)).dict("CharProcs")!.stream("a"))).toBe(
        `1 0 0 0 1 1 d1 ${changed}`,
      );
    });

    /** A page that shows the letter with the code 97 in a font of its own */
    const withFont = (flags: number, more: string, file: Uint8Array) => {
      const pdf = withPage(FONT, "BT /F 9 Tf (a) Tj ET", {
        5: `<</Type/Font/Subtype/TrueType/BaseFont/Test/FirstChar 97/LastChar 97/FontDescriptor 6 0 R${more}>>`,
        6: `<</Type/FontDescriptor/FontName/Test/Flags ${flags}>>`,
      });

      fontOf(pdf)
        .dict("FontDescriptor")!
        .set("FontFile2", pdf.objects.add(new PdfStream(new PdfDict(), file)));

      return pdf;
    };
    const fontOf = (pdf: PdfDocument) =>
      pdf.pages[0].dict.dict("Resources")!.dict("Font")!.dict("F")!;

    /** Its codes are glyphs. Only the font file says that this one is an alpha */
    const symbols = makeTrueType(
      [
        { name: ".notdef", width: 500 },
        { name: "alpha", width: 631, box: [0, 0, 500, 500] },
      ],
      [[3, 0, [0, 6, 0, 0, 0, 0, 0xf0, 0x61, 0, 1, 0, 1]]],
    );
    const letters = makeTrueType([
      { name: ".notdef", width: 500 },
      { chars: "a", width: 600, box: [0, 0, 500, 500] },
    ]);
    const mapOf = (pdf: PdfDocument) => textOf(decodeStream(fontOf(pdf).stream("ToUnicode")!).data);

    it("says which letters the glyphs are if only the font knows", () => {
      const pdf = withFont(4, "/Widths[631]", symbols);

      expect(problemsOf(pdf)).toEqual([]);
      expect(mapOf(pdf)).toContain("<61> <03B1>");
    });

    // Foxit writes one range for all letters. Some programs read only the first 256 of them
    it("does not trust ranges of letters that are too long", () => {
      const pdf = withFont(4, "/Widths[631]", symbols);
      const map = bytesOf("1 beginbfrange <00> <ff> <0010> endbfrange");

      fontOf(pdf).set("ToUnicode", pdf.objects.add(new PdfStream(new PdfDict(), map)));
      expect(problemsOf(pdf)).toEqual([]);
      expect(mapOf(pdf)).toContain("<61> <0071>");
    });

    it("finds widths that differ from the font, and unusual encodings", () => {
      expect(problemsOf(withFont(32, "/Encoding/WinAnsiEncoding/Widths[700]", letters))).toEqual([
        "- Page 1: the font Test has other widths in the font file than in the document",
      ]);
      expect(problemsOf(withFont(32, "/Widths[600]", letters))).toEqual([
        "- Page 1: the font Test has an unusual encoding",
      ]);
    });

    // The glyph for letters that a font lacks is not allowed, also if nobody sees it (ISO 19005-2, 6.2.11.8)
    it("finds invisible text without glyphs", () => {
      const pdf = withFont(32, "/Encoding/WinAnsiEncoding/Widths[600]", letters);

      pdf.pages[0].dict.stream("Contents")!.setData(bytesOf("BT /F 9 Tf 3 Tr (b) Tj ET"));
      expect(problemsOf(pdf)).toEqual([
        "- Page 1: the font Test does not have all letters of the text",
      ]);
    });

    // Programs that recognize the text of a scan write it with one empty glyph for all letters. That is allowed
    it("lets invisible text have empty glyphs", () => {
      const empty = makeTrueType([
        { name: ".notdef", width: 500 },
        { chars: "a", width: 600 },
      ]);
      const pdf = withFont(32, "/Encoding/WinAnsiEncoding/Widths[600]", empty);

      pdf.pages[0].dict.stream("Contents")!.setData(bytesOf("BT /F 9 Tf 3 Tr (a) Tj ET"));
      expect(problemsOf(pdf)).toEqual([]);
      pdf.pages[0].dict
        .stream("Contents")!
        .setData(bytesOf("BT /F 9 Tf 3 Tr (a) Tj 0 Tr (a) Tj ET"));
      expect(problemsOf(pdf)).toEqual([
        "- Page 1: the font Test does not have all letters of the text",
      ]);
    });

    it("says what the metadata of other programs is", () => {
      const pdf = withPage("");
      const rdf = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
      const own = 'xmlns:pdfx="http://ns.adobe.com/pdfx/1.3/"';
      const metadata = (properties: string) =>
        new PdfStream(
          new PdfDict({ Type: PdfName.of("Metadata"), Subtype: PdfName.of("XML") }),
          bytesOf(
            `<rdf:RDF xmlns:rdf="${rdf}"><rdf:Description rdf:about="" ${own}>${properties}</rdf:Description></rdf:RDF>`,
          ),
        );

      pdf.catalog.set("Metadata", pdf.objects.add(metadata("<pdfx:Company>A</pdfx:Company>")));
      expect(problemsOf(pdf)).toEqual([]);

      const xmp = textOf(decodeStream(pdf.catalog.stream("Metadata")!).data);

      expect(xmp).toContain(
        "<pdfaSchema:namespaceURI>http://ns.adobe.com/pdfx/1.3/</pdfaSchema:namespaceURI>",
      );
      expect(xmp).toContain("<pdfaProperty:name>Company</pdfaProperty:name>");

      pdf.catalog.set(
        "Metadata",
        pdf.objects.add(metadata("<pdfx:A><rdf:Bag><rdf:li>1</rdf:li></rdf:Bag></pdfx:A>")),
      );
      expect(problemsOf(pdf)).toEqual([]);
      expect(textOf(decodeStream(pdf.catalog.stream("Metadata")!).data)).toContain(
        "<pdfaProperty:valueType>bag Text</pdfaProperty:valueType>",
      );

      pdf.catalog.set(
        "Metadata",
        pdf.objects.add(metadata('<pdfx:A rdf:parseType="Resource"><pdfx:B>1</pdfx:B></pdfx:A>')),
      );
      expect(problemsOf(pdf)).toEqual([
        "- The document: its metadata has pdfx:A, but no description of that property",
      ]);
    });

    it("writes PDF 1.7, also if the file was 2.0", () => {
      const source = textOf(savePdf(withPage(""))).replace("%PDF-1.7", "%PDF-2.0");
      const pdf = loadPdf(bytesOf(source));

      setTargetStandards(pdf, ["PDF/A-2u"]);
      expect(() => savePdf(pdf, { incremental: true })).toThrow(
        "savePdf(pdf, { incremental: false })",
      );
      expect(reload(pdf).version).toBe("1.7");
    });

    it('takes text that nobody can copy with the level "b"', () => {
      const unknown = () => withPage(FONT, "BT /F 9 Tf (a) Tj ET", type3("g1x"));

      expect(problemsOf(unknown(), "PDF/A-2u")).toHaveLength(1);

      for (const standard of ["PDF/A-2b", "PDF/A-3b"] as const) {
        const pdf = unknown();

        expect(problemsOf(pdf, standard)).toEqual([]);
        expect(reload(pdf).standards).toEqual([standard]);
        // All other rules are the same
        expect(problemsOf(withPage("", "BT (a) Tj ET"), standard)).toEqual([
          "- Page 1: it has text without a font",
        ]);
      }
    });

    it("reports what it cannot put right", () => {
      const cases: Record<string, PdfDocument> = {
        "- Page 1: a font without a name does not say which letters its glyphs are. PDF/A-3b allows that":
          withPage(FONT, "BT /F 9 Tf (a) Tj ET", type3("g1x")),
        "- Page 1: its content has an unknown operator, foo": withPage("", "BX 1 foo EX"),
        // Firefox finds two operators in it, but the standard does not
        "- Page 1: its content has an unknown operator, qQ": withPage("", "qQ"),
        "- Page 1: it has text without a font": withPage("", "BT (a) Tj ET"),
        "- Page 1: it is 2 × 100 points large. Each side can have 3 to 14400":
          withPage("/CropBox[0 0 2 100]"),
        "- Page 1: it has a form field without a look": withPage(
          "/Annots[<</Subtype/Widget/FT/Tx/Rect[0 0 9 9]>>]",
        ),
        "- Page 1: it has colors in CMYK, but the colors of the document are RGB": withPage(
          "/Group<</S/Transparency/CS/DeviceCMYK>>",
        ),
        "- The document: it has an action of the type JavaScript": withPage(
          "/Annots[<</Subtype/Link/Rect[0 0 9 9]/A<</S/JavaScript/JS(a)>>>>]",
        ),
        "- The document: it has an action that runs by itself, such as when a page is opened":
          withPage("/AA<</O<</S/URI/URI(a)>>>>"),
      };

      for (const [problem, pdf] of Object.entries(cases)) {
        expect(problemsOf(pdf)).toEqual([problem]);
      }
    });
  });
});
