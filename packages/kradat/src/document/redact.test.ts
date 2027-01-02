import {
  ArithmeticEncoder,
  bytesOf,
  encodeGeneric,
  jbig2,
  makePdf,
  makePng,
  ONE_PAGE,
  readPngFile,
  streamSource,
  textOf,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

import { sampleAt, WIDTH } from "../../fixtures/jpeg2000/picture";
import { addFileAnnotation, addNote, addReply } from "../annotations/add-comments";
import { addLink } from "../annotations/add-link";
import { getAnnotations } from "../annotations/annotation";
import { addTextField } from "../forms/add-field";
import { getFormValues } from "../forms/fill-form";
import type { Color } from "../graphics/color";
import { drawGroup } from "../graphics/draw-group";
import { drawImage, drawStamp } from "../graphics/draw-image";
import { drawText } from "../graphics/draw-text";
import type { Box } from "../graphics/matrix";
import { extractImages } from "../graphics/page-image";
import { readContent } from "../graphics/read-content";
import { saveImage } from "../graphics/save-image";
import { createStamp } from "../graphics/stamp";
import { drawTable } from "../graphics/table";
import { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import {
  deref,
  type PdfArray,
  PdfDict,
  PdfName,
  PdfStream,
  PdfString,
  toDict,
} from "../syntax/values";
import { extractText, findText } from "../text/extract-text";
import { type Area, extractTextIn } from "../text/page-text";
import { addPagesFrom } from "./add-pages-from";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { loadPdf, type LoadPdfOptions } from "./load";
import { pageContent } from "./page-content";
import { addPage } from "./pages";
import { type AreaOnPage, redact } from "./redact";
import { savePdf } from "./save";
import { updatePage } from "./update-page";

/** Everything in a file as text, also what is packed */
function everythingIn(pdf: PdfDocument): string {
  const { objects } = loadPdf(savePdf(pdf));

  return [
    // The numbers of a file are random, and about one of 1000 has "1234" or "abcd" in them
    textOf(savePdf(pdf, { objectStreams: false })).replace(/\/ID\[.*?\]/, ""),
    ...[...objects.numbers()].map(number => {
      const value = objects.get(number);

      return value instanceof PdfStream ? textOf(decodeStream(value).data) : "";
    }),
  ].join("\n");
}

const FONTS =
  "/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Courier>>/Wide<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>";

/** A page of 200 × 100 points. Letters of `/F` are 6 points wide at a size of 10 */
const load = (
  content: string,
  resources = "",
  more: Record<number, string> = {},
  options: LoadPdfOptions = {},
) =>
  loadPdf(
    makePdf({
      objects: {
        ...ONE_PAGE,
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<${FONTS}${resources}>>>>`,
        4: streamSource(content),
        ...more,
      },
    }),
    options,
  );

/** The tags of a document, with those in them */
function tagsOf(pdf: PdfDocument): string {
  const name = (element: PdfDict): string => {
    const kids = element.get("K");
    const inside = (Array.isArray(kids) ? kids : [kids]).map(toDict).filter(kid => kid?.has("S"));

    return `${element.name("S")}${inside.length > 0 ? `(${inside.map(kid => name(kid!)).join(" ")})` : ""}`;
  };
  const root = loadPdf(savePdf(pdf)).catalog.dict("StructTreeRoot")?.get("K");

  return (Array.isArray(root) ? root : [root]).map(kid => name(toDict(kid)!)).join(" ");
}

/** An area by the coordinates in the file, which begin at the bottom left */
const at = (x: number, y: number, width: number, height: number) => ({
  ...{ x, y: 100 - y - height },
  ...{ width, height },
});

const contentOf = (pdf: PdfDocument): string =>
  textOf(pageContent(pdf.pages[0].dict)).replace(/\s+/g, " ").trim();

/** What is left of some content */
function left(
  content: string,
  area: Area | Area[],
  resources = "",
  more: Record<number, string> = {},
): string {
  const pdf = load(content, resources, more);

  redact(pdf.pages[0], area);

  return contentOf(pdf);
}

const code = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    return error instanceof PdfError ? error.code : String(error);
  }

  return undefined;
};

describe("Taking text out of a page", () => {
  it("leaves the rest where it is", () => {
    const text = "BT /F 10 Tf 20 50 Td (One two three) Tj (!) Tj ET";

    expect(left(text, at(44, 48, 18, 10))).toBe(
      "BT /F 10 Tf 20 50 Td [(One )-1800( three)] TJ (!) Tj ET",
    );
    // All of it, and nothing of it
    expect(left(text, at(0, 0, 200, 100))).toBe("BT /F 10 Tf 20 50 Td [-7800] TJ [-600] TJ ET");
    expect(left(text, at(20, 70, 90, 10))).toBe(text);
  });

  it("knows all operators that show text", () => {
    expect(
      left(
        "BT /F 10 Tf 12 TL 20 50 Td [(On) -100 (e) 50 (two)] TJ (Hidden) ' ET",
        at(0, 30, 200, 15),
      ),
    ).toBe("BT /F 10 Tf 12 TL 20 50 Td [(On) -100 (e) 50 (two)] TJ T* [-3600] TJ ET");
    // Space between words and letters is a part of what is gone
    expect(left('BT /F 10 Tf 20 50 Td 12 TL 5 1 (a b c) " (d) Tj ET', at(20, 35, 6, 10))).toBe(
      "BT /F 10 Tf 20 50 Td 12 TL 5 Tw 1 Tc T* [-700( b c)] TJ (d) Tj ET",
    );
  });

  it("follows the size, the scale and the matrix of the text", () => {
    // Letters of 6 × 2 × 0.5 points
    expect(left("BT /F 1 Tf 50 Tz 20 0 0 20 20 50 Tm (abcd) Tj ET", at(26, 50, 6, 10))).toBe(
      "BT /F 1 Tf 50 Tz 20 0 0 20 20 50 Tm [(a)-600(cd)] TJ ET",
    );
    // Going up
    expect(left("BT /F 10 Tf 0 1 -1 0 50 20 Tm (abcd) Tj ET", at(40, 26, 10, 6))).toBe(
      "BT /F 10 Tf 0 1 -1 0 50 20 Tm [(a)-600(cd)] TJ ET",
    );
  });

  it("keeps the lines above and below", () => {
    const text = "BT /F 10 Tf 12 TL 20 50 Td (Above) Tj T* (Gone) Tj T* (Below) Tj ET";
    const pdf = load(text);
    const [page] = pdf.pages;

    redact(page, findText(page, "Gone"));

    expect(extractText(page).text).toBe("Above\nBelow");
  });

  it("takes several areas out, also what goes over two lines", () => {
    const pdf = load("BT /F 10 Tf 12 TL 20 70 Td (The number is) Tj T* (1234 and 5678) Tj ET");
    const [page] = pdf.pages;

    redact(page, [...findText(page, "is 1234"), ...findText(page, "5678")]);

    expect(extractText(page).text).toBe("The number\nand");
    expect(everythingIn(pdf)).not.toMatch(/1234|5678/);
  });

  it("takes signs along with their letter", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const options = { fontSize: 20, font: "Courier" } as const;

    drawText(page, { text: "ab", x: 20, y: 20 }, options);
    savePdf(pdf);
    // A sign has no width, and stands where its letter ends
    const signs = `/Font<</T<</Type/Font/Subtype/Type1/BaseFont/X/FirstChar 97/LastChar 99/Widths[600 0 600]
/Encoding<</Differences[97/uni0E01/uni0E35/uni0E02]>>>>>>`;
    const text = "BT /T 10 Tf 20 50 Td (abcb) Tj ET";
    const after = (area: Area) => {
      const thai = loadPdf(
        makePdf({
          objects: {
            ...ONE_PAGE,
            3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<${signs}>>>>`,
            4: streamSource(text),
          },
        }),
      );

      redact(thai.pages[0], area);

      return extractText(thai.pages[0]).text;
    };

    expect(after(at(20, 48, 6, 10))).toBe("ขี");
    expect(after(at(26, 48, 6, 10))).toBe("กี");
  });

  it("takes text out that nobody can see", () => {
    const layers = {
      1: "<</Type/Catalog/Pages 2 0 R/OCProperties<</OCGs[5 0 R]/D<</OFF[5 0 R]>>>>>>",
      5: "<</Type/OCG/Name(Notes)>>",
    };

    expect(left("BT /F 10 Tf 3 Tr 20 50 Td (Secret) Tj ET", at(10, 40, 90, 30))).toBe(
      "BT /F 10 Tf 3 Tr 20 50 Td [-3600] TJ ET",
    );
    expect(
      left(
        "/OC /Off BDC BT /F 10 Tf 20 50 Td (Secret) Tj ET EMC",
        at(10, 40, 90, 30),
        "/Properties<</Off 5 0 R>>",
        layers,
      ),
    ).toBe("/OC /Off BDC BT /F 10 Tf 20 50 Td [-3600] TJ ET EMC");
  });

  // Everything was looked at as if all layers were shown, and then this is hidden
  it("takes text out that is shown while a layer is hidden", () => {
    for (const rule of ["/VE[/Not 5 0 R]", "/OCGs 5 0 R/P/AllOff", "/OCGs 5 0 R/P/AllOn"]) {
      for (const state of ["/OFF[5 0 R]", ""]) {
        const pdf = load(
          "/OC /M BDC BT /F 10 Tf 20 50 Td (Secret) Tj ET EMC",
          "/Properties<</M 6 0 R>>",
          {
            1: `<</Type/Catalog/Pages 2 0 R/OCProperties<</OCGs[5 0 R]/D<<${state}>>>>>>`,
            5: "<</Type/OCG/Name(Draft)>>",
            6: `<</Type/OCMD${rule}>>`,
          },
        );

        redact(pdf.pages[0], at(20, 48, 100, 10));
        expect(everythingIn(pdf)).not.toContain("Secret");
      }
    }
  });

  it("does not leave the words that a mark has for its text", () => {
    expect(
      left(
        "/Span <</ActualText (Secret) /Lang (en)>> BDC BT /F 10 Tf 20 50 Td (Secret) Tj ET EMC " +
          "/Span <</ActualText (Shown)>> BDC BT /F 10 Tf 20 10 Td (Shown) Tj ET EMC",
        at(10, 48, 90, 10),
      ),
    ).toBe(
      "/Span <</Lang(en)>> BDC BT /F 10 Tf 20 50 Td [-3600] TJ ET EMC " +
        "/Span <</ActualText (Shown)>> BDC BT /F 10 Tf 20 10 Td (Shown) Tj ET EMC",
    );
    // A file with the source of a formula
    expect(
      left(
        "/AF /Files BDC 42 42 5 5 re 0 0 5 5 re f EMC",
        at(40, 40, 20, 20),
        "/Properties<</Files[5 0 R]>>",
        {
          5: "<</Type/Filespec/F(secret.tex)>>",
        },
      ),
    ).toBe("/AF <<>> BDC 0 0 5 5 re f EMC");
  });

  it("works on pages that are turned, and that begin somewhere else", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          3: `<</Type/Page/Parent 2 0 R/MediaBox[100 100 300 200]/Rotate 90/UserUnit 2/Contents 4 0 R/Resources<<${FONTS}>>>>`,
          4: streamSource("BT /F 10 Tf 120 150 Td (One two three) Tj ET"),
        },
      }),
    );
    const [page] = pdf.pages;

    redact(page, findText(page, "two"));

    expect(contentOf(pdf)).toBe("BT /F 10 Tf 120 150 Td [(One )-1800( three)] TJ ET");
  });

  // No viewer shows it, but it stayed in the file, and other programs read it
  it("finds text that has no font", () => {
    expect(left("BT 20 50 Td (Secret) Tj 0 -40 Td (Shown) Tj ET", at(10, 40, 100, 20))).toMatch(
      /^BT 20 50 Td \[-?[\d.]+\] TJ 0 -40 Td \(Shown\) Tj ET/,
    );
  });

  // All that was read after that had a font, also in other documents
  it("changes nothing for texts without a font elsewhere", () => {
    const read = () => extractText(load("BT 20 50 Td (No font) Tj ET").pages[0]).text;

    expect(read()).toBe("");
    left("BT 20 50 Td (Secret) Tj ET", at(10, 40, 100, 20));
    expect(read()).toBe("");
  });

  it("finds letters whose font does not say how wide they are", () => {
    const font =
      "/Font<</N<</Type/Font/Subtype/Type1/BaseFont/X/FirstChar 65/LastChar 66/Widths[0 0]>>>>";
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<${font}>>>>`,
          4: streamSource("BT /N 10 Tf 20 50 Td (A) Tj 8 0 Td (B) Tj 50 0 Td (A) Tj ET"),
        },
      }),
    );

    redact(pdf.pages[0], at(20, 48, 14, 10));

    expect(contentOf(pdf)).toBe("BT /N 10 Tf 20 50 Td [0] TJ 8 0 Td [0] TJ 50 0 Td (A) Tj ET");
  });
});

describe("Taking text out of content with mistakes that viewers put right", () => {
  const gone = (content: string, resources?: string, more?: Record<number, string>): string => {
    const pdf = load(content, resources, more);

    expect(findText(pdf, "SECRET")).toHaveLength(1);
    redact(pdf, findText(pdf, "SECRET"));

    return everythingIn(pdf);
  };

  // Each of these was visible in Firefox or Chrome, and was still in the file
  it("finds text behind an image whose data has no white space at the end", () => {
    const file = gone(
      "BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 00>EI BT /F 10 Tf 9 50 Td (SECRET) Tj ( stays) Tj ET",
    );

    expect(file).not.toContain("SECRET");
    expect(file).toContain("stays");
  });

  it("finds text with too many operands, or with those of another operator", () => {
    for (const content of [
      "BT 5 /F 10 Tf 3 9 50 Td 7 (SECRET) Tj ( stays) Tj ET",
      "BT /F 10 Tf (SECRET) 9 50 Td Tj ( stays) Tj ET",
      "BT /F 10 Tf 9 50 Td (SECRET) unknown Tj ( stays) Tj ET",
      "BT/F 10 Tf 9 50 Td(SECRET)Tj( stays)TjET",
      "(SECRET) BI /W 1 /H 1 /BPC 8 /CS /G ID x EI BT /F 10 Tf 9 50 Td Tj ( stays) Tj ET",
    ]) {
      const file = gone(content);

      expect(file).not.toContain("SECRET");
      expect(file).toContain("stays");
    }
  });

  it("finds text in a form whose own list has no fonts", () => {
    const file = gone("/X Do", "/XObject<</X 9 0 R>>", {
      9: streamSource(
        "BT /F 10 Tf 9 50 Td (SECRET) Tj ( stays) Tj ET",
        "/Subtype/Form/BBox[0 0 200 100]/Resources<</ProcSet[/PDF]>>",
      ),
    });

    expect(file).not.toContain("SECRET");
    expect(file).toContain("stays");
  });

  it("leaves the fonts for annotations that have no list of their own", () => {
    const pdf = load("BT /F 10 Tf 9 50 Td (SECRET) Tj ET");
    const look = new PdfStream(
      new PdfDict({ Subtype: PdfName.of("Form"), BBox: [0, 0, 9, 9] }),
      bytesOf("BT /Wide 9 Tf (a) Tj ET"),
    );

    pdf.pages[0].dict.set("Annots", [
      new PdfDict({ Rect: [150, 0, 159, 9], AP: new PdfDict({ N: pdf.objects.add(look) }) }),
    ]);
    redact(pdf, findText(pdf, "SECRET"));

    expect(pdf.pages[0].dict.dict("Resources")?.dict("Font")?.has("Wide")).toBe(true);
  });
});

describe("Taking text out that is on the other side of its line", () => {
  // They were looked for on both sides, or on the wrong one. So letters stayed, or others went with them
  it("finds letters that are mirrored", () => {
    const text = "BT /F 10 Tf 1 0 0 -1 20 50 Tm (abc) Tj ET";

    expect(left(text, at(26, 43, 6, 5))).toContain("[(a)-600(c)] TJ");
    expect(left(text, at(26, 52, 6, 5))).toContain("(abc) Tj");
  });

  it("finds letters that go down, which have their line in the middle", () => {
    const font =
      "/Type/Font/Subtype/Type0/BaseFont/X/Encoding/Identity-V/DescendantFonts[<</Type/Font/Subtype/CIDFontType2/BaseFont/X/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>>>]";
    const text = "BT /V 10 Tf 50 80 Td <00410042> Tj ET";
    const isCut = (area: Area) =>
      !left(text, area, "/Font<</V 5 0 R>>", { 5: `<<${font}>>` }).includes("<00410042>");

    expect(isCut(at(47.5, 72, 1, 5))).toBe(true);
    expect(isCut(at(51.5, 72, 1, 5))).toBe(true);
    expect(isCut(at(45, 72, 1, 5))).toBe(false);
    expect(isCut(at(54, 72, 1, 5))).toBe(false);
  });

  /** The letter "a" at (50, 50), by how its font and its line are turned around */
  const isLeft = (scale: number, line: number, glyph: string, area: Area): boolean =>
    left(`BT /T 10 Tf 1 0 0 ${line} 50 50 Tm (a) Tj ET`, area, "/Font<</T 5 0 R>>", {
      5: `<</Type/Font/Subtype/Type3/FontBBox[0 0 100 100]/FontMatrix[.01 0 0 ${scale / 100} 0 0]/CharProcs<</a 6 0 R>>/Encoding<</Differences[97/a]>>/FirstChar 97/LastChar 97/Widths[60]>>`,
      6: streamSource(glyph),
    }).includes("(a) Tj");

  const above = at(50, 52, 6, 3);
  const below = at(50, 45, 6, 3);

  it("finds letters that are drawings by the box of each", () => {
    // As the box of the letter says it, and how the font and the line turn it around
    for (const [scale, line, low, high, isAbove] of [
      [1, 1, 0, 70, true],
      [1, -1, 0, 70, false],
      [-1, 1, 0, 70, false],
      [-1, -1, 0, 70, true],
      [1, 1, -70, 10, false],
      [-1, 1, -70, 10, true],
      [1, -1, -70, 10, true],
    ] as const) {
      const glyph = `60 0 0 ${low} 60 ${high} d1 0 ${low} 60 ${high - low} re f`;

      expect(isLeft(scale, line, glyph, above)).toBe(!isAbove);
      expect(isLeft(scale, line, glyph, below)).toBe(isAbove);
    }
  });

  it("takes letters that are drawings from both sides if nothing says where they are", () => {
    for (const glyph of ["60 0 d0 0 0 60 70 re f", "60 0 0 0 0 0 d1 0 0 60 70 re f"]) {
      expect(isLeft(1, 1, glyph, above)).toBe(false);
      expect(isLeft(1, 1, glyph, below)).toBe(true);
      expect(isLeft(-1, -1, glyph, above)).toBe(false);
      expect(isLeft(-1, -1, glyph, below)).toBe(true);

      for (const [scale, line] of [
        [1, -1],
        [-1, 1],
      ]) {
        expect(isLeft(scale, line, glyph, above)).toBe(false);
        expect(isLeft(scale, line, glyph, below)).toBe(false);
      }
    }
  });
});

describe("Taking lines and areas out of a page", () => {
  const area = at(40, 40, 20, 20);

  it("cuts lines that begin or end there", () => {
    expect(left("50 50 m 100 50 l S", area)).toBe("60 50 m 100 50 l S");
    // What goes through it does not tell anything
    expect(left("0 50 m 100 50 l S", area)).toBe("0 50 m 100 50 l S");
    expect(left("45 45 m 55 55 l S 1 0 0 RG", area)).toBe("1 0 0 RG");
    // A handwriting that comes and goes
    expect(left("10 50 m 50 50 l 90 50 l S", area)).toBe("10 50 m 40 50 l 60 50 m 90 50 l S");
  });

  it("cuts curves", () => {
    const content = left("0 0 m 50 100 50 100 100 0 c S", at(40, 60, 20, 30));
    const numbers = [...content.matchAll(/(\S+) (\S+) [ml]/g)].map(match =>
      match.slice(1).map(Number),
    );

    // It begins again on the other side
    expect(numbers).toHaveLength(2);
    expect(numbers[1][0]).toBeGreaterThan(59);
    expect(numbers[1][0]).toBeLessThan(63);
  });

  it("keeps areas closed", () => {
    expect(left("50 50 m 90 50 l 90 90 l 50 90 l h f", area)).toBe(
      "60 50 m 90 50 l 90 90 l 50 90 l 50 60 l h f",
    );
    expect(left("0 0 200 100 re f 42 42 5 5 re f", area)).toBe("0 0 200 100 re f");
    expect(left("0 0 200 100 re 42 42 5 5 re f*", area)).toBe("0 0 200 100 re f*");
  });

  // Rectangles stayed as they were, and so did how high the bar of a chart is
  it("cuts rectangles that end there", () => {
    expect(left("50 50 40 40 re f", area)).toBe("60 50 m 90 50 l 90 90 l 50 90 l 50 60 l h f");
    expect(left("45 0 10 53 re f 1 0 0 rg", area)).toBe(
      "45 0 m 55 0 l 55 40 l 45 40 l 45 0 l h f 1 0 0 rg",
    );
    expect(left("50 50 40 40 re S", area)).toBe("60 50 m 90 50 l 90 90 l 50 90 l 50 60 l S");
    // All around it
    expect(left("30 30 40 40 re S", area)).toBe("30 30 40 40 re S");
  });

  it("closes paths that the operator closes", () => {
    expect(left("50 50 m 90 50 l 90 90 l b", area)).toBe("60 50 m 90 50 l 90 90 l 60 60 l h B");
  });

  it("cuts paths that cut other things off", () => {
    expect(left("q 42 42 5 5 re W n 0 0 200 100 re f Q", area)).toBe(
      "q 0 0 0 0 re W n 0 0 200 100 re f Q",
    );
    expect(left("0 0 90 90 re W n", area)).toBe("0 0 90 90 re W n");
  });

  it("does not show what letters cut off, if they are gone", () => {
    const text = "q BT /F 20 Tf 7 Tr 40 45 Td (A) Tj 80 0 Td (B) Tj ET 0 0 200 100 re f Q";

    expect(left(text, at(0, 40, 200, 30))).toBe(
      "q BT /F 20 Tf 7 Tr 40 45 Td [-600] TJ 80 0 Td [-600] TJ ET 0 0 0 0 re W n 0 0 200 100 re f Q",
    );
    // The other letter still does it
    expect(left(text, area)).toBe(
      "q BT /F 20 Tf 7 Tr 40 45 Td [-600] TJ 80 0 Td (B) Tj ET 0 0 200 100 re f Q",
    );
  });

  it("does not leave notes of programs in the content", () => {
    expect(left("1 0 0 rg % Secret\n0 0 9 9 re % Secret\nf 42 42 5 5 re f", area)).toBe(
      "1 0 0 rg 0 0 9 9 re f",
    );
  });

  it("looks into patterns, which can be a picture", () => {
    const pdf = load("/Pattern cs /P scn 10 10 90 80 re f", "/Pattern<</P 5 0 R>>", {
      5: streamSource(
        "0 0 5 5 re f 42 42 5 5 re f",
        "/Type/Pattern/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 200 100]/XStep 200/YStep 100",
      ),
    });

    redact(pdf.pages[0], area);

    expect(everythingIn(pdf)).not.toMatch(/42 42 5 5/);
    expect(everythingIn(pdf)).toMatch(/0 0 5 5 re/);
  });
});

describe("Taking parts out of patterns", () => {
  // One tile, as large as the page
  const TILE = "/PatternType 1/TilingType 1/BBox[0 0 200 100]/XStep 200/YStep 100";
  const NAMES = "/Pattern<</P 5 0 R>>/ColorSpace<</C[/Pattern/DeviceRGB]>>/XObject<</X 7 0 R>>";
  const SECRET = "BT /F 10 Tf 40 70 Td (Secret) Tj ET 0 0 5 5 re f";
  const place = at(38, 65, 60, 20);

  const patternOf = (content: string, more: Record<number, string> = {}): PdfDocument => {
    const pdf = load(content, NAMES, {
      5: streamSource(SECRET, `${TILE}/PaintType 1/Resources<<${FONTS}>>`),
      ...more,
    });

    redact(pdf.pages[0], place, { fill: false });

    return pdf;
  };

  it("finds what is drawn with them: areas, lines, letters and pictures without colors", () => {
    const stencil = "/Type/XObject/Subtype/Image/Width 1/Height 1/ImageMask true";

    for (const content of [
      "/Pattern cs /P scn 0 0 200 100 re f",
      "/Pattern CS /P SCN 90 w 100 0 m 100 100 l S",
      "/Pattern cs /P scn BT /F 90 Tf 20 20 Td (WWW) Tj ET",
      "/Pattern cs /P scn 200 0 0 100 0 0 cm /X Do",
      "/Pattern cs /P scn 200 0 0 100 0 0 cm BI /W 1 /H 1 /IM true ID \0 EI",
      "/Pattern cs /P scn q 0 g 0 0 1 1 re f Q 0 0 200 100 re f",
    ]) {
      const pdf = patternOf(content, { 7: streamSource("\0", stencil) });

      expect(everythingIn(pdf)).not.toContain("Secret");
      expect(everythingIn(pdf)).toContain("0 0 5 5 re");
    }
  });

  it("keeps the color of patterns that have none", () => {
    const pdf = patternOf("/C cs 1 0 0 /P scn 0 0 200 100 re f 0 0 200 100 re f", {
      5: streamSource(SECRET, `${TILE}/PaintType 2/Resources<<${FONTS}>>`),
    });

    // Set once, when it is used for the first time
    expect(contentOf(pdf)).toMatch(/^\/C cs 1 0 0 \/\w+ scn 0 0 200 100 re f 0 0 200 100 re f$/);
    expect(everythingIn(pdf)).not.toContain("Secret");
  });

  it("does not leave the original in other lists", () => {
    const pdf = patternOf("/Pattern cs /P scn 0 0 200 100 re f", {
      3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<${NAMES}>>/Annots[8 0 R]>>`,
      7: streamSource("0 0 1 1 re f", `/Type/XObject/Subtype/Form/BBox[0 0 9 9]`),
      8: "<</Type/Annot/Subtype/Stamp/Rect[150 5 170 9]/AP<</N 9 0 R>>>>",
      9: streamSource(
        "0 0 1 1 re f",
        "/Type/XObject/Subtype/Form/BBox[0 0 9 9]/Resources<</Pattern<</P 5 0 R>>>>",
      ),
    });

    expect(everythingIn(pdf)).not.toContain("Secret");
  });

  it("leaves them as they are if they show the same everywhere", () => {
    const pdf = patternOf("/Pattern cs /P scn 0 0 200 100 re f", {
      5: streamSource(
        "0 0 5 5 re f",
        "/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 9 9]/XStep 10/YStep 10",
      ),
    });

    expect(everythingIn(pdf)).toContain("0 0 5 5 re");
  });
});

