import { bytesOf, makePdf, ONE_PAGE, readPngFile, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { deref, PdfStream, toDict } from "../syntax/values";
import type { Area } from "../text/page-text";
import { PdfDocument } from "./document";
import { pageContent } from "./page-content";

/** Everything in a file as text, also what is packed */
function everythingIn(pdf: PdfDocument): string {
  const { objects } = PdfDocument.load(pdf.save());

  return [
    textOf(pdf.save({ objectStreams: false })),
    ...[...objects.numbers()].map(number => {
      const value = objects.get(number);

      return value instanceof PdfStream ? textOf(decodeStream(value).data) : "";
    }),
  ].join("\n");
}

const FONTS =
  "/Font<</F<</Type/Font/Subtype/Type1/BaseFont/Courier>>/Wide<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>";

/** A page of 200 × 100 points. Letters of `/F` are 6 points wide at a size of 10 */
const load = (content: string, resources = "", more: Record<number, string> = {}) =>
  PdfDocument.load(
    makePdf({
      objects: {
        ...ONE_PAGE,
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<${FONTS}${resources}>>>>`,
        4: streamSource(content),
        ...more,
      },
    }),
  );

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

  pdf.pages[0].redact(area);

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

    page.redact(page.readText().find("Gone"));

    expect(page.readText().text).toBe("Above\nBelow");
  });

  it("takes several areas out, also what goes over two lines", () => {
    const pdf = load("BT /F 10 Tf 12 TL 20 70 Td (The number is) Tj T* (1234 and 5678) Tj ET");
    const [page] = pdf.pages;

    page.redact([...page.readText().find("is 1234"), ...page.readText().find("5678")]);

    expect(page.readText().text).toBe("The number\nand");
    expect(everythingIn(pdf)).not.toMatch(/1234|5678/);
  });

  it("takes signs along with their letter", () => {
    const pdf = PdfDocument.create();
    const page = pdf.addPage();
    const options = { size: 20, font: "Courier" } as const;

    page.drawText("ab", { x: 20, y: 20, ...options });
    pdf.save();
    // A sign has no width, and stands where its letter ends
    const signs = `/Font<</T<</Type/Font/Subtype/Type1/BaseFont/X/FirstChar 97/LastChar 99/Widths[600 0 600]
/Encoding<</Differences[97/uni0E01/uni0E35/uni0E02]>>>>>>`;
    const text = "BT /T 10 Tf 20 50 Td (abcb) Tj ET";
    const after = (area: Area) => {
      const thai = PdfDocument.load(
        makePdf({
          objects: {
            ...ONE_PAGE,
            3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<${signs}>>>>`,
            4: streamSource(text),
          },
        }),
      );

      thai.pages[0].redact(area);

      return thai.pages[0].readText().text;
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
    const pdf = PdfDocument.load(
      makePdf({
        objects: {
          ...ONE_PAGE,
          3: `<</Type/Page/Parent 2 0 R/MediaBox[100 100 300 200]/Rotate 90/UserUnit 2/Contents 4 0 R/Resources<<${FONTS}>>>>`,
          4: streamSource("BT /F 10 Tf 120 150 Td (One two three) Tj ET"),
        },
      }),
    );
    const [page] = pdf.pages;

    page.redact(page.readText().find("two"));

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
    const read = () => load("BT 20 50 Td (No font) Tj ET").pages[0].readText().text;

    expect(read()).toBe("");
    left("BT 20 50 Td (Secret) Tj ET", at(10, 40, 100, 20));
    expect(read()).toBe("");
  });

  it("finds letters whose font does not say how wide they are", () => {
    const font =
      "/Font<</N<</Type/Font/Subtype/Type1/BaseFont/X/FirstChar 65/LastChar 66/Widths[0 0]>>>>";
    const pdf = PdfDocument.load(
      makePdf({
        objects: {
          ...ONE_PAGE,
          3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<${font}>>>>`,
          4: streamSource("BT /N 10 Tf 20 50 Td (A) Tj 8 0 Td (B) Tj 50 0 Td (A) Tj ET"),
        },
      }),
    );

    pdf.pages[0].redact(at(20, 48, 14, 10));

    expect(contentOf(pdf)).toBe("BT /N 10 Tf 20 50 Td [0] TJ 8 0 Td [0] TJ 50 0 Td (A) Tj ET");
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

    pdf.pages[0].redact(area);

    expect(everythingIn(pdf)).not.toMatch(/42 42 5 5/);
    expect(everythingIn(pdf)).toMatch(/0 0 5 5 re/);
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
    readPngFile(pdf.pages[0].readImages()[0].toFile()!.data).rows.map(row => [...row]);
  // Its right half
  const half = at(30, 5, 30, 30);

  it("takes them out if all of them is there", () => {
    const pdf = load(DRAWN, NAMES, { 5: image("Secret!!") });

    pdf.pages[0].redact(at(5, 5, 50, 30));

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

    pdf.pages[0].redact(half);
    expect(pixelsOf(pdf)).toEqual([
      [a, b, 0, 0],
      [e, f, 0, 0],
    ]);

    // Only one, of which a part is in there
    const other = load(DRAWN, NAMES, { 5: image("abcdefgh") });

    other.pages[0].redact(at(22, 25, 3, 20));
    expect(pixelsOf(other)[0]).toEqual([a, 0, c, d]);
    expect(everythingIn(pdf)).not.toMatch(/Secret|abcd/);
  });

  it("knows pictures with few bits, and without colors", () => {
    const bits = load(DRAWN, NAMES, {
      5: image("\x5f\x5f", "/ColorSpace/DeviceGray/BitsPerComponent 1"),
    });
    const stencil = load(DRAWN, NAMES, { 5: image("\x00\x00", "/ImageMask true") });

    bits.pages[0].redact(half);
    stencil.pages[0].redact(half);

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

    pdf.pages[0].redact(half);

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

    fax.pages[0].redact(at(5, 5, 10, 30));
    inline.pages[0].redact(half);

    expect(contentOf(inline)).toMatch(/^q 40 0 0 20 10 10 cm \/\S+ Do Q 1 0 0 rg$/);
    expect(pixelsOf(fax)).toEqual([[0b01000111]]);
    expect(pixelsOf(inline)[0]).toEqual([0x61, 0x62, 0, 0]);
  });

  it("knows where they are if they are turned", () => {
    // Its first row goes up along the left side
    const pdf = load("q 0 40 -20 0 30 10 cm /X Do Q", NAMES, { 5: image("abcdefgh") });
    const [a, b, c, d, e, f, g, h] = bytesOf("abcdefgh");

    pdf.pages[0].redact(at(20, 5, 20, 14));
    expect(pixelsOf(pdf)).toEqual([
      [a, b, c, d],
      [0, f, g, h],
    ]);
    expect(e).toBeDefined();
  });

  it("changes nothing if it cannot take a part out", () => {
    const pdf = load(`BT /F 10 Tf 40 20 Td (Secret) Tj ET ${DRAWN}`, NAMES, {
      5: image("....", "/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/JPXDecode"),
    });
    const [page] = pdf.pages;
    const before = contentOf(pdf);

    page.annotations.addNote({ x: 40, y: 80, contents: "Note" });
    expect(code(() => page.redact(half))).toBe("unsupported");
    expect(contentOf(pdf)).toBe(before);
    expect([...page.annotations]).toHaveLength(1);
    expect(pdf.canSaveIncrementally).toBe(true);

    // But all of it can go
    page.redact(at(5, 5, 60, 30));
    expect(page.readImages()).toHaveLength(0);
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

    page.redact(at(44, 15, 30, 20));

    expect(page.readText().text).toBe("One two\nOne");
  });

  it("does not leave the original in the resources of other pages", () => {
    const shared = `<<${FONTS}/XObject<</X 5 0 R/Y 6 0 R>>>>`;
    const page = (contents: number) =>
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents ${contents} 0 R>>`;
    const pdf = PdfDocument.load(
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

    pdf.pages[0].redact(at(0, 0, 200, 100));

    expect(everythingIn(pdf)).not.toContain("Secret");
    expect(PdfDocument.load(pdf.save()).pages[1].readText().text).toBe("Shown");
  });

  it("does not leave it in the resources of objects, and not in copies of a page", () => {
    const shared = "/Resources<</XObject<</X 5 0 R/Y 6 0 R>>>>";
    const pdf = load("/X Do q 1 0 0 1 0 50 cm /Y Do Q", "/XObject<</X 5 0 R/Y 6 0 R>>", {
      5: form("BT /F 10 Tf 20 20 Td (Secret) Tj ET", `/Resources<<${FONTS}>>`),
      6: form("0 0 5 5 re f", shared),
    });

    pdf.pages[0].redact(at(10, 10, 100, 30));

    const copy = PdfDocument.create();

    copy.addPagesFrom(pdf);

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

    pdf.pages[0].redact(at(10, 10, 60, 30));

    const file = everythingIn(pdf);

    expect(file).not.toContain("Secret");

    // Everything that is still used is there
    for (const part of ["0 0 1 1 re", "0 0 2 2 re", "0 0 3 3 re", "0 0 200 100 re"]) {
      expect(file).toContain(part);
    }

    const { DR } = Object.fromEntries(
      PdfDocument.load(pdf.save()).catalog.dict("AcroForm")?.entries() ?? [],
    );

    expect(toDict(DR)?.dict("Font")?.keys()).toEqual(["T"]);
  });

  it("looks into the shapes that make other things transparent", () => {
    const pdf = load("/S gs 0 0 200 100 re f", "/ExtGState<</S<</SMask<</S/Alpha/G 5 0 R>>>>>>", {
      5: form("BT /F 10 Tf 20 20 Td (Secret) Tj ET 0 0 5 5 re f", `/Resources<<${FONTS}>>`),
    });

    pdf.pages[0].redact(at(10, 10, 100, 30));

    expect(everythingIn(pdf)).not.toContain("Secret");
    expect(everythingIn(pdf)).toContain("0 0 5 5 re");
  });
});

describe("What belongs to the text of a page", () => {
  const SIZE = { width: 200, height: 100 };
  const PLACE = { x: 10, y: 20, width: 60, height: 20 };

  it("goes with it: comments, links and form fields", () => {
    const pdf = PdfDocument.create();
    const page = pdf.addPage({ size: SIZE });
    const other = pdf.addPage({ size: SIZE });

    page.annotations.addNote({ x: 20, y: 25, contents: "Secret" });
    page.annotations.addNote({ x: 120, y: 25, contents: "Shown" });
    page.drawText("Mail", { x: 15, y: 25 });
    page.annotations.addLink(
      { x: 15, y: 25, width: 20, height: 10 },
      { url: "mailto:secret@example.com" },
    );
    pdf.form.addTextField("secret", { page, ...PLACE, value: "Secret" });
    pdf.form.addTextField("shown", { page, ...PLACE, y: 60, value: "Shown" });
    other.drawText("Shown", { x: 10, y: 10 });

    page.redact(PLACE);

    const saved = PdfDocument.load(pdf.save());

    expect(everythingIn(pdf)).not.toMatch(/secret/i);
    expect([...saved.pages[0].annotations].map(({ contents }) => contents)).toEqual(["Shown"]);
    expect(saved.form.values).toEqual({ shown: "Shown" });
  });

  it("goes with it: tags that say it in other words", () => {
    const pdf = PdfDocument.create({ tagged: true });
    const page = pdf.addPage({ size: SIZE });

    page.drawText("Secret", { x: 10, y: 20, tag: "P", alt: "Secret" });
    page.drawText("Shown", { x: 10, y: 60, tag: "P", alt: "Shown" });
    page.redact(PLACE);
    pdf.save();
    expect(everythingIn(pdf)).not.toContain("Secret");

    // The text is gone with its element. What is left of it must not look like a text without a tag
    expect(contentOf(pdf)).toMatch(/\/Artifact BMC q BT [^()<>]* TJ ET Q EMC \/P <<\/MCID 1>> BDC/);
    expect(PdfDocument.load(pdf.save()).pages[0].readText().text).toBe("Shown");
  });

  // The words stayed in the list of the other page
  it("goes with it: words in a list that other pages have, too", () => {
    const pdf = load("/Span/W BDC BT /F 10 Tf 20 50 Td (One) Tj ET EMC", "", {
      2: `<</Type/Pages/Kids[3 0 R 5 0 R]/Count 2/Resources<<${FONTS}/Properties<</W<</ActualText(Secret)>>>>>>>>`,
      3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R>>",
      5: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 6 0 R>>",
      6: streamSource("0 0 5 5 re f"),
    });

    pdf.pages[0].redact(at(10, 40, 100, 20));

    expect(everythingIn(pdf)).not.toContain("Secret");
  });

  it("goes with it: words at points, which nobody knows the place of", () => {
    const content =
      "/Span<</ActualText(Secret)>> DP /Point<</N 1>> DP BT /F 10 Tf 20 50 Td (One) Tj ET";

    expect(left(content, at(10, 40, 100, 20))).toMatch(/^\/Span MP \/Point<<\/N 1>> DP BT/);
  });

  it("goes with it: copies of the page that programs keep", () => {
    const pdf = load("BT /F 10 Tf 20 50 Td (Secret) Tj ET", "", {
      3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<${FONTS}>>/Thumb 5 0 R/PieceInfo<</App<</Private 6 0 R>>>>/Metadata 7 0 R>>`,
      5: streamSource("Secret!!", "/Width 4/Height 2/ColorSpace/DeviceGray/BitsPerComponent 8"),
      6: streamSource("Secret"),
      7: streamSource("Secret"),
    });

    pdf.pages[0].redact(at(10, 40, 100, 20));

    expect(everythingIn(pdf)).not.toContain("Secret");
  });
});

describe("Pages with parts that are taken out", () => {
  const TEXT = "BT /F 10 Tf 20 50 Td (One two) Tj ET";

  it("have a color in their place", () => {
    const pdf = load(TEXT);
    const [page] = pdf.pages;

    page.redact(at(20, 40, 18, 20));
    page.redact(at(44, 40, 18, 20), { fill: "#ff0000" });
    pdf.save();

    expect(contentOf(pdf)).toContain("0 0 0 rg 20 40 m 38 40 l 38 60 l 20 60 l h f");
    expect(contentOf(pdf)).toContain("1 0 0 rg 44 40 m 62 40 l 62 60 l 44 60 l h f");
    expect(page.readText().text).toBe("");
  });

  it("have to be written anew", () => {
    const pdf = load(TEXT);

    expect(pdf.canSaveIncrementally).toBe(true);
    pdf.pages[0].redact([]);
    expect(pdf.canSaveIncrementally).toBe(true);
    pdf.pages[0].redact(at(20, 40, 18, 20));
    expect(pdf.canSaveIncrementally).toBe(false);
    expect(() => pdf.save({ incremental: true })).toThrow("has to be written anew");
    expect(everythingIn(pdf)).not.toContain("One");
  });

  it("can have more drawn on them, before and after it", () => {
    const pdf = PdfDocument.create();
    const page = pdf.addPage({ size: { width: 200, height: 100 } });

    page.drawText("Secret", { x: 10, y: 20 });
    page.redact({ x: 0, y: 10, width: 100, height: 40 });
    page.drawText("Public", { x: 10, y: 20 });

    expect(PdfDocument.load(pdf.save()).pages[0].readText().text).toBe("Public");
    expect(everythingIn(pdf)).not.toContain("Secret");
  });
});