describe("Taking pictures out of a page", () => {
  /** 4 × 2 pixels that are drawn on 40 × 20 points */
  const DRAWN = "q 40 0 0 20 10 10 cm /X Do Q";
  const GRAY = "/ColorSpace/DeviceGray/BitsPerComponent 8";
  const NAMES = "/XObject<</X 5 0 R>>";
  const image = (data: string, entries = GRAY, [width, height] = [4, 2]) =>
    streamSource(data, `/Type/XObject/Subtype/Image/Width ${width}/Height ${height}${entries}`);
  const pixelsOf = (pdf: PdfDocument): number[][] =>
    readPngFile(saveImage(extractImages(pdf.pages[0])[0])!.data).rows.map(row => [...row]);
  // Its right half
  const half = at(30, 5, 30, 30);

  it("takes them out if all of them is there", () => {
    const pdf = load(DRAWN, NAMES, { 5: image("Secret!!") });

    redact(pdf.pages[0], at(5, 5, 50, 30));

    expect(contentOf(pdf)).toBe("q 40 0 0 20 10 10 cm Q");
    expect(everythingIn(pdf)).not.toContain("Secret");
  });

  it("takes only the pixels out that are there", () => {
    const pdf = load(DRAWN, NAMES, {
      5: image("abcdefgh", `${GRAY}/Metadata 6 0 R/Alternates[<</Image 7 0 R>>]`),
      6: streamSource("Secret notes"),
      7: image("Secret!!"),
    });
    const [a, b, c, d, e, f] = bytesOf("abcdef");

    redact(pdf.pages[0], half);
    expect(pixelsOf(pdf)).toEqual([
      [a, b, 0, 0],
      [e, f, 0, 0],
    ]);

    // Only one, of which a part is in there
    const other = load(DRAWN, NAMES, { 5: image("abcdefgh") });

    redact(other.pages[0], at(22, 25, 3, 20));
    expect(pixelsOf(other)[0]).toEqual([a, 0, c, d]);
    expect(everythingIn(pdf)).not.toMatch(/Secret|abcd/);
  });

  it("knows pictures with few bits, and without colors", () => {
    const bits = load(DRAWN, NAMES, {
      5: image("\x5f\x5f", "/ColorSpace/DeviceGray/BitsPerComponent 1"),
    });
    const stencil = load(DRAWN, NAMES, { 5: image("\x00\x00", "/ImageMask true") });

    redact(bits.pages[0], half);
    redact(stencil.pages[0], half);

    // The other four bits belong to no pixel
    expect(pixelsOf(bits)).toEqual([[0b01001111], [0b01001111]]);
    // Nothing is drawn there
    expect(pixelsOf(stencil)).toEqual([[0b00110000], [0b00110000]]);
  });

  it("takes the same out of their masks", () => {
    const pdf = load(DRAWN, NAMES, {
      5: image("abcdefgh", `${GRAY}/SMask 6 0 R`),
      6: image("12345678"),
    });

    redact(pdf.pages[0], half);

    const object = pdf.pages[0].dict.dict("Resources")?.dict("XObject")?.entries()[0][1];
    const mask = (deref(object) as PdfStream).dict.stream("SMask")!;

    expect(textOf(decodeStream(mask).data)).toBe("12\0\x0056\0\0");
    expect(everythingIn(pdf)).not.toMatch(/1234|abcd/);
  });

  it("reads fax pictures, and pictures in the content", () => {
    const fax = load(DRAWN, NAMES, {
      5: image(
        "\x2f\x60",
        "/ColorSpace/DeviceGray/BitsPerComponent 1/Filter/CCITTFaxDecode/DecodeParms<</K -1/Columns 16>>",
        [8, 1],
      ),
    });
    const inline = load(
      "q 40 0 0 20 10 10 cm BI /W 4 /H 2 /BPC 8 /CS /G ID abcdefgh EI Q 1 0 0 rg",
    );

    redact(fax.pages[0], at(5, 5, 10, 30));
    redact(inline.pages[0], half);

    expect(contentOf(inline)).toMatch(/^q 40 0 0 20 10 10 cm \/\S+ Do Q 1 0 0 rg$/);
    expect(pixelsOf(fax)).toEqual([[0b01000111]]);
    expect(pixelsOf(inline)[0]).toEqual([0x61, 0x62, 0, 0]);
  });

  it("reads scans with JBIG2, also what they share with others", () => {
    const pixels = new ArithmeticEncoder();

    encodeGeneric(pixels, new Map(), ["#.#.#..#", ".#######"], {
      template: 1,
      neighbors: [[3, -1]],
    });

    const text = (bytes: number[]) => String.fromCharCode(...bytes);
    const shared = [
      ...jbig2.page(8, 2),
      ...jbig2.segment(1, 38, [], jbig2.region(8, 2), 2, [3, 0xff], pixels.finish()),
    ];
    const pdf = load(DRAWN, NAMES, {
      5: image(
        text(jbig2.segment(2, 50, [], jbig2.u32(1))),
        "/ColorSpace/DeviceGray/BitsPerComponent 1/Filter/JBIG2Decode/DecodeParms<</JBIG2Globals 6 0 R>>",
        [8, 2],
      ),
      6: streamSource(text(shared)),
    });

    expect(pixelsOf(pdf)).toEqual([[0b01010110], [0b10000000]]);
    redact(pdf.pages[0], half);
    expect(pixelsOf(pdf)).toEqual([[0b01010000], [0b10000000]]);
    redact(pdf.pages[0], at(5, 21, 13, 5));
    expect(pixelsOf(pdf)).toEqual([[0b00010000], [0b10000000]]);
    expect(everythingIn(pdf)).not.toContain("JBIG2");
  });

  describe("with JPEG 2000", () => {
    const [X, Y] = [30, 20];
    const parts = [0, 1, 2, 3].map(part => sampleAt(X, Y, part));
    const read = (file: string): string =>
      String.fromCharCode(...readFileSync(`packages/kradat/fixtures/jpeg2000/${file}`));
    /** Without its left half */
    const cut = (data: string, entries = "", options?: LoadPdfOptions) => {
      const pdf = load(DRAWN, NAMES, { 5: image(data, `/Filter/JPXDecode${entries}`) }, options);

      redact(pdf.pages[0], at(5, 5, 25, 30));

      const png = readPngFile(saveImage(extractImages(loadPdf(savePdf(pdf)).pages[0])[0])!.data);
      const count = png.rows[0].length / png.width;
      const pixel = (x: number, y: number) => [...png.rows[y].slice(x * count, (x + 1) * count)];

      expect(everythingIn(pdf)).not.toContain("JPXDecode");

      return { ...png, pixel };
    };

    it("knows their size, and which colors they have", () => {
      // The document says that it has 4 × 2 pixels, and that black is white
      const gray = cut(read("bypass.j2k"), "/Decode[1 0]");
      const color = cut(read("styles.jp2"));
      const deep = cut(read("deep.j2k"));

      expect(gray.width).toBe(WIDTH);
      expect([gray.pixel(X, Y), gray.pixel(3, Y)]).toEqual([[parts[0]], [0]]);
      expect(gray.pixel(22, Y)).toEqual([0]);
      expect(gray.pixel(23, Y)).toEqual([sampleAt(23, Y, 0)]);
      expect([color.pixel(X, Y), color.pixel(3, Y)]).toEqual([parts.slice(0, 3), [0, 0, 0]]);
      expect([deep.pixel(X, Y), deep.pixel(3, Y)]).toEqual([
        [parts[0], parts[0] ^ 0x5a],
        [0, 0],
      ]);
    });

    it("leaves colors that the document has", () => {
      const colors = Array.from({ length: 256 }, (_, i) => `${255 - i} 0 ${i}`).flatMap(color =>
        color.split(" ").map(part => Number(part).toString(16).padStart(2, "0")),
      );
      const png = cut(
        read("bypass.j2k"),
        `/ColorSpace[/Indexed/DeviceRGB 255<${colors.join("")}>]`,
      );

      expect([...png.chunks.PLTE.slice(png.pixel(X, Y)[0] * 3).slice(0, 3)]).toEqual([
        255 - parts[0],
        0,
        parts[0],
      ]);
      expect(png.pixel(3, Y)).toEqual([0]);
    });

    it("leaves them as bright with fewer bits", () => {
      // The same file, but it says that its numbers have 4 bits. Most become the largest one
      const data = read("bypass.j2k");
      const png = cut(data.slice(0, 42) + "\x03" + data.slice(43));

      expect(png.chunks.PLTE.slice(png.pixel(23, 8)[0] * 3)[0]).toBe(255);
    });

    it("keeps their opacity, but not in the area", () => {
      const data = read("inks.j2k");
      const mixed = data.indexOf("\xff\x52") + 8;
      const file = `${data.slice(0, mixed)}\x01${data.slice(mixed + 1)}`;
      const colors = cut(file).pixel(X, Y);

      expect(cut(file, "/SMaskInData 1").pixel(X, Y)).toEqual([...colors, parts[3]]);
      expect(cut(file, "/SMaskInData 1").pixel(3, Y)).toEqual([0, 0, 0, 0]);
      expect(cut(file, "/SMaskInData 2").pixel(X, Y)).toEqual([
        ...colors.map(part => Math.min(Math.round((part * 255) / parts[3]), 255)),
        parts[3],
      ]);
    });

    it("knows stencils", () => {
      const png = cut(read("bypass.j2k"), "/ImageMask true");
      const isSet = (x: number) => (png.rows[Y][x >> 3] >> (7 - (x & 7))) & 1;

      expect([png.width, png.bits]).toEqual([WIDTH, 1]);
      expect(isSet(X)).toBe(parts[0] >> 7);
      expect(isSet(3)).toBe(1);
    });

    it("keeps what can be read of a damaged one, and tells it", () => {
      const told: string[] = [];
      const png = cut(read("orders.j2k").slice(0, 1250), "", {
        onWarning: ({ code }) => told.push(code),
      });

      expect(told).toEqual(["invalid-file"]);
      expect(png.width).toBe(WIDTH);
      expect(png.pixel(3, Y)).toEqual([0, 0, 0]);
    });
  });

  it("knows where they are if they are turned", () => {
    // Its first row goes up along the left side
    const pdf = load("q 0 40 -20 0 30 10 cm /X Do Q", NAMES, { 5: image("abcdefgh") });
    const [a, b, c, d, e, f, g, h] = bytesOf("abcdefgh");

    redact(pdf.pages[0], at(20, 5, 20, 14));
    expect(pixelsOf(pdf)).toEqual([
      [a, b, c, d],
      [0, f, g, h],
    ]);
    expect(e).toBeDefined();
  });

  it("changes nothing if it cannot take a part out during development", () => {
    const pdf = load(`BT /F 10 Tf 40 20 Td (Secret) Tj ET ${DRAWN}`, NAMES, {
      5: image("....", "/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/JPXDecode"),
    });
    const [page] = pdf.pages;
    const before = contentOf(pdf);

    addNote(page, { x: 40, y: 80, contents: "Note" });
    expect(code(() => redact(page, half))).toBe("invalid-file");
    expect(contentOf(pdf)).toBe(before);
    expect(getAnnotations(page)).toHaveLength(1);
    expect(pdf.canSaveIncrementally).toBe(true);

    // But all of it can go
    redact(page, at(5, 5, 60, 30));
    expect(extractImages(page)).toHaveLength(0);
  });

  it("does not ask for an option that it does not have if a picture is too large", () => {
    const pdf = load(DRAWN, NAMES, { 5: image("....", GRAY, [1e6, 1e6]) });

    expect(() => redact(pdf.pages[0], half)).toThrow(
      "An image is too large to remove only a part of it",
    );
  });

  it("takes all of it out if it cannot take a part out, as people use it", () => {
    const codes: string[] = [];
    const pdf = load(
      `${DRAWN} q 40 0 0 20 100 10 cm /X Do Q`,
      NAMES,
      { 5: image("Secret", "/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/JPXDecode") },
      { onError: error => codes.push(error.code) },
    );

    redact(pdf.pages[0], half);
    expect(codes).toEqual(["invalid-file"]);
    expect(contentOf(pdf)).toBe("q 40 0 0 20 10 10 cm Q q 40 0 0 20 100 10 cm /X Do Q");
    redact(pdf.pages[0], at(120, 5, 90, 30));
    expect(everythingIn(pdf)).not.toContain("Secret");
  });
});

describe("Taking files out of a page", () => {
  it("takes the file out with its paper clip, and the answers to it", () => {
    const pdf = load("");
    const file = addFileAnnotation(pdf.pages[0], {
      name: "Secret.txt",
      data: bytesOf("Secret text"),
      x: 20,
      y: 20,
    });

    addReply(file, "Secret answer");
    addFileAnnotation(pdf.pages[0], {
      name: "other.txt",
      data: bytesOf("Other text"),
      x: 120,
      y: 20,
    });
    redact(pdf.pages[0], { x: 0, y: 0, width: 60, height: 60 });

    expect(getAnnotations(pdf.pages[0]).map(left => left.file?.name)).toEqual(["other.txt"]);
    expect(everythingIn(pdf)).not.toContain("Secret");
    expect(everythingIn(pdf)).toContain("Other text");
  });
});

describe("Taking parts of drawings out that are used again", () => {
  const form = (content: string, entries = "") =>
    streamSource(content, `/Type/XObject/Subtype/Form/BBox[0 0 200 100]${entries}`);

  it("leaves them as they are in other places", () => {
    const pdf = load("q /X Do Q q 1 0 0 1 0 40 cm /X Do Q", "/XObject<</X 5 0 R>>", {
      5: form("BT /F 10 Tf 20 20 Td (One two) Tj ET", `/Resources<<${FONTS}>>`),
    });
    const [page] = pdf.pages;

    redact(page, at(44, 15, 30, 20));

    expect(extractText(page).text).toBe("One two\nOne");
  });

  // Nobody sees it, but `extractText()` finds it there, and it can be copied
  it("takes text out that is outside of the box of its drawing", () => {
    const pdf = load("/X Do", "/XObject<</X 5 0 R>>", {
      5: streamSource(
        "BT /F 10 Tf 20 50 Td (Secret) Tj ET",
        `/Type/XObject/Subtype/Form/BBox[0 0 10 10]/Resources<<${FONTS}>>`,
      ),
    });

    redact(pdf, findText(pdf, "Secret"));

    expect(everythingIn(pdf)).not.toContain("Secret");
  });

  it("knows the font and the place that a drawing begins with", () => {
    const pdf = load("/F 10 Tf 1 0 0 1 20 40 cm /X Do", "/XObject<</X 5 0 R>>", {
      5: form("BT 0 10 Td (Secret) Tj 0 -30 Td (Shown) Tj ET", "/PieceInfo<</A(Secret)>>"),
    });

    redact(pdf.pages[0], at(33, 48, 100, 8));

    expect(everythingIn(pdf)).not.toContain("Secret");
    expect(everythingIn(pdf)).toContain("[(Se)-2400] TJ");
    expect(everythingIn(pdf)).toContain("(Shown)");
  });

  it("leaves names that lead to nothing", () => {
    const others = "/None Do /None gs /None sh BI /W 1 /H 1 /BPC 8 /CS /G ID 1 EI";

    expect(left(`${others} 42 42 5 5 re f`, at(40, 40, 20, 20))).toBe(others);
  });

  it("does not leave the original of what makes other things transparent", () => {
    const pdf = load("/S gs 0 0 200 100 re f", "/ExtGState<</S<</SMask<</S/Alpha/G 5 0 R>>>>>>", {
      3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</ExtGState<</S 7 0 R>>>>/Annots[6 0 R]>>`,
      5: form("BT /F 10 Tf 20 50 Td (Secret) Tj ET", `/Resources<<${FONTS}>>`),
      6: "<</Type/Annot/Subtype/Stamp/Rect[150 5 170 9]/AP<</N 8 0 R>>>>",
      7: "<</SMask<</S/Alpha/G 5 0 R>>>>",
      8: form("0 0 1 1 re f", "/Resources<</ExtGState<</S 7 0 R>>>>"),
    });

    redact(pdf.pages[0], at(20, 48, 100, 8));

    expect(everythingIn(pdf)).not.toContain("Secret");
    // An empty one hides everything, and none would show it
    expect(contentOf(pdf)).toMatch(/\/\w+ gs 0 0 200 100 re f/);
    expect(everythingIn(pdf)).not.toMatch(/SMask ?\/None/);
  });

  it("does not leave the original in the resources of other pages", () => {
    const shared = `<<${FONTS}/XObject<</X 5 0 R/Y 6 0 R>>>>`;
    const page = (contents: number) =>
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents ${contents} 0 R>>`;
    const pdf = loadPdf(
      makePdf({
        objects: {
          1: "<</Type/Catalog/Pages 2 0 R>>",
          2: `<</Type/Pages/Kids[3 0 R 7 0 R]/Count 2/Resources ${shared}>>`,
          3: page(4),
          4: streamSource("/X Do"),
          5: form("BT /F 10 Tf 20 20 Td (Secret) Tj ET", `/Resources<<${FONTS}>>`),
          6: form("BT /F 10 Tf 20 20 Td (Shown) Tj ET", `/Resources<<${FONTS}>>`),
          7: page(8),
          8: streamSource("/Y Do"),
        },
      }),
    );

    redact(pdf.pages[0], at(0, 0, 200, 100));

    expect(everythingIn(pdf)).not.toContain("Secret");
    expect(extractText(loadPdf(savePdf(pdf)).pages[1]).text).toBe("Shown");
  });

  it("does not leave it in the resources of objects, and not in copies of a page", () => {
    const shared = "/Resources<</XObject<</X 5 0 R/Y 6 0 R>>>>";
    const pdf = load("/X Do q 1 0 0 1 0 50 cm /Y Do Q", "/XObject<</X 5 0 R/Y 6 0 R>>", {
      5: form("BT /F 10 Tf 20 20 Td (Secret) Tj ET", `/Resources<<${FONTS}>>`),
      6: form("0 0 5 5 re f", shared),
    });

    redact(pdf.pages[0], at(10, 10, 100, 30));

    const copy = createPdf();

    addPagesFrom(copy, pdf);

    for (const document of [pdf, copy]) {
      expect(everythingIn(document)).toContain("0 0 5 5 re");
      expect(everythingIn(document)).not.toContain("Secret");
    }
  });

  // Programs often have one list of resources for everything. What is not drawn anymore stayed in the file with it
  it("does not leave it in lists that patterns, fonts, comments and form fields have, too", () => {
    const list = "/Resources 10 0 R";
    const pdf = load("", "", {
      1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[]/DR 10 0 R>>>>",
      3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R${list}/Annots[9 0 R]>>`,
      4: streamSource(
        "/X Do /Pattern cs /P scn 100 50 9 9 re f BT /T 9 Tf 100 70 Td (a) Tj ET /S gs 0 90 9 9 re f",
      ),
      5: form("BT /F 10 Tf 20 20 Td (Secret) Tj ET", `/Resources<<${FONTS}>>`),
      6: streamSource(
        "0 0 1 1 re f",
        `/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 4 4]/XStep 4/YStep 4${list}`,
      ),
      7: `<</Type/Font/Subtype/Type3/FontBBox[0 0 1 1]/FontMatrix[1 0 0 1 0 0]/CharProcs<</a 8 0 R>>/Encoding<</Differences[97/a]>>/FirstChar 97/LastChar 97/Widths[1]${list}>>`,
      8: streamSource("1 0 d0 0 0 2 2 re f"),
      9: "<</Type/Annot/Subtype/Stamp/Rect[150 50 170 70]/AP<</N 11 0 R>>>>",
      10: "<</Font<</T 7 0 R>>/XObject<</X 5 0 R>>/Pattern<</P 6 0 R>>/ExtGState<</S 12 0 R>>>>",
      11: form("0 0 3 3 re f", list),
      12: "<</SMask<</S/Alpha/G 13 0 R>>>>",
      13: form("0 0 200 100 re f", list),
    });

    redact(pdf.pages[0], at(10, 10, 60, 30));

    const file = everythingIn(pdf);

    expect(file).not.toContain("Secret");

    // Everything that is still used is there
    for (const part of ["0 0 1 1 re", "0 0 2 2 re", "0 0 3 3 re", "0 0 200 100 re"]) {
      expect(file).toContain(part);
    }

    const { DR } = Object.fromEntries(
      loadPdf(savePdf(pdf)).catalog.dict("AcroForm")?.entries() ?? [],
    );

    expect(toDict(DR)?.dict("Font")?.keys()).toEqual(["T"]);
  });

  // This did not end: with three of them in it, there are three times as many on each level
  it("ends if damaged files have drawings that contain themselves", () => {
    const names = "/Resources<</XObject<</X 5 0 R>>/Pattern<</P 6 0 R>>>>";
    const pdf = load("/X Do", "/XObject<</X 5 0 R>>", {
      5: form("/X Do /X Do /X Do /Pattern cs /P scn 50 50 9 9 re f", names),
      6: streamSource(
        "0 0 5 5 re f /Pattern cs /P scn 0 0 200 100 re f",
        `/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 200 100]/XStep 200/YStep 100${names}`,
      ),
    });

    redact(pdf.pages[0], at(40, 40, 20, 20));

    expect(everythingIn(pdf)).toContain("0 0 5 5 re");
    expect(savePdf(pdf).length).toBeLessThan(5000);
  });

  it("stops if a few drawings are there very often", () => {
    const told: string[] = [];
    // Each one draws the one before it 40 times
    const pdf = load(
      "/X Do",
      "/XObject<</X 8 0 R>>",
      Object.fromEntries(
        [5, 6, 7, 8].map(number => [
          number,
          number === 5
            ? form(`42 42 5 5 re f %${" ".repeat(1 << 16)}`)
            : form("/X Do ".repeat(40), `/Resources<</XObject<</X ${number - 1} 0 R>>>>`),
        ]),
      ),
      { onError: error => told.push(error.message) },
    );

    redact(pdf.pages[0], at(40, 40, 20, 20));

    expect(told).toEqual(["The page draws the same things too often"]);
    expect(everythingIn(pdf)).not.toContain("42 42 5 5");
    // It takes a second, and more than the usual five if the computer has much else to do
  }, 30_000);

  it("looks into the shapes that make other things transparent", () => {
    const pdf = load("/S gs 0 0 200 100 re f", "/ExtGState<</S<</SMask<</S/Alpha/G 5 0 R>>>>>>", {
      5: form("BT /F 10 Tf 20 20 Td (Secret) Tj ET 0 0 5 5 re f", `/Resources<<${FONTS}>>`),
    });

    redact(pdf.pages[0], at(10, 10, 100, 30));

    expect(everythingIn(pdf)).not.toContain("Secret");
    expect(everythingIn(pdf)).toContain("0 0 5 5 re");
  });
});

describe("What belongs to the text of a page", () => {
  const SIZE = { width: 200, height: 100 };
  const PLACE = { x: 10, y: 20, width: 60, height: 20 };

  it("goes with it: comments, links and form fields", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: SIZE });
    const other = addPage(pdf, { size: SIZE });

    addNote(page, { x: 20, y: 25, contents: "Secret" });
    addNote(page, { x: 120, y: 25, contents: "Shown" });
    drawText(page, { text: "Mail", x: 15, y: 25 });
    addLink(page, {
      area: { x: 15, y: 25, width: 20, height: 10 },
      target: { url: "mailto:secret@example.com" },
    });
    addTextField(pdf, { name: "secret", page, ...PLACE }, { value: "Secret" });
    addTextField(pdf, { name: "shown", page, ...PLACE, y: 60 }, { value: "Shown" });
    drawText(other, { text: "Shown", x: 10, y: 10 });

    redact(page, PLACE);

    const saved = loadPdf(savePdf(pdf));

    expect(everythingIn(pdf)).not.toMatch(/secret/i);
    expect(getAnnotations(saved.pages[0]).map(({ contents }) => contents)).toEqual(["Shown"]);
    expect(getFormValues(saved)).toEqual({ shown: "Shown" });
  });

  it("goes with it: tags that say it in other words", () => {
    const pdf = createPdf({ tagged: true });
    const page = addPage(pdf, { size: SIZE });

    drawText(page, { text: "Secret", x: 10, y: 20 }, { tag: "P", alt: "Secret" });
    drawText(page, { text: "Shown", x: 10, y: 60 }, { tag: "P", alt: "Shown" });
    redact(page, PLACE);
    savePdf(pdf);
    expect(everythingIn(pdf)).not.toContain("Secret");

    // The text is gone with its element. What is left of it must not look like a text without a tag
    expect(contentOf(pdf)).toMatch(/\/Artifact BMC q BT [^()<>]* TJ ET Q EMC \/P <<\/MCID 1>> BDC/);
    expect(extractText(loadPdf(savePdf(pdf)).pages[0]).text).toBe("Shown");
  });

  // The words stayed in the list of the other page
  it("goes with it: words for a picture of which only a part is gone", () => {
    for (const isDrawing of [true, false]) {
      const pdf = createPdf({ tagged: true });
      const page = addPage(pdf, { size: SIZE });
      const stamp = createStamp(pdf, { width: 100, height: 40 });

      drawText(stamp, { text: "Secret", x: 0, y: 5 }, { fontSize: 10 });
      drawText(stamp, { text: "Shown", x: 0, y: 25 }, { fontSize: 10 });

      if (isDrawing) {
        drawStamp(page, { stamp, x: 10, y: 10 }, { alt: "Secret and shown" });
      } else {
        drawGroup(page, { alt: "Secret and shown" }, group => {
          drawText(group, { text: "Secret", x: 10, y: 15 }, { fontSize: 10 });
          drawText(group, { text: "Shown", x: 10, y: 35 }, { fontSize: 10 });
        });
      }

      redact(page, findText(page, "Secret"));

      expect(tagsOf(pdf)).toBe("Document(Figure)");
      expect(everythingIn(pdf)).not.toMatch(/Secret/);
      expect(extractText(pdf.pages[0]).text).toBe("Shown");
    }
  });

  it("goes with it: tags of objects, which stay for the same object on other pages", () => {
    /** A drawing that has parts with tags itself, and one that is a part as a whole */
    const make = (isWhole: boolean): PdfDocument =>
      loadPdf(
        makePdf({
          objects: {
            1: "<</Type/Catalog/Pages 2 0 R/MarkInfo<</Marked true>>/StructTreeRoot 8 0 R>>",
            2: "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>",
            3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 5 0 R/Resources<</XObject<</X 6 0 R>>>>>>",
            4: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 5 0 R/Resources<</XObject<</X 6 0 R>>>>>>",
            5: streamSource("/X Do"),
            6: streamSource(
              isWhole
                ? "BT /F 10 Tf 20 50 Td (Secret) Tj 0 -30 Td (Shown) Tj ET"
                : "/P<</MCID 0>>BDC BT /F 10 Tf 20 50 Td (Secret) Tj ET EMC /P<</MCID 1>>BDC BT /F 10 Tf 20 20 Td (Shown) Tj ET EMC",
              `/Type/XObject/Subtype/Form/BBox[0 0 200 100]/Resources<<${FONTS}>>${isWhole ? "/StructParent 0" : "/StructParents 0"}`,
            ),
            8: `<</Type/StructTreeRoot/K[9 0 R 10 0 R]/ParentTree<</Nums[0 ${isWhole ? "9 0 R" : "[9 0 R 10 0 R]"}]>>/ParentTreeNextKey 1>>`,
            9: isWhole
              ? "<</Type/StructElem/S/Figure/P 8 0 R/Alt(Secret)/K[<</Type/OBJR/Obj 6 0 R/Pg 3 0 R>><</Type/OBJR/Obj 6 0 R/Pg 4 0 R>>]>>"
              : "<</Type/StructElem/S/H1/P 8 0 R/Alt(Secret)/K[<</Type/MCR/Stm 6 0 R/MCID 0/Pg 3 0 R>>]>>",
            10: isWhole
              ? "<</Type/StructElem/S/Div/P 8 0 R>>"
              : "<</Type/StructElem/S/P/P 8 0 R/Alt(Other)/K[<</Type/MCR/Stm 6 0 R/MCID 1/Pg 3 0 R>>]>>",
          },
        }),
      );
    const numberOf = (pdf: PdfDocument, key: string): number | undefined =>
      toDict(pdf.pages[0].dict.dict("Resources")?.dict("XObject")?.entries()[0][1])?.number(key);
    const parts = make(false);

    redact(parts.pages[0], at(20, 48, 100, 8));
    expect(tagsOf(parts)).toBe("P");
    // The new object says where its parts are in the list
    expect(numberOf(parts, "StructParents")).toBeGreaterThan(0);
    expect(everythingIn(parts)).toContain("(Other)");
    expect(everythingIn(parts)).not.toContain("Alt(Secret)");

    const whole = make(true);

    redact(whole.pages[0], at(20, 48, 100, 8));
    expect(tagsOf(whole)).toBe("Figure Div");
    expect(numberOf(whole, "StructParent")).toBeGreaterThan(0);
    expect(everythingIn(whole)).not.toMatch(/Alt ?\(Secret\)/);
    // The part leads to what is on the page now
    expect(loadPdf(savePdf(whole)).pages.map(page => extractText(page).text)).toEqual([
      "Shown",
      "Secret\nShown",
    ]);

    // Nothing is left of it on the first page
    const gone = make(true);
    const kidsOf = () => {
      const root = loadPdf(savePdf(gone)).catalog.dict("StructTreeRoot")?.array("K");

      return toDict(root?.[0])?.array("K")?.length;
    };

    expect(kidsOf()).toBe(2);
    redact(gone.pages[0], at(0, 0, 200, 100));
    expect(kidsOf()).toBe(1);
  });

  it("does not take the tag of something else along", () => {
    const names = "/XObject<</X 5 0 R>>/Shading<</S<</ShadingType 2>>>>/ExtGState<</G<<>>>>";
    const image =
      "/Type/XObject/Subtype/Image/Width 1/Height 1/ColorSpace/DeviceGray/BitsPerComponent 8";

    for (const [other, isLeft] of [
      ["BT /F 10 Tf 20 10 Td (Shown) Tj ET", true],
      ["0 0 5 5 re f", true],
      ["q 5 0 0 5 0 0 cm /X Do Q", true],
      ["q 5 0 0 5 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /G ID 1 EI Q", true],
      ["/S sh", true],
      ["/G gs 0 0 5 5 re n", false],
    ] as const) {
      const text = "BT /F 10 Tf 20 50 Td (Secret) Tj ET";
      const content = left(`/P <</MCID 0>> BDC ${text} ${other} EMC`, at(20, 48, 100, 8), names, {
        5: streamSource("1", image),
      });

      expect(content.startsWith("/P <</MCID 0>> BDC")).toBe(isLeft);
      expect(content.startsWith("/Artifact BMC")).toBe(!isLeft);
    }
  });

  it("goes with it: boxes of fields that belong to no field", () => {
    const pdf = load("", "", {
      3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Annots[5 0 R 6 0 R 7 0 R]>>",
      5: "<</Type/Annot/Subtype/Widget/Rect[20 40 80 60]/V(Secret)>>",
      6: "<</Type/Annot/Subtype/Widget/Rect[20 80 80 90]/V(Shown)>>",
      7: "<</Type/Annot/Subtype/Text/Contents(No place)>>",
    });

    redact(pdf.pages[0], at(20, 48, 100, 8));

    expect(everythingIn(pdf)).not.toContain("Secret");
    expect(everythingIn(pdf)).toContain("(Shown)");
    expect(everythingIn(pdf)).toContain("(No place)");
  });

  // The cells were gone from their row, so that those behind them were in the column before
  it("goes with it: but not the cells of a table that has something else", () => {
    const pdf = createPdf({ tagged: true });
    const page = addPage(pdf, { size: SIZE });
    const head = [["Name", "Price"]];

    drawTable(page, { rows: [["Secret", "7"]], x: 10, y: 10 }, { width: 180, fontSize: 10, head });
    redact(page, findText(page, "Secret"));

    const table = "Table(TR(TH TH) TR(TD TD))";

    expect(tagsOf(pdf)).toBe(`Document(${table})`);
    redact(page, findText(page, /Name|7/));
    expect(tagsOf(pdf)).toBe(`Document(${table})`);
    // Nothing is left
    redact(page, findText(page, "Price"));
    expect(tagsOf(pdf)).toBe("Document");
    expect(everythingIn(pdf)).not.toMatch(/\/(Table|TR|TD|TH)\b/);
  });

  it("goes with it: words in a list that other pages have, too", () => {
    const pdf = load("/Span/W BDC BT /F 10 Tf 20 50 Td (One) Tj ET EMC", "", {
      2: `<</Type/Pages/Kids[3 0 R 5 0 R]/Count 2/Resources<<${FONTS}/Properties<</W<</ActualText(Secret)>>>>>>>>`,
      3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R>>",
      5: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 6 0 R>>",
      6: streamSource("0 0 5 5 re f"),
    });

    redact(pdf.pages[0], at(10, 40, 100, 20));

    expect(everythingIn(pdf)).not.toContain("Secret");
  });

  it("goes with it: words at points, which nobody knows the place of", () => {
    const content =
      "/Span<</ActualText(Secret)>> DP /Point<</N 1>> DP BT /F 10 Tf 20 50 Td (One) Tj ET";

    expect(left(content, at(10, 40, 100, 20))).toMatch(/^\/Span MP \/Point<<\/N 1>> DP BT/);
  });

  // Illustrator and InDesign keep their original there, and open that
  it("goes with it: copies that programs keep of the document", () => {
    const pdf = load("BT /F 10 Tf 20 50 Td (Secret) Tj ET", "", {
      1: "<</Type/Catalog/Pages 2 0 R/PieceInfo<</App<</Private 5 0 R>>>>/AcroForm<</Fields[]/XFA 6 0 R>>/NeedsRendering true/Metadata 7 0 R>>",
      5: streamSource("Secret"),
      6: streamSource("<template>Secret</template>"),
      7: streamSource(
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
          '<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">' +
          "<xmp:Thumbnails><rdf:Alt><rdf:li>Secret</rdf:li></rdf:Alt></xmp:Thumbnails>" +
          "</rdf:Description></rdf:RDF></x:xmpmeta>",
      ),
    });

    redact(pdf.pages[0], at(10, 40, 100, 20));

    expect(everythingIn(pdf)).not.toMatch(/Secret|NeedsRendering/);
  });

  it("goes with it: copies of the page that programs keep", () => {
    const pdf = load("BT /F 10 Tf 20 50 Td (Secret) Tj ET", "", {
      3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<${FONTS}>>/Thumb 5 0 R/PieceInfo<</App<</Private 6 0 R>>>>/Metadata 7 0 R/AF[8 0 R]>>`,
      5: streamSource("Secret!!", "/Width 4/Height 2/ColorSpace/DeviceGray/BitsPerComponent 8"),
      6: streamSource("Secret"),
      7: streamSource("Secret"),
      8: "<</Type/Filespec/F(Secret.tex)>>",
    });

    redact(pdf.pages[0], at(10, 40, 100, 20));

    expect(everythingIn(pdf)).not.toContain("Secret");
  });
});

describe("Pages with parts that are taken out", () => {
  const TEXT = "BT /F 10 Tf 20 50 Td (One two) Tj ET";

  it("have a color in their place", () => {
    const pdf = load(TEXT);
    const [page] = pdf.pages;

    redact(page, at(20, 40, 18, 20));
    redact(page, at(44, 40, 18, 20), { fill: "#ff0000" });
    savePdf(pdf);

    expect(contentOf(pdf)).toContain("0 0 0 rg 20 40 m 38 40 l 38 60 l 20 60 l h f");
    expect(contentOf(pdf)).toContain("1 0 0 rg 44 40 m 62 40 l 62 60 l 44 60 l h f");
    expect(extractText(page).text).toBe("");
  });

  it("can stay without a color", () => {
    const pdf = load(TEXT);

    redact(pdf.pages[0], at(20, 40, 18, 20), { fill: false });
    expect(contentOf(pdf)).toBe("BT /F 10 Tf 20 50 Td [-1800( two)] TJ ET");
  });

  it("can be on several pages, by what was found in the document", () => {
    const pdf = createPdf();

    for (const text of ["One 11", "Two", "Three 22 and 33"]) {
      drawText(addPage(pdf, { size: { width: 200, height: 100 } }), { text, x: 10, y: 20 });
    }

    redact(pdf, findText(pdf, /\d\d/));
    redact(pdf, { page: pdf.pages[1], x: 0, y: 0, width: 200, height: 100 }, { fill: false });
    // Nothing was found
    redact(pdf, findText(pdf, "Four"));
    redact(pdf, findText(pdf, "Four").at(0));
    redact(pdf.pages[2], undefined);

    expect(pdf.pages.map(page => extractText(page).text)).toEqual(["One", "", "Three  and"]);
  });

  // Nothing was removed, because the matches still had the place of before
  it("finds the text again if the page was turned or cropped since", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: { width: 200, height: 100 } });

    for (const [i, text] of ["One 11", "Two 22", "Six 66", "Ten 10"].entries()) {
      drawText(page, { text, x: 10, y: 10 + i * 20 });
    }

    const read = extractText(page);
    const [first] = findText(pdf, "11");
    const [second] = findText(read, "22");
    const [third] = findText(page, "66");
    const [last] = findText(page, "10");

    updatePage(page, { rotation: 90, cropBox: { x: 5, y: 5, width: 190, height: 90 } });
    // What was read before has its text at the places of before
    expect(extractTextIn(read, findText(page, "22")[0])).toBe("22");

    // Also copies of a match, and only its box
    redact(pdf, { ...first });
    redact(page, [second, third.box]);
    updatePage(page, { rotation: 180 });
    redact(page, { quads: last.quads });

    expect(findText(page, /\d/)).toEqual([]);
    updatePage(page, { rotation: 0 });
    expect(extractText(page).lines.map(({ text }) => text)).toEqual(["One", "Two", "Six", "Ten"]);
  });

  // Only whole matches stayed at the right place
  it("finds everything again that Kradat returned before", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: { width: 200, height: 200 } });
    const names = ["One 11", "Two 22", "Six 66", "Ten 10"];

    for (const [i, text] of names.entries()) {
      drawText(page, { text, x: 10, y: 10 + i * 20 });
    }

    const data = deflateSync(new Uint8Array(6));
    const image = makePng({ width: 2, height: 2, bits: 8, type: 0, data });

    drawImage(page, { image, x: 10, y: 100 }, { width: 20 });
    addNote(page, { contents: "Secret", x: 10, y: 150 });

    const text = extractText(page);
    const [first, second] = text.lines;
    const [found] = extractImages(page);
    const [{ box }] = getAnnotations(page);

    updatePage(page, { rotation: 90 });
    redact(page, {
      quads: [...findText(text, "10"), ...findText(text, "66")].flatMap(m => m.quads),
    });
    redact(page, [first.box, { quads: [second.spans[0].quad] }, found.box, box]);

    expect(extractText(page).text).toBe("Six\nTen");
    expect(extractImages(page)).toEqual([]);
    expect(getAnnotations(page)).toEqual([]);
    // In text that was read before, the numbers of the caller are still the places of before
    expect(extractTextIn(text, { x: 10, y: 10, width: 90, height: 12 })).toBe("One 11");
  });

  // It stayed on the other page, and in the file, with what somebody had to remove
  it("removes a comment from all pages that have it", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          1: "<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[8 0 R]>>>>",
          2: "<</Type/Pages/Kids[3 0 R 4 0 R 5 0 R]/Count 3/MediaBox[0 0 200 100]>>",
          3: "<</Type/Page/Parent 2 0 R/Annots[6 0 R 7 0 R 8 0 R]>>",
          4: "<</Type/Page/Parent 2 0 R/Annots[9 0 R 7 0 R 6 0 R 8 0 R 10 0 R]>>",
          5: "<</Type/Page/Parent 2 0 R/Annots[6 0 R 8 0 R]>>",
          6: "<</Type/Annot/Subtype/Text/Rect[10 10 30 30]/Contents(Secret)>>",
          7: "<</Type/Annot/Subtype/Text/Rect[90 10 99 30]/Contents(Shown)>>",
          8: "<</Type/Annot/Subtype/Widget/FT/Tx/T(name)/V(Secret)/Rect[10 40 30 50]>>",
          // An answer that is only on the second page
          9: "<</Type/Annot/Subtype/Text/Rect[90 80 99 99]/IRT 6 0 R/Contents(Secret answer)>>",
          10: "<</Type/Annot/Subtype/Text/Rect[90 80 99 99]/Contents(Another)>>",
        },
      }),
    );

    redact(pdf.pages[0], { x: 0, y: 0, width: 50, height: 90 });
    expect(everythingIn(pdf)).not.toContain("Secret");
    expect(pdf.pages.map(page => getAnnotations(page).map(({ contents }) => contents))).toEqual([
      ["Shown"],
      ["Shown", "Another"],
      [],
    ]);
    expect(pdf.pages[2].dict.has("Annots")).toBe(false);
  });

  // It was taken out of the page that the caller named, and the text stayed where it was found
  it("stay as they are if an area is on another page than the caller says", () => {
    const [pdf, other] = [load(TEXT), load(TEXT)];
    const [page] = pdf.pages;
    const second = addPage(pdf);
    const [match] = findText(pdf, /\w+/);
    const [foreign] = findText(other, /\w+/);
    const before = contentOf(pdf);

    expect(code(() => redact(second, match))).toBe("foreign-object");
    expect(code(() => redact(page, foreign))).toBe("foreign-object");
    expect(code(() => redact(pdf, [match, foreign]))).toBe("foreign-object");
    // Without TypeScript, nothing says that a page is missing, or the document
    expect(code(() => redact(pdf, at(0, 0, 9, 9) as AreaOnPage))).toBe("invalid-use");
    expect(code(() => redact([match] as unknown as PdfDocument, undefined))).toBe("invalid-use");
    expect([contentOf(pdf), contentOf(other)]).toEqual([before, before]);
    expect(pdf.canSaveIncrementally).toBe(true);

    redact(page, match);
    expect(contentOf(pdf)).not.toBe(before);
  });

  // It was only a warning, and the text stayed in a file that was believed to be without it
  it("stay as they are if one place cannot be, also in production", () => {
    const { NODE_ENV } = process.env;
    const messages: string[] = [];
    const pdf = load(TEXT, "", {}, { onError: ({ message }) => messages.push(message) });
    const [page] = pdf.pages;
    const area = { x: Number.NaN, y: 0, width: 10, height: 10 };
    // There is nothing in it, so nobody can want that
    const empty = { x: 20, y: 40, width: 18, height: 0 };
    const right = at(44, 40, 18, 20);
    const before = contentOf(pdf);

    process.env.NODE_ENV = "production";

    try {
      for (const wrong of [
        () => redact(page, area),
        () => redact(page, [right, area]),
        () => redact(page, [right, empty]),
        // Those of other pages come first
        () =>
          redact(pdf, [
            { page, ...right },
            { page: addPage(pdf), ...area },
          ]),
      ]) {
        expect(code(wrong)).toBe("invalid-use");
        expect(contentOf(pdf)).toBe(before);
        expect(pdf.canSaveIncrementally).toBe(true);
      }
    } finally {
      process.env.NODE_ENV = NODE_ENV;
    }

    // Nobody can decide to go on
    expect(messages).toEqual([]);
  });

  // Its words were only looked at where a mark ends
  it("have no words left in marks of damaged files that do not end", () => {
    const pdf = load(
      "/Span <</ActualText(Secret)>> BDC BT /F 10 Tf 20 50 Td (Secret) Tj 80 0 Td (Public) Tj ET",
    );

    redact(pdf.pages[0], at(20, 40, 40, 20));
    expect(everythingIn(pdf)).not.toContain("Secret");
    expect(extractText(pdf.pages[0]).text).toBe("Public");
  });

  it("have to be written anew", () => {
    const pdf = load(TEXT);

    expect(pdf.canSaveIncrementally).toBe(true);
    redact(pdf.pages[0], []);
    expect(pdf.canSaveIncrementally).toBe(true);
    redact(pdf.pages[0], at(20, 40, 18, 20));
    expect(pdf.canSaveIncrementally).toBe(false);
    expect(() => savePdf(pdf, { incremental: true })).toThrow("as a new file");
    expect(everythingIn(pdf)).not.toContain("One");
  });

  it("can have more drawn on them, before and after it", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: { width: 200, height: 100 } });

    drawText(page, { text: "Secret", x: 10, y: 20 });
    redact(page, { x: 0, y: 10, width: 100, height: 40 });
    drawText(page, { text: "Public", x: 10, y: 20 });

    expect(extractText(loadPdf(savePdf(pdf)).pages[0]).text).toBe("Public");
    expect(everythingIn(pdf)).not.toContain("Secret");
  });
});

describe("Writing on parts that are taken out", () => {
  const SIZE = { width: 400, height: 200 };

  /** A page with texts, each on a line of its own */
  const write = (texts: readonly string[], options: Parameters<typeof createPdf>[0] = {}) => {
    const pdf = createPdf(options);
    const page = addPage(pdf, { size: SIZE });

    texts.forEach((text, i) => drawText(page, { text, x: 20, y: 20 + i * 20 }, { fontSize: 10 }));

    return { pdf, page };
  };
  const labelsOf = (pdf: PdfDocument, text = "[Name]") =>
    extractText(loadPdf(savePdf(pdf)).pages[0])
      .lines.flatMap(line => line.spans)
      .filter(span => span.text === text);
  /** What screen readers read of each paragraph: the texts of the parts, in the order of the tags */
  const readAloud = (pdf: PdfDocument): string[] => {
    const { catalog, pages } = loadPdf(savePdf(pdf));
    const root = catalog.dict("StructTreeRoot")!;
    const lists = root.dict("ParentTree")!.array("Nums")!;
    const [page] = pages;
    const textsIn = (content: Uint8Array): Map<number, string> => {
      const open: Array<number | undefined> = [];
      const texts = new Map<number, string>();

      readContent(content, (operator, operands) => {
        if (operator === "BMC" || operator === "BDC") {
          open.push(toDict(operands[1])?.number("MCID"));
        } else if (operator === "EMC") {
          open.pop();
        }

        const number = open.findLast(item => item !== undefined);
        const shown = operands
          .flat()
          .map(item => (item instanceof PdfString ? textOf(item.bytes) : ""))
          .join("");

        if (/^(?:TJ|Tj|'|")$/.test(operator) && number !== undefined) {
          texts.set(number, (texts.get(number) ?? "") + shown);
        }
      });

      return texts;
    };
    const read = (element: PdfDict): string =>
      [element.get("K") ?? []]
        .flat()
        .map(kid => {
          const dict = toDict(kid);

          if (dict?.has("S")) {
            return read(dict);
          }

          const number = dict?.number("MCID") ?? (kid as number);
          const object = dict?.stream("Stm");
          const content = object ? decodeStream(object).data : pageContent(page.dict);
          const key = (object ?? page).dict.number("StructParents")!;
          const list = deref(lists[lists.indexOf(key) + 1]) as PdfArray;

          // Both ways lead to the same
          expect(toDict(list[number])).toBe(element);

          return textsIn(content).get(number) ?? "";
        })
        .join("");

    return (toDict(root.array("K")?.[0] ?? root.get("K"))?.array("K") ?? []).map(kid =>
      read(toDict(kid)!),
    );
  };
  const middleOf = ({ x, y, width, height }: Box) =>
    [x + width / 2, y + height / 2].map(Math.round);

  it("puts a text at the left that fills them, in a color that can be read", () => {
    for (const [fill, color] of [
      [undefined, "1 1 1"],
      ["#c00000", "1 1 1"],
      ["#ffd400", "0 0 0"],
      [{ gray: 0.2 }, "1 1 1"],
      [{ cmyk: [0, 0, 0, 1] }, "1 1 1"],
      [{ cmyk: [0, 0, 1, 0] }, "0 0 0"],
      [false, "0 0 0"],
    ] as Array<[Color | false | undefined, string]>) {
      const { pdf, page } = write(["Dear Johnathan Smith,"]);
      const [match] = findText(page, "Johnathan Smith");

      redact(pdf, match, { text: "[Name]", fill });

      const [label] = labelsOf(pdf);

      expect(middleOf(label.box)[1]).toBe(middleOf(match.box)[1]);
      expect(label.box.x - match.box.x).toBeCloseTo(0.65, 1);
      // Nearly as large as the text that was there
      expect(label.fontSize).toBeCloseTo(8.6, 1);
      expect(contentOf(pdf)).toContain(`BT ${color} rg 1 0 0 -1 0 3.066`);
    }
  });

  it("makes the text smaller if it does not fit, and never larger than somebody wants it", () => {
    for (const [size, name, expected] of [
      [6, "Johnathan Smith", 6],
      [20, "Johnathan Smith", 8.6],
      ["auto", "John", 6.3],
      [6, "John", 6],
      [8, "John", 6.3],
    ] as Array<[number | "auto", string, number]>) {
      const { pdf, page } = write([`Dear ${name},`]);
      const [match] = findText(page, name);

      redact(pdf, match, { text: "[Name]", fontSize: size });

      const [{ box, fontSize }] = labelsOf(pdf);

      expect(fontSize).toBeCloseTo(expected, 1);
      expect(box.x).toBeGreaterThan(match.box.x);
      expect(box.x + box.width).toBeLessThan(match.box.x + match.box.width);
    }
  });

  it("puts it at the side that somebody wants, also if the text is turned", () => {
    for (const rotate of [0, 90, 180]) {
      const spaces = (["left", "center", "right"] as const).map(align => {
        const pdf = createPdf();
        const page = addPage(pdf, { size: SIZE });

        drawText(page, { text: "Johnathan Smith", x: 200, y: 100 }, { fontSize: 10, rotate });

        const [match] = findText(page, "Johnathan Smith");
        const [[start, end]] = match.quads;

        redact(page, match, { text: "[N]", align });

        const [[from, to]] = labelsOf(pdf, "[N]").map(({ quad }) => quad);
        const between = (a: typeof from, b: typeof from) => Math.hypot(b.x - a.x, b.y - a.y);

        return [between(start, from), between(to, end)];
      });
      const [[left, far], [half, otherHalf], [alsoFar, right]] = spaces;

      expect(left).toBeLessThan(1);
      expect(right).toBeCloseTo(left, 1);
      expect(alsoFar).toBeCloseTo(far, 1);
      expect(half).toBeCloseTo(otherHalf, 1);
      expect(half).toBeGreaterThan(20);
    }
  });

  it("is in the middle of what can be seen of an area", () => {
    const { pdf, page } = write(["Dear Johnathan"]);

    redact(
      page,
      { x: 200, y: -50, width: 9000, height: 100 },
      { text: "[Name]", fontSize: 10, align: "center" },
    );
    expect(middleOf(labelsOf(pdf)[0].box)).toEqual([300, 25]);

    // Nothing of it is on the page
    redact(page, { x: 500, y: 0, width: 50, height: 50 }, { text: "[None]" });
    expect(labelsOf(pdf, "[None]")).toEqual([]);
  });

  it("tells if nobody could read it, because there is no space", () => {
    const messages: string[] = [];
    const { pdf, page } = write(["Al and Bo"], {
      onWarning: ({ message }) => messages.push(message),
    });

    redact(page, findText(page, /Al|Bo/), { text: "[Somebody]" });
    expect(labelsOf(pdf, "[Somebody]")).toHaveLength(2);
    expect(messages[0]).toBe('The text "[Somebody]" only fits on the area with a font size of 1.6');
  });

  it("turns the text as what was there", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: SIZE });

    drawText(page, { text: "Johnathan", x: 100, y: 20 }, { fontSize: 10, rotate: 90 });
    drawText(page, { text: "Johnathan", x: 150, y: 180 }, { fontSize: 10, rotate: -90 });
    redact(page, findText(page, "Johnathan"), { text: "[Name]" });

    // From the left end of the top to the right end of it
    const ways = labelsOf(pdf).map(({ quad: [from, to] }) => Math.round(to.y - from.y));

    expect(ways.map(Math.sign)).toEqual([1, -1]);
  });

  it("writes once on what goes over several lines, where there is the most space", () => {
    for (const [content, line] of [
      ["To Al\nJohnathan", 1],
      ["To Johnathan\nAl", 0],
      ["To Johnathan\nJohnathan", 0],
    ] as Array<[string, number]>) {
      const { pdf, page } = write([content]);
      const [match] = findText(page, /\w+\s\w+$/);

      expect(match.quads).toHaveLength(2);
      redact(pdf, match, { text: "[Name]", align: "center" });

      const labels = labelsOf(pdf);
      const [from, , to] = match.quads[line];

      expect(labels).toHaveLength(1);
      expect(middleOf(labels[0].box)).toEqual(
        [(from.x + to.x) / 2, (from.y + to.y) / 2].map(Math.round),
      );
    }
  });

  it("lets screen readers read it where the text was", () => {
    const { pdf, page } = write(["Before", "Johnathan", "Dear Johnathan Smith,", "After"], {
      tagged: true,
    });

    redact(page, findText(page, /Johnathan( Smith)?/), { text: "[Name]" });

    const { catalog } = loadPdf(savePdf(pdf));
    const paragraphs = toDict(catalog.dict("StructTreeRoot")?.array("K")?.[0])?.array("K");

    // Those of the page and the new ones. The second one lost all that it had
    expect(tagsOf(pdf)).toBe("Document(P P(Span) P(Span) P)");
    expect(
      paragraphs?.map(kid =>
        toDict(kid)
          ?.array("K")
          ?.map(part => toDict(part)?.array("K") ?? part),
      ),
    ).toEqual([[0], [[6]], [2, [7], 5], [3]]);
  });

  // It was read behind the paragraph: "Dear , how are you? [Name]"
  it("lets screen readers read it in the middle of a sentence", () => {
    for (const [content, name, expected] of [
      ["Dear Johnathan, how are you?", "Johnathan", "Dear [Name], how are you?"],
      ["Johnathan is here", "Johnathan", "[Name] is here"],
      ["This is Johnathan", "Johnathan", "This is [Name]"],
      ["Anna met Bob, and Bob left", /Anna|Bob/, "[Name] met [Name], and [Name] left"],
      ["To Johnathan\nSmith, who left", /J\w+\sSmith/, "To [Name], who left"],
    ] as Array<[string, string | RegExp, string]>) {
      const { pdf, page } = write(["Before", content, "After"], { tagged: true });

      redact(page, findText(page, name), { text: "[Name]" });
      expect(readAloud(pdf)).toEqual(["Before", expected, "After"]);
    }
  });

  it("does that also in what a page draws as an object", () => {
    const { pdf, page } = write(["Before"], { tagged: true });
    const inner = createStamp(pdf, { width: 200, height: 40 });
    const stamp = createStamp(pdf, { width: 200, height: 80 });

    drawText(inner, { text: "To Johnathan, inside", x: 0, y: 5 }, { fontSize: 10 });
    drawText(stamp, { text: "Outside", x: 0, y: 5 }, { fontSize: 10 });
    drawStamp(stamp, { stamp: inner, x: 0, y: 20 });
    drawText(stamp, { text: "Behind", x: 0, y: 60 }, { fontSize: 10 });
    drawStamp(page, { stamp, x: 20, y: 60 }, { tag: "P" });
    drawText(page, { text: "After", x: 20, y: 150 }, { fontSize: 10 });
    redact(page, findText(page, "Johnathan"), { text: "[Name]" });
    expect(readAloud(pdf)).toEqual(["Before", "OutsideTo [Name], insideBehind", "After"]);
  });

  it("puts it next to a picture, and into the text around a drawing", () => {
    const { pdf, page } = write(["Before"], { tagged: true });
    const stamp = createStamp(pdf, { width: 100, height: 40 });
    const pixels = deflateSync(new Uint8Array(6));
    const png = makePng({ width: 2, height: 2, bits: 8, type: 0, data: pixels });

    drawImage(page, { image: png, x: 20, y: 60 }, { width: 50, height: 50, alt: "Johnathan" });
    drawText(stamp, { text: "Johnathan", x: 0, y: 5 }, { fontSize: 10 });
    drawStamp(page, { stamp, x: 100, y: 60 }, { tag: "P" });
    drawText(page, { text: "After", x: 20, y: 150 }, { fontSize: 10 });
    redact(page, [{ x: 20, y: 60, width: 50, height: 20 }, ...findText(page, "Johnathan")], {
      text: "[Name]",
    });
    expect(tagsOf(pdf)).toBe("Document(P Figure P P(Span) P)");
  });

  describe("In the parts of other programs", () => {
    /** A page with one paragraph, which has the parts 0 and 1, and objects that it draws */
    const loadTagged = (content: string, forms: Record<string, string> = {}, options = {}) => {
      const names = Object.keys(forms);
      const objects = `/XObject<<${names.map((name, i) => `/${name} ${20 + i} 0 R`).join("")}>>`;
      const isUsed = (number: number) => content.includes(`/MCID ${number}>>`);

      return loadPdf(
        makePdf({
          objects: {
            ...ONE_PAGE,
            1: "<</Type/Catalog/Pages 2 0 R/MarkInfo<</Marked true>>/StructTreeRoot 10 0 R>>",
            3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 100]/Contents 4 0 R/StructParents 0/Resources<<${FONTS}${objects}>>>>`,
            4: streamSource(content),
            10: "<</Type/StructTreeRoot/K 11 0 R/ParentTree<</Nums[0[12 0 R 12 0 R]]>>>>",
            11: "<</Type/StructElem/S/Document/P 10 0 R/K[12 0 R]>>",
            12: `<</Type/StructElem/S/P/P 11 0 R/Pg 3 0 R/K[${[0, 1].filter(isUsed).join(" ")}]>>`,
            ...Object.fromEntries(
              names.map((name, i) => [
                20 + i,
                streamSource(
                  forms[name],
                  `/Type/XObject/Subtype/Form/BBox[0 0 400 100]/Resources<<${FONTS}${objects}>>`,
                ),
              ]),
            ),
          },
        }),
        options,
      );
    };
    const PART = "/P <</MCID 0>> BDC";

    it("ends and begins what is open there, and leaves the rest in its place", () => {
      for (const [content, expected] of [
        // The part around the text, and in it
        [`${PART} BT /F 10 Tf 10 50 Td (To Jo, hi) Tj ET EMC`, "To [N], hi"],
        [`BT /F 10 Tf 10 50 Td ${PART} (To Jo, hi) Tj EMC ET`, "To [N], hi"],
        [`BT ${PART} /F 10 Tf 10 50 Td (To ) Tj (Jo) Tj (, hi) Tj EMC ET`, "To [N], hi"],
        // Other marks around it and in it
        [
          `/A BMC ${PART} /B BMC BT /F 10 Tf 10 50 Td /C BMC (To Jo) Tj EMC (!) Tj ET EMC EMC EMC`,
          "To [N]!",
        ],
        // Lines, moved letters, and letters of another width
        [
          `${PART} BT /F 10 Tf 12 TL 10 50 Td (To) Tj (Jo) ' (now) ' 0 -12 Td (!) Tj ET EMC`,
          "To[N]now!",
        ],
        [
          `${PART} BT /F 10 Tf 12 TL 10 50 Td 2 1 (To Jo, hi) " T* (now) Tj ET EMC`,
          "To [N], hinow",
        ],
        [
          `${PART} BT /F 10 Tf 80 Tz 1 0 .2 1 10 50 Tm [(To)-300( J)20(o, )50(hi)] TJ 0 -9 Td (!) Tj ET EMC`,
          "To [N], hi!",
        ],
        // Two parts, and two texts in one of them
        [
          `${PART} BT /F 10 Tf 10 50 Td (To Jo, ) Tj ET EMC /P <</MCID 1>> BDC BT /F 10 Tf 80 50 Td (hi) Tj ET EMC`,
          "To [N], hi",
        ],
        [`${PART} BT /F 10 Tf 10 50 Td (To Jo, ) Tj ET BT 80 50 Td (hi) Tj ET EMC`, "To [N], hi"],
        // A picture in the middle of the text
        [
          `${PART} BT /F 10 Tf 10 50 Td (To ) Tj ET 30 45 20 10 re f BT 60 50 Td (hi) Tj ET EMC`,
          "To [N]hi",
        ],
      ]) {
        const isText = !content.includes(" re ");
        // The same without tags, in which nothing is divided
        const [pdf, plain] = [content, content.replaceAll(/\/P <<.*?>> BDC/g, "/P BMC")].map(
          source => {
            const document = loadTagged(source);
            const [page] = document.pages;

            redact(page, isText ? findText(page, "Jo") : { x: 29, y: 40, width: 26, height: 20 }, {
              ...{ text: "[N]", fill: false },
            });

            return document;
          },
        );
        const placesIn = (document: PdfDocument) =>
          extractText(loadPdf(savePdf(document)).pages[0]).lines.map(({ text, box }) => [
            text,
            ...[box.x, box.y, box.width].map(value => value.toFixed(2)),
          ]);

        expect(readAloud(pdf)).toEqual([expected]);
        expect(placesIn(pdf)).toEqual(placesIn(plain));
      }
    });

    it("finds its place where an object was of which nothing is left", () => {
      const text = (content: string, x: number) => `BT /F 10 Tf ${x} 50 Td (${content}) Tj ET`;

      for (const forms of [{ X: text("Jo", 40) }, { X: "/Y Do", Y: text("Jo", 40) }] as Array<
        Record<string, string>
      >) {
        const pdf = loadTagged(`${PART} ${text("To ", 10)} /X Do ${text(", hi", 60)} EMC`, forms);

        redact(pdf, findText(pdf, "Jo"), { text: "[N]" });
        expect(readAloud(pdf)).toEqual(["To [N], hi"]);
      }
    });

    it("can be in an object that is there twice, once in each part", () => {
      const pdf = loadTagged(
        `${PART} /X Do EMC /P <</MCID 1>> BDC q 1 0 0 1 150 0 cm /X Do Q EMC`,
        { X: "BT /F 10 Tf 10 50 Td (To Jo, hi) Tj ET" },
      );

      redact(pdf, findText(pdf, "Jo"), { text: "[N]" });
      expect(readAloud(pdf)).toEqual(["To [N], hiTo [N], hi"]);
    });

    it("is behind letters that cut off what comes after them, with a warning", () => {
      const messages: string[] = [];
      const pdf = loadTagged(
        `${PART} BT /F 10 Tf 7 Tr 10 50 Td (To Jo, hi) Tj ET 0 0 200 100 re f EMC`,
        {},
        { onWarning: ({ message }: PdfError) => messages.push(message) },
      );

      redact(pdf, findText(pdf, "Jo"), { text: "[N]" });
      expect(readAloud(pdf)).toEqual(["To , hi[N]"]);
      expect(messages).toEqual(["Kradat cannot split a text that is used as a clip"]);
      expect(contentOf(pdf).match(/\bBT\b/g)).toHaveLength(2);
    });

    it("is not confused by damaged objects that end more than they begin", () => {
      const pdf = loadTagged(`${PART} /X Do EMC`, {
        X: "BT /F 10 Tf 10 50 Td (To Jo) Tj ET EMC BT /F 10 Tf 60 50 Td (and Jo, hi) Tj ET",
      });

      redact(pdf, findText(pdf, "Jo"), { text: "[N]" });
      expect(readAloud(pdf)).toEqual(["To [N]and [N], hi"]);
    });
  });

  it("changes nothing if there is an error in how it looks", () => {
    const onError = (error: PdfError) => {
      throw error;
    };

    for (const settings of [{}, { onError }]) {
      const { pdf, page } = write(["Dear Johnathan"], settings);
      const matches = findText(page, "Johnathan");

      savePdf(pdf);

      const before = contentOf(pdf);

      for (const options of [
        { text: "[ชื่อ]" },
        { text: "[Name]", color: "red" as "#f00" },
        { text: "[Name]", fontSize: -1 },
        { fill: "red" as "#f00" },
      ]) {
        expect(() => redact(pdf, matches, options)).toThrow();
        expect(contentOf(pdf)).toBe(before);
      }
    }
  });

  // Black on black
  it("has the usual look if the wanted one cannot be, in production", () => {
    const messages: string[] = [];
    const { pdf, page } = write(["Dear Johnathan"], {
      onError: ({ message }) => messages.push(message),
    });

    redact(page, findText(page, "Johnathan"), {
      ...{ text: "[Name]", fontSize: Number.NaN },
      color: "red" as "#f00",
    });
    expect(messages).toHaveLength(2);
    expect(labelsOf(pdf)[0].fontSize).toBeCloseTo(8.6, 1);
    expect(contentOf(pdf)).toContain("BT 1 1 1 rg");
  });
});

describe("Taking out what somebody marked", () => {
  /** A page of 200 × 100 points with two lines, and marks for the end of the first and the start of the second */
  const load = (entries: string, onWarning?: (error: PdfError) => void) =>
    loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Annots[5 0 R]/Resources<<${FONTS}>>>>`,
          4: streamSource(
            "BT /F 10 Tf 10 60 Td (Our new neighbors are called Jo) Tj 0 -15 Td (Li and come from the old town) Tj ET",
          ),
          5: `<</Type/Annot${entries.includes("/Subtype") ? "" : "/Subtype/Redact"}${entries}>>`,
          6: streamSource("0 0 9 9 re f", "/Type/XObject/Subtype/Form/BBox[0 0 9 9]"),
        },
      }),
      { onWarning },
    );
  // The corners as Acrobat has them: both ends of the top, and then of the bottom
  const QUADS =
    "/Rect[10 42 196 70]/QuadPoints[184 70 196 70 184 57 196 57 10 55 22 55 10 42 22 42]";

  // Everything in the box around both was taken out. The middle of that has nothing of them, so the mark stayed
  it("takes only the marked parts of lines, and the mark", () => {
    const pdf = load(QUADS);
    const [mark] = getAnnotations(pdf.pages[0]);

    expect(mark.quads.map(([{ x, y }]) => [x, y])).toEqual([
      [184, 30],
      [10, 45],
    ]);
    redact(
      pdf,
      getAnnotations(pdf.pages[0]).filter(({ type }) => type === "Redact"),
      { fill: false },
    );
    expect(extractText(pdf.pages[0]).text).toBe(
      "Our new neighbors are called\nand come from the old town",
    );
    expect(getAnnotations(pdf.pages[0])).toEqual([]);
  });

  it("takes the box of a mark that says nothing else", () => {
    const pdf = load("/Rect[184 57 196 70]");

    redact(pdf, getAnnotations(pdf.pages[0]), { fill: false });
    expect(extractText(pdf.pages[0]).text).toBe(
      "Our new neighbors are called\nLi and come from the old town",
    );
  });

  /** What is on the page after that: the texts with their sizes, and how it is drawn */
  const redacted = (entries: string, options: Parameters<typeof redact>[2] = {}) => {
    const messages: string[] = [];
    const pdf = load(`/Rect[70 57 196 70]${entries}`, ({ message }) => messages.push(message));

    redact(pdf, getAnnotations(pdf.pages[0]), options);

    const label = extractText(loadPdf(savePdf(pdf)).pages[0])
      .lines.flatMap(({ spans }) => spans)
      .find(({ text }) => !/^(?:Our new|Li and)/.test(text));

    return { label, messages, content: contentOf(pdf) };
  };
  const LOOK = "/OverlayText(Name)/IC[1 1 0]/DA(0 0 1 rg /HeBo 6 Tf)/Q 2";

  // It was black, with no text
  it("looks as the mark says", () => {
    const { label, messages, content } = redacted(LOOK);

    expect([label?.text, label?.fontSize]).toEqual(["Name", 6]);
    expect(label?.fontName).toBe("Helvetica-Bold");
    // At the right
    expect(label!.box.x + label!.box.width).toBeGreaterThan(194);
    expect(content).toContain("1 1 0 rg 70 30 m");
    expect(content).toContain("BT 0 0 1 rg");
    expect(messages).toEqual([]);
  });

  it("has nothing on it if the mark has no color and no text", () => {
    const { label, content } = redacted("");

    expect(label).toBeUndefined();
    expect(content).not.toContain(" rg ");
    // Only this type of mark is made for it
    expect(redacted("/Subtype/Highlight").content).toContain("0 0 0 rg 70 30 m");
  });

  it("looks as the caller says, if both do", () => {
    const { label, content } = redacted(LOOK, { text: "[N]", fontSize: 5, align: "left" });

    expect([label?.text, label?.fontSize]).toEqual(["[N]", 5]);
    expect(label!.box.x).toBeLessThan(72);
    expect(content).toContain("BT 0 0 1 rg");
    expect(redacted(LOOK, { text: false }).label).toBeUndefined();
    expect(redacted(LOOK, { text: "" }).label).toBeUndefined();

    // The color of its text is for its own color
    expect(redacted(LOOK, { fill: "#000" }).content).toContain("BT 1 1 1 rg");
    expect(redacted(LOOK, { fill: "#000", color: "#f00" }).content).toContain("BT 1 0 0 rg");
  });

  it("tells what a mark wants that it does not do", () => {
    const REPEATED = "The text of a mark should repeat until it fills the area";
    const DRAWN = "A mark has its own drawing for the area, which redact() does not use";

    expect(redacted(`${LOOK}/Repeat true`).messages).toEqual([REPEATED]);
    expect(redacted(`${LOOK}/Repeat true`, { text: "[N]" }).messages).toEqual([]);

    const { messages, content } = redacted("/RO 6 0 R");

    expect(messages).toEqual([DRAWN]);
    // Nobody would see that something is gone
    expect(content).toContain("0 0 0 rg 70 30 m");
    expect(redacted("/RO 6 0 R", { fill: "#fff" }).messages).toEqual([]);
  });
});
