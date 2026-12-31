import { makeJpeg, makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addNote } from "../annotations/add-comments";
import { getAnnotations } from "../annotations/annotation";
import { addTextField } from "../forms/add-field";
import { getFormValues } from "../forms/fill-form";
import { drawGroup } from "../graphics/draw-group";
import { drawImage, drawStamp } from "../graphics/draw-image";
import { drawText } from "../graphics/draw-text";
import { extractImages } from "../graphics/page-image";
import { createStamp } from "../graphics/stamp";
import { decodeStream } from "../syntax/filters";
import { deref, PdfDict, PdfRef, PdfStream, PdfString, type PdfValue } from "../syntax/values";
import { extractText, findText } from "../text/extract-text";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { drawPage } from "./draw-page";
import { flattenLayers } from "./flatten-layers";
import { addLayer, getLayer, getLayers, updateLayer } from "./layers";
import { loadPdf } from "./load";
import { extractPages } from "./merge";
import { pageContent } from "./page-content";
import { addPage } from "./pages";
import { savePdf } from "./save";

const SIZE = { width: 200, height: 100 };
const AT = { x: 10, y: 20 };
const IMAGE = makeJpeg({ width: 30, height: 20, components: 3 });

/** Everything in a file as text, also what is packed */
function everythingIn(pdf: PdfDocument): string {
  const { objects } = loadPdf(savePdf(pdf));

  return [
    textOf(savePdf(pdf, { objectStreams: false })),
    ...[...objects.numbers()].map(number => {
      const value = objects.get(number);

      return value instanceof PdfStream ? textOf(decodeStream(value).data) : "";
    }),
  ].join("\n");
}

const FONT = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>";

/** A page with a layer that is shown, `/On`, and one that is hidden, `/Off` */
const load = (content: string, more: Record<number, string> = {}, resources = "") =>
  loadPdf(
    makePdf({
      objects: {
        ...ONE_PAGE,
        1: "<</Type/Catalog/Pages 2 0 R/OCProperties<</OCGs[5 0 R 6 0 R]/D<</OFF[6 0 R]>>>>>>",
        2: `<</Type/Pages/Kids[3 0 R]/Count 1/Resources<</Font<</F ${FONT}/G<</Type/Font/Subtype/Type1/BaseFont/Courier>>>>/Properties<</On 5 0 R/Off 6 0 R/Rule 7 0 R>>${resources}>>>>`,
        3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R>>",
        4: streamSource(content),
        5: "<</Type/OCG/Name(Shown)>>",
        6: "<</Type/OCG/Name(Hidden)>>",
        7: "<</Type/OCMD/VE[/Not 5 0 R]>>",
        ...more,
      },
    }),
  );

/** What is left of the content of a page, with single spaces */
function flattened(content: string): string {
  const pdf = load(content);

  flattenLayers(pdf);

  return textOf(pageContent(pdf.pages[0].dict)).replace(/\s+/g, " ").trim();
}

describe("Flattening layers", () => {
  it("keeps what they show, and removes what they hide", () => {
    expect(flattened("/OC/On BDC 0 0 9 9 re f EMC /OC/Off BDC 1 1 8 8 re f EMC 2 w")).toBe(
      "0 0 9 9 re f 2 w",
    );
    // Images, shadings and other marks
    expect(
      flattened(
        "/OC/Off BDC /X Do /S sh /P MP /P BMC 0 0 m 5 5 l S EMC BI /W 1 /H 1 /BPC 8 /CS /G ID x EI EMC f",
      ),
    ).toBe("f");
    expect(flattened("/OC/Rule BDC 1 1 8 8 re f EMC f")).toBe("f");
    expect(flattened("/OC/Off BDC /OC/On BDC 1 1 8 8 re f EMC 0 0 5 5 re f EMC f")).toBe("f");
  });

  it("keeps marks that are not for layers", () => {
    expect(flattened("/OC/On BDC /P <</MCID 0>> BDC f EMC /OC BMC f EMC EMC")).toBe(
      "/P <</MCID 0>> BDC f EMC /OC BMC f EMC",
    );
  });

  it("keeps what hidden content sets for what comes after it", () => {
    expect(flattened("/OC/Off BDC 1 0 0 rg 2 0 0 2 0 0 cm 0 0 9 9 re f EMC 0 0 1 1 re f")).toBe(
      "1 0 0 rg 2 0 0 2 0 0 cm 0 0 1 1 re f",
    );
    // A path that cuts off all others
    expect(flattened("/OC/Off BDC 0 0 9 9 re W f 1 1 1 1 re f EMC 0 0 5 5 re f")).toBe(
      "0 0 9 9 re W n 0 0 5 5 re f",
    );
    // But not if it is brought back anyway
    expect(flattened("q /OC/Off BDC q 1 0 0 rg 0 0 9 9 re W f Q EMC 0 0 5 5 re f Q")).toBe(
      "q 0 0 5 5 re f Q",
    );
  });

  it("keeps fonts and colors of hidden texts, but not where they were", () => {
    expect(
      flattened(
        "/OC/Off BDC BT 1 0 0 rg /F 9 Tf 5 5 Td (Secret) Tj 0 -9 TD (more) ' 1 2 (x) \" ET EMC BT (Shown) Tj ET",
      ),
    ).toBe("1 0 0 rg 9 TL 1 Tw 2 Tc BT /F 9 Tf (Shown) Tj ET");
  });

  // They stayed in the file, with their drawings and letters, although something else took their place
  it("keeps fonts, patterns and masks of hidden content only if something visible needs them", () => {
    const secret =
      "/Subtype/Form/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 9 9]/XStep 9/YStep 9";
    const flattenWith = (content: string) => {
      const pdf = load(`${content} /OC/Off BDC EMC`, {
        3:
          "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Properties<</Off 6 0 R>>" +
          `/Font<</F ${FONT}/G ${FONT}>>/Pattern<</P 8 0 R>>/XObject<</X 9 0 R>>/ExtGState<</Clear<</SMask/None>>/Light<</ca 0.5>>` +
          "/Font<</Font[10 0 R 4]>>/Mask<</Type/ExtGState/SMask<</S/Alpha/G 8 0 R>>>>/Both<</ca 0.5/SMask<</S/Alpha/G 8 0 R>>>>>>>>>>",
        8: streamSource("(Secret) Tj", secret),
        9: streamSource("f", "/Subtype/Form/BBox[0 0 9 9]"),
        10: FONT,
      });

      flattenLayers(pdf);
      expect(everythingIn(pdf).includes("Secret")).toBe(
        /\/P |\/Mask|\/Both/.test(textOf(pageContent(pdf.pages[0].dict))),
      );

      return textOf(pageContent(pdf.pages[0].dict)).replace(/\s+/g, " ").trim();
    };
    const table = {
      // Something else takes their place, or nothing is left that they are for
      "q /OC/Off BDC /Pattern cs /P scn /Mask gs 0 0 9 9 re f EMC Q 0 0 5 5 re f":
        "q /Pattern cs Q 0 0 5 5 re f",
      "/OC/Off BDC /Pattern cs /P scn f /Pattern CS /P SCN S EMC 1 g 1 G f":
        "/Pattern cs /Pattern CS 1 g 1 G f",
      "/OC/Off BDC /Mask gs f /Light gs EMC /Clear gs f": "/Light gs /Clear gs f",
      "/OC/Off BDC /Mask gs f EMC 0 0 9 9 re W n": "0 0 9 9 re W n",
      "/OC/Off BDC BT /G 9 Tf (b) Tj ET EMC f BT /F 5 Tf (a) Tj ET": "f BT /F 5 Tf (a) Tj ET",
      "/OC/Off BDC BT /G 9 Tf (b) Tj ET EMC /Font gs BT (a) Tj ET": "/Font gs BT (a) Tj ET",
      "/OC/Off BDC BT /G 9 Tf (b) Tj /Font gs ET EMC BT (a) Tj ET": "/Font gs BT (a) Tj ET",
      // The way along the line is as long in the font that stays
      "BT /F 5 Tf (a) Tj /OC/Off BDC /G 9 Tf (b) Tj /G 10 Tf (b) Tj EMC /F 5 Tf (c) Tj ET":
        "BT /F 5 Tf (a) Tj [-1000.8] TJ [-1112] TJ /F 5 Tf (c) Tj ET",
      // Something visible draws with them
      "/OC/Off BDC /Pattern cs /P scn f EMC 0 0 5 5 re f 0 0 6 6 re f":
        "/Pattern cs /P scn 0 0 5 5 re f 0 0 6 6 re f",
      "/OC/Off BDC /Pattern CS /P SCN f EMC q S Q S": "/Pattern CS q /P SCN S Q /P SCN S",
      "/OC/Off BDC /Mask gs f EMC /Light gs f": "/Mask gs /Light gs f",
      "/OC/Off BDC /Both gs f EMC /Clear gs f": "/Both gs /Clear gs f",
      "/OC/Off BDC /Pattern cs /P scn BT /G 9 Tf ET EMC /X Do": "/Pattern cs /P scn /G 9 Tf /X Do",
      "/OC/Off BDC BT /G 9 Tf (b) Tj ET BT (b) Tj ET EMC BT (a) Tj ET": "BT /G 9 Tf (a) Tj ET",
      "BT /OC/Off BDC /G 10 Tf (b) Tj EMC (a) Tj ET": "BT /G 10 Tf [-556] TJ (a) Tj ET",
      "/OC/Off BDC BT /G 9 Tf (b) Tj /F 5 Tf (b) Tj ET EMC BT /OC/Off BDC (b) Tj EMC (a) Tj ET":
        "BT /F 5 Tf [-556] TJ (a) Tj ET",
      "/OC/Off BDC /Both gs /Light gs f EMC f": "/Both gs /Light gs f",
      // Damaged files can have one of these too many
      "/OC/Off BDC /Pattern cs /P scn EMC Q f": "/Pattern cs Q /P scn f",
    };

    for (const [content, result] of Object.entries(table)) {
      expect(flattenWith(content)).toBe(result);
    }
  });

  it("leaves texts where they are", () => {
    const pdf = load(
      'BT /F 10 Tf 20 50 Td 3 1 (One) " /OC/Off BDC (Secret) Tj [(more)-500(text)]TJ EMC (Two) Tj ' +
        "/OC/Off BDC 12 TL (a) ' 3 0.5 (b c) \" EMC (Three) Tj ET",
    );
    const words = ["One", "Two", "Three"];
    const placesOf = () => words.map(word => findText(pdf.pages[0], word)[0].box);
    const before = placesOf();

    flattenLayers(pdf);

    const after = placesOf();

    for (const [i, { x, y, width }] of before.entries()) {
      expect(after[i].x).toBeCloseTo(x, 2);
      expect(after[i].y).toBeCloseTo(y, 2);
      expect(after[i].width).toBeCloseTo(width, 2);
    }

    expect(textOf(pageContent(pdf.pages[0].dict))).not.toContain("Secret");
  });

  it("leaves nothing of the hidden ones in the file", () => {
    const pdf = createPdf({ tagged: true });
    const [page, other] = [addPage(pdf, { size: SIZE }), addPage(pdf, { size: SIZE })];
    const shown = addLayer(pdf, "Shown");
    const hidden = addLayer(pdf, "Hidden", { visible: false });

    drawText(page, { text: "Before", ...AT });
    drawGroup(page, { layer: hidden }, group => {
      drawText(group, { text: "Secret", ...AT }, { tag: "H1" });
      drawImage(group, { image: IMAGE, ...AT }, { alt: "Secret picture" });
      drawGroup(group, { opacity: 0.5 }, inner =>
        drawText(inner, { text: "Secret inside", ...AT }),
      );
    });
    drawGroup(page, { layer: shown }, group => drawText(group, { text: "Shown", ...AT }));
    drawPage(other, { page, x: 0, y: 0 }, { width: 100 });

    const text = extractText(page).text;

    flattenLayers(pdf);

    const file = everythingIn(pdf);

    expect(extractText(page).text).toBe(text);
    expect(file).not.toMatch(/Secret|Hidden|OCG|DCTDecode/);
    expect(file).toContain("Shown");
    expect(getLayers(pdf).length).toBe(0);
    expect(pdf.catalog.has("OCProperties")).toBe(false);
  });

  it("removes resources also from pages that share them", () => {
    const pdf = load(
      "/OC/Off BDC /X Do /G 9 Tf EMC /F 9 Tf",
      {
        8: streamSource("Secret", "/Type/XObject/Subtype/Image/Width 2/Height 1"),
        9: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>",
      },
      "/XObject<</X 8 0 R>>",
    );

    addPage(pdf);
    flattenLayers(pdf);

    const { pages } = loadPdf(savePdf(pdf));

    expect(everythingIn(pdf)).not.toContain("Secret");
    expect(pages[0].dict.dict("Resources")?.dict("Font")?.keys()).toEqual(["F"]);
    expect(pages[0].dict.dict("Resources")?.has("XObject")).toBe(false);
  });

  // Lists of resources can have more than what is drawn with them. Everything of that stayed in the file
  it("removes what they hide from the lists of others that do not draw it", () => {
    const lists =
      "/XObject<</X 8 0 R/Y 13 0 R/Z 14 0 R>>/Pattern<</P 9 0 R>>/ExtGState<</S 10 0 R>>/Properties<</W 11 0 R>>";
    const secret = (entries: string) =>
      streamSource("BT /F 9 Tf (Secret) Tj ET", `${entries}/Resources<</Font<</F ${FONT}>>>>`);
    const pdf = loadPdf(
      makePdf({
        objects: {
          1: `<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[]/DR<<${lists}>>>>/OCProperties<</OCGs[6 0 R]/D<</OFF[6 0 R]>>>>>>`,
          2: "<</Type/Pages/Kids[3 0 R 5 0 R]/Count 2>>",
          3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<${lists.replace("/W", "/Off 6 0 R/W")}>>>>`,
          4: streamSource(
            "/OC/Off BDC q /X Do /S gs /Pattern cs /P scn /Span/W BDC 0 0 9 9 re f EMC Q EMC /Z Do",
          ),
          5: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 7 0 R/Resources<<${lists}>>>>`,
          6: "<</Type/OCG/Name(Hidden)>>",
          7: streamSource("0 0 5 5 re f"),
          8: streamSource(
            "/Y Do",
            "/Subtype/Form/BBox[0 0 200 100]/Resources<</XObject<</Y 13 0 R>>>>",
          ),
          9: secret("/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 9 9]/XStep 9/YStep 9"),
          10: "<</SMask<</S/Alpha/G 12 0 R>>>>",
          11: "<</ActualText(Secret)>>",
          12: secret("/Type/XObject/Subtype/Form/BBox[0 0 200 100]"),
          // Only another object draws it, and only its own layer hides it
          13: secret("/Type/XObject/Subtype/Form/BBox[0 0 200 100]"),
          14: streamSource("Secret", "/Subtype/Image/Width 2/Height 3/OC 6 0 R"),
        },
      }),
    );

    flattenLayers(pdf);

    expect(everythingIn(pdf)).not.toContain("Secret");
    expect(everythingIn(pdf)).toContain("0 0 5 5 re f");
  });

  it("goes into objects, which can be in layers themselves", () => {
    const pdf = load(
      "/A Do /B Do /I Do",
      {
        8: streamSource(
          "/OC/Off BDC (Secret) Tj EMC /C Do",
          "/Type/XObject/Subtype/Form/BBox[0 0 9 9]/OC 5 0 R",
        ),
        9: streamSource("(Secret)", "/Type/XObject/Subtype/Form/BBox[0 0 9 9]/OC 7 0 R"),
        // Both draw themselves, too
        10: streamSource(
          "/A Do /C Do /OC/L BDC 0 0 1 1 re f EMC",
          "/Type/XObject/Subtype/Form/BBox[0 0 9 9]/Resources<</XObject<</A 8 0 R/C 10 0 R>>/Properties<</L 6 0 R>>>>",
        ),
        11: streamSource("Secret", "/Type/XObject/Subtype/Image/Width 2/Height 1/OC 6 0 R"),
      },
      "/XObject<</A 8 0 R/B 9 0 R/C 10 0 R/I 11 0 R>>",
    );

    flattenLayers(pdf);

    const [page] = loadPdf(savePdf(pdf)).pages;
    const objects = page.dict.dict("Resources")!.dict("XObject")!;

    expect(textOf(pageContent(page.dict)).trim()).toBe("/A Do");
    expect(objects.keys()).toEqual(["A", "C"]);
    expect(textOf(decodeStream(objects.stream("A")!).data).trim()).toBe("/C Do");
    expect(textOf(decodeStream(objects.stream("C")!).data).trim()).toBe("/A Do /C Do");
    expect(everythingIn(pdf)).not.toMatch(/Secret|\/OC/);
  });

  // Chrome takes the names of layers from the page then. What they hide was still in the file
  it("goes into objects and glyphs whose own list of resources has no layers", () => {
    const own = "/Resources<</ProcSet[/PDF]>>";
    const pdf = load(
      "/A Do BT /T 9 Tf (a) Tj ET",
      {
        8: streamSource(
          "/OC/Off BDC 1 1 1 1 re f EMC 5 5 5 5 re f",
          `/Subtype/Form/BBox[0 0 9 9]${own}`,
        ),
        9: `<</Type/Font/Subtype/Type3/CharProcs<</a 10 0 R>>${own}>>`,
        10: streamSource("9 0 d0 /OC/Off BDC 1 1 1 1 re f EMC 6 6 6 6 re f"),
      },
      "/XObject<</A 8 0 R>>",
    );

    pdf.pages[0].dict.dict("Parent")!.dict("Resources")!.dict("Font")!.set("T", pdf.objects.ref(9));
    flattenLayers(pdf);

    const file = everythingIn(pdf);

    expect(file).not.toContain("1 1 1 1 re");
    expect(file).toContain("5 5 5 5 re");
    expect(file).toContain("6 6 6 6 re");
  });

  it("removes comments and fields that are hidden", () => {
    const pdf = createPdf({ tagged: true });
    const page = addPage(pdf, { size: SIZE });
    const shown = addLayer(pdf, "Shown");
    const hidden = addLayer(pdf, "Hidden", { visible: false });
    const place = { page, ...AT, width: 50, height: 20 };

    addNote(page, { ...AT, contents: "Secret" }).dict.set("OC", hidden.ref);
    addNote(page, { ...AT, contents: "Shown" }).dict.set("OC", shown.ref);
    addTextField(pdf, { name: "secret", ...place }, { label: "Secret", value: "Secret" });
    addTextField(pdf, { name: "shown", ...place }, { label: "Shown", value: "Shown" });

    for (const annotation of page.dict.array("Annots") ?? []) {
      const dict = (annotation as { value?: unknown }).value;

      if (dict instanceof PdfDict && dict.text("T") === "secret") {
        dict.set("OC", hidden.ref);
      }
    }

    flattenLayers(pdf);

    const saved = loadPdf(savePdf(pdf));
    const { dict } = saved.pages[0];

    expect(everythingIn(pdf)).not.toMatch(/secret|\/OC/i);
    expect(getAnnotations(saved.pages[0]).map(({ contents }) => contents)).toEqual(["Shown"]);
    expect(getFormValues(saved)).toEqual({ shown: "Shown" });
    expect(dict.array("Annots")).toHaveLength(2);
  });

  it("lets more be drawn after it", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: SIZE });
    const layer = addLayer(pdf, "Hidden", { visible: false });

    drawText(page, { text: "One", ...AT });
    drawGroup(page, { layer }, group => drawText(group, { text: "Secret", ...AT }));
    flattenLayers(pdf);
    drawText(page, { text: "Two", x: 10, y: 60 });

    const saved = loadPdf(savePdf(pdf));

    expect(extractText(saved.pages[0]).text).toBe("One\nTwo");
    // Without layers there is nothing to do
    flattenLayers(saved);
    expect(saved.canSaveIncrementally).toBe(true);
  });

  it("does not leave the original in the file", () => {
    const pdf = load("/OC/Off BDC (Secret) Tj EMC");

    expect(pdf.canSaveIncrementally).toBe(true);
    flattenLayers(pdf);
    expect(pdf.canSaveIncrementally).toBe(false);
    expect(() => savePdf(pdf, { incremental: true })).toThrow("as a new file");
    expect(textOf(savePdf(pdf, { objectStreams: false }))).not.toContain("Secret");
  });

  // It had what it drew before still in mind, and the next drawing on it, or of it, wrote all of that again
  it("does not bring back what stamps had", () => {
    for (const isDrawn of [true, false]) {
      const pdf = createPdf();
      const page = addPage(pdf, { size: SIZE });
      const layer = addLayer(pdf, "Hidden", { visible: false });
      const stamp = createStamp(pdf, SIZE);

      drawGroup(stamp, { layer }, group => drawText(group, { text: "Secret", x: 0, y: 0 }));
      drawText(stamp, { text: "Open", x: 0, y: 40 });

      if (isDrawn) {
        drawStamp(page, { stamp, x: 0, y: 0 });
      }

      flattenLayers(pdf);
      drawText(stamp, { text: "Later", x: 0, y: 60 });

      if (!isDrawn) {
        drawStamp(page, { stamp, x: 0, y: 0 });
      }

      expect(extractText(loadPdf(savePdf(pdf)).pages[0]).text).toBe("Open\nLater");
      expect(everythingIn(pdf)).not.toMatch(/Secret|OCG/);
    }
  });

  // Illustrator, InDesign and others keep their original in it, with all layers. A quarter of real files had that
  it("removes small pictures of pages, and what other programs keep for themselves", () => {
    const pieces = "/PieceInfo<</Illustrator<</Private 9 0 R>>>>";
    const pdf = load(
      "/A Do",
      {
        1: `<</Type/Catalog/Pages 2 0 R/Metadata 11 0 R${pieces}/OCProperties<</OCGs[5 0 R 6 0 R]/D<</OFF[6 0 R]>>>>>>`,
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Thumb 10 0 R${pieces}>>`,
        8: streamSource("/OC/Off BDC f EMC S", `/Type/XObject/Subtype/Form/BBox[0 0 9 9]${pieces}`),
        9: streamSource("Secret original"),
        10: streamSource("Secret picture", "/Width 1/Height 14/BitsPerComponent 8"),
        11: streamSource(
          '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
            '<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><xmp:CreatorTool>Tool</xmp:CreatorTool>' +
            "<xmp:Thumbnails><rdf:Alt><rdf:li>Secret in the metadata</rdf:li></rdf:Alt></xmp:Thumbnails>" +
            "</rdf:Description></rdf:RDF></x:xmpmeta>",
        ),
      },
      "/XObject<</A 8 0 R>>",
    );

    for (const secret of ["Secret original", "Secret picture", "Secret in the metadata"]) {
      expect(everythingIn(pdf)).toContain(secret);
    }

    flattenLayers(pdf);
    expect(everythingIn(pdf)).not.toMatch(/Secret|PieceInfo|Thumb/);
    expect(everythingIn(pdf)).toContain("Tool");
  });

  // Only its layer was removed, and then everyone could see it
  it("removes the look of a comment if that is hidden itself", () => {
    const pdf = load("0 0 9 9 re f", {
      // Its list has the picture as well, but nothing draws it
      3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Annots[8 0 R]/Resources<</XObject<</I 11 0 R>>>>>>",
      8: "<</Type/Annot/Subtype/Stamp/Rect[0 0 9 9]/AP<</N 9 0 R/D<</A 9 0 R/B 10 0 R>>>>>>",
      // Damaged files do not say what these are
      9: streamSource(
        "(Secret) Tj /I Do",
        "/BBox[0 0 9 9]/OC 6 0 R/Resources<</XObject<</I 11 0 R>>>>",
      ),
      10: streamSource("(Open) Tj", "/BBox[0 0 9 9]/OC 5 0 R"),
      11: streamSource("Secret", "/Subtype/Image/Width 2/Height 3"),
    });

    flattenLayers(pdf);

    const [annotation] = getAnnotations(loadPdf(savePdf(pdf)).pages[0]);
    const looks = annotation.dict.dict("AP");

    expect(decodeStream(looks!.stream("N")!).data).toHaveLength(0);
    expect(textOf(decodeStream(looks!.dict("D")!.stream("B")!).data)).toContain("Open");
    expect(everythingIn(pdf)).not.toMatch(/Secret|\/OC/);
  });

  it("removes the answers to a hidden comment", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: SIZE });
    const layer = addLayer(pdf, "Hidden", { visible: false });
    const note = addNote(page, { ...AT, contents: "Secret" });

    note.dict.set("OC", layer.ref);
    addNote(page, { ...AT, contents: "Not that secret" }).dict.set("IRT", note.dict);
    addNote(page, { ...AT, contents: "Another one" });
    flattenLayers(pdf);

    expect(getAnnotations(page).map(({ contents }) => contents)).toEqual(["Another one"]);
    expect(everythingIn(pdf)).not.toMatch(/secret/i);
  });

  // Everyone could see it, because there was no such layer in the file
  it("lets nobody draw on layers that are gone", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: SIZE });
    const layer = addLayer(pdf, "Hidden", { visible: false });

    flattenLayers(pdf);
    expect(() =>
      drawGroup(page, { layer }, group => drawText(group, { text: "Secret", ...AT })),
    ).toThrow("was removed from the document");

    for (const key of ["visible", "print", "locked"] as const) {
      expect(() => updateLayer(layer, { [key]: true })).toThrow("was removed from the document");
    }

    expect(everythingIn(pdf)).not.toMatch(/OC|BDC|Secret/);
  });

  it("goes on without what is drawn on layers that are gone, as people use it", () => {
    const messages: string[] = [];
    const pdf = createPdf({ onError: ({ message }) => messages.push(message) });
    const page = addPage(pdf, { size: SIZE });
    const [gone, other] = [addLayer(pdf, "Gone", { visible: false }), addLayer(pdf, "Other")];
    const drawGone = () =>
      drawGroup(page, { layer: gone }, group => drawText(group, { text: "Secret", ...AT }));

    flattenLayers(pdf, { layers: [gone] });
    drawGone();
    drawText(page, { text: "Open", ...AT });
    updateLayer(gone, { visible: true });
    updateLayer(gone, { print: true });
    updateLayer(gone, { locked: true });
    expect(messages).toEqual(Array(4).fill("The layer was removed from the document"));

    // The others are flattened anyway
    flattenLayers(pdf, { layers: [gone, other] });
    expect(messages).toHaveLength(5);
    expect(getLayers(pdf).length).toBe(0);
    expect(extractText(loadPdf(savePdf(pdf)).pages[0]).text).toBe("Open");
    expect(everythingIn(pdf)).not.toMatch(/OC|BDC|Secret|Gone/);
  });

  // The list of resources of the other page became a new one, but the page went on with the old one
  it("lets more be drawn on pages that have the same picture", () => {
    const pdf = createPdf();
    const [first, second] = [addPage(pdf, { size: SIZE }), addPage(pdf, { size: SIZE })];
    const layer = addLayer(pdf, "Hidden", { visible: false });

    const stamp = createStamp(pdf, SIZE);

    drawGroup(first, { layer }, group => drawImage(group, { image: IMAGE, ...AT }));
    drawImage(second, { image: IMAGE, ...AT });
    drawImage(stamp, { image: IMAGE, ...AT });
    drawStamp(first, { stamp, x: 0, y: 0 });
    flattenLayers(pdf);
    savePdf(pdf);
    drawText(second, { text: "New", x: 10, y: 60 });
    drawText(stamp, { text: "New", x: 10, y: 60 });

    const saved = loadPdf(savePdf(pdf));
    const [{ dict }, other] = saved.pages;
    const drawn = [
      other.dict.dict("Resources"),
      dict.dict("Resources")?.dict("XObject")?.stream("X2")?.dict.dict("Resources"),
    ];

    expect(saved.pages.map(page => extractText(page).text)).toEqual(["New", "New"]);
    expect(saved.pages.map(page => extractImages(page).length)).toEqual([1, 1]);
    expect(drawn.map(resources => resources?.dict("Font")?.size)).toEqual([1, 1]);
  });

  // The page was done first, and its layers were taken out of the list that the others needed as well
  it("goes into objects that use the resources of the page", () => {
    const secret = "/OC/Off BDC BT /F 9 Tf (Secret) Tj ET EMC 0 0 1 1 re f";
    const pdf = load(
      "/OC/Off BDC 0 0 5 5 re f EMC /A Do /S gs /Pattern cs /P scn 0 0 9 9 re f BT /T 9 Tf (a) Tj ET",
      {
        2: "<</Type/Pages/Kids[3 0 R]/Count 1>>",
        3:
          "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Properties<</Off 6 0 R>>" +
          `/XObject<</A 8 0 R/N 14 0 R>>/Pattern<</P 9 0 R>>/ExtGState<</S 10 0 R>>/Font<</F ${FONT}/T 12 0 R>>>>>>`,
        8: streamSource(`${secret} /N Do`, "/Subtype/Form/BBox[0 0 9 9]"),
        9: streamSource(
          secret,
          "/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 9 9]/XStep 9/YStep 9",
        ),
        10: "<</SMask<</S/Alpha/G 11 0 R>>>>",
        11: streamSource(secret, "/Subtype/Form/BBox[0 0 9 9]/Group<</S/Transparency>>"),
        12: "<</Type/Font/Subtype/Type3/FontBBox[0 0 9 9]/FontMatrix[1 0 0 1 0 0]/FirstChar 97/LastChar 97/Widths[9]/Encoding<</Differences[97/a]>>/CharProcs<</a 13 0 R>>>>",
        13: streamSource(`9 0 d0 ${secret}`),
        // The one in it uses its resources
        14: streamSource(
          "/M Do",
          `/Subtype/Form/BBox[0 0 9 9]/Resources<</Properties<</Off 6 0 R>>/XObject<</M 15 0 R>>/Font<</F ${FONT}/G ${FONT}>>>>`,
        ),
        15: streamSource(secret, "/Subtype/Form/BBox[0 0 9 9]"),
      },
    );

    flattenLayers(pdf);

    expect(everythingIn(pdf)).not.toMatch(/Secret|\/OC|Properties/);

    for (const number of [8, 9, 11, 13, 15]) {
      expect(textOf((pdf.objects.get(number) as PdfStream).data)).toContain("0 0 1 1 re f");
    }
  });

  // They use names of the page as well, which looked as if nothing used them
  it("keeps what only patterns, masks and glyphs take from the resources of the page", () => {
    const pdf = load("/OC/Off BDC f EMC /S gs /Pattern cs /P scn 0 0 9 9 re f /T 9 Tf", {
      2: "<</Type/Pages/Kids[3 0 R]/Count 1>>",
      3:
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Properties<</Off 6 0 R>>" +
        `/Pattern<</P 9 0 R>>/ExtGState<</S 10 0 R>>/Font<</F ${FONT}/G ${FONT}/H ${FONT}/I ${FONT}/T 12 0 R>>>>>>`,
      9: streamSource(
        "BT /F 9 Tf (a) Tj ET",
        "/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 9 9]/XStep 9/YStep 9",
      ),
      10: "<</SMask<</S/Alpha/G 11 0 R>>>>",
      11: streamSource("BT /G 9 Tf (a) Tj ET", "/Subtype/Form/BBox[0 0 9 9]"),
      12: "<</Type/Font/Subtype/Type3/CharProcs<</a 13 0 R>>>>",
      13: streamSource("9 0 d0 BT /H 9 Tf (a) Tj ET"),
    });

    flattenLayers(pdf);

    expect(pdf.pages[0].dict.dict("Resources")?.dict("Font")?.keys().sort()).toEqual([
      "F",
      "G",
      "H",
      "T",
    ]);
  });

  it("does the same for pages that scripts can add, and for drawings that are on no page", () => {
    const pdf = load("f", {
      1: "<</Type/Catalog/Pages 2 0 R/Names<</Templates<</Names[(T) 8 0 R]>>>>/AcroForm<</Fields[]/DR<</Pattern<</P 10 0 R>>/Font<</T 11 0 R>>>>>>/OCProperties<</OCGs[5 0 R 6 0 R]/D<</OFF[6 0 R]>>>>>>",
      8: "<</Type/Template/MediaBox[0 0 9 9]/Contents 9 0 R/Resources<</Properties<</Off 6 0 R>>>>>>",
      9: streamSource("/OC/Off BDC (Secret) Tj EMC 0 0 1 1 re f"),
      10: streamSource(
        "/OC/Off BDC (Secret) Tj EMC 0 0 2 2 re f",
        "/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 9 9]/XStep 9/YStep 9/Resources<</Properties<</Off 6 0 R>>>>",
      ),
      11: "<</Type/Font/Subtype/Type3/CharProcs<</a 12 0 R>>/Resources<</Properties<</Off 6 0 R>>>>>>",
      12: streamSource("9 0 d0 /OC/Off BDC (Secret) Tj EMC 0 0 3 3 re f"),
    });

    flattenLayers(pdf);
    expect(everythingIn(pdf)).not.toMatch(/Secret|\/OC/);

    for (const size of [1, 2, 3]) {
      expect(everythingIn(pdf)).toContain(`0 0 ${size} ${size} re f`);
    }
  });

  it("reads damaged files, in which layers do not say what they are", () => {
    const pdf = load("/OC/Off BDC (Secret) Tj EMC /OC/On BDC f EMC /OC/None BDC S EMC EMC", {
      5: "<</Name(Shown)>>",
      6: "<</Name(Hidden)>>",
    });

    flattenLayers(pdf);
    expect(textOf(pageContent(pdf.pages[0].dict)).replace(/\s+/g, " ").trim()).toBe(
      "f /OC/None BDC S EMC EMC",
    );
  });

  it("shows what is in a layer that the document does not list, as viewers do", () => {
    const pdf = load("/OC/Rule BDC (Shown) Tj EMC", { 7: "<</Type/OCG/Name(Lost)>>" });

    flattenLayers(pdf);
    expect(everythingIn(pdf)).not.toMatch(/BDC|Lost/);
    expect(everythingIn(pdf)).toContain("(Shown) Tj");
  });

  it("finds pages that only have a rule, or an object that is in a layer itself", () => {
    const page = (resources: string) =>
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<${resources}>>>>`;
    const withRule = load("/OC/Rule BDC f EMC", {
      3: page("/Properties<</Rule 7 0 R>>"),
      7: "<</Type/OCMD/OCGs[5 0 R]>>",
    });
    const withImage = load("/I Do S", {
      3: page("/XObject<</I 8 0 R>>"),
      8: streamSource("Secret", "/Subtype/Image/Width 2/Height 3/OC 6 0 R"),
    });

    flattenLayers(withRule);
    flattenLayers(withImage);
    expect(everythingIn(withRule)).not.toMatch(/BDC|OCMD/);
    expect(everythingIn(withImage)).not.toMatch(/Secret|Do/);
  });

  it("keeps the properties of marks that are not for layers", () => {
    const pdf = load("/Span/W BDC f /OC/Off BDC S EMC EMC", {
      3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Properties<</Off 6 0 R/W 8 0 R>>>>>>",
      8: "<</ActualText(Words)>>",
    });

    flattenLayers(pdf);

    const { dict } = pdf.pages[0];

    expect(textOf(pageContent(dict)).replace(/\s+/g, " ").trim()).toBe("/Span/W BDC f EMC");
    expect(dict.dict("Resources")?.dict("Properties")?.dict("W")?.text("ActualText")).toBe("Words");
  });

  it("removes other versions of pictures, which can be hidden as well", () => {
    const pdf = load("/I Do", {
      3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</XObject<</I 8 0 R>>>>>>",
      8: streamSource("Shown", "/Subtype/Image/Width 1/Height 5/Alternates[<</Image 9 0 R>>]"),
      9: streamSource("Secret", "/Subtype/Image/Width 2/Height 3/OC 6 0 R"),
    });

    flattenLayers(pdf);
    expect(everythingIn(pdf)).not.toMatch(/Secret|\/OC/);
    expect(everythingIn(pdf)).toContain("Shown");
  });

  it("does not keep fonts in objects that only hidden texts have", () => {
    const pdf = load(
      "/A Do",
      {
        8: streamSource(
          "/OC/Off BDC q BT /G 9 Tf (Secret) Tj ET Q EMC BT /F 9 Tf (a) Tj ET",
          `/Subtype/Form/BBox[0 0 9 9]/Resources<</Properties<</Off 6 0 R>>/Font<</F ${FONT}/G ${FONT}>>>>`,
        ),
      },
      "/XObject<</A 8 0 R>>",
    );

    flattenLayers(pdf);
    expect((pdf.objects.get(8) as PdfStream).dict.dict("Resources")?.dict("Font")?.keys()).toEqual([
      "F",
    ]);
  });

  it("removes only the tags of what is gone", () => {
    const parts = [
      // What stays is marked with a circle at the end of its line
      "/P<</MCID 0>>BDC f /OC/Off BDC f EMC EMC", // o
      "/P<</MCID 1>>BDC /OC/Off BDC f EMC EMC",
      "/P<</MCID 2>>BDC EMC", // o
      "/P<</MCID 3>>BDC /Span BMC /OC/Off BDC f EMC EMC EMC",
      "/P<</MCID 4>>BDC /Span BMC f EMC /OC/Off BDC f EMC EMC", // o
      "/P<</MCID 5>>BDC /I Do EMC",
      "/P<</MCID 6>>BDC /A Do /OC/Off BDC f EMC EMC", // o
      "/OC/Off BDC /P<</MCID 7>>BDC f EMC EMC",
      // This one is shown somewhere else
      "/OC/Off BDC /A Do EMC", // o
      "/OC/Off BDC /B Do EMC",
    ];
    const kinds = parts.map((_, i) => 30 + i);
    const owner = (i: number) =>
      i < 8 ? "/Pg 3 0 R/K " + i : `/Pg 3 0 R/K<</Type/MCR/MCID 0/Stm ${i} 0 R>>`;
    const pdf = load(parts.join("\n"), {
      1: "<</Type/Catalog/Pages 2 0 R/MarkInfo<</Marked true>>/StructTreeRoot 20 0 R/OCProperties<</OCGs[5 0 R 6 0 R]/D<</OFF[6 0 R]>>>>>>",
      3:
        "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/StructParents 0/Annots[11 0 R 12 0 R]/Resources<</Properties<</Off 6 0 R>>" +
        "/XObject<</A 8 0 R/B 9 0 R/I 10 0 R>>>>>>",
      8: streamSource("/P<</MCID 0>>BDC f EMC", "/Subtype/Form/BBox[0 0 9 9]/StructParents 1"),
      9: streamSource("/P<</MCID 0>>BDC f EMC", "/Subtype/Form/BBox[0 0 9 9]/StructParents 2"),
      10: streamSource("Secret", "/Subtype/Image/Width 2/Height 3/OC 6 0 R"),
      // A field that the form does not have, and a window without a comment
      11: "<</Type/Annot/Subtype/Widget/Rect[0 0 9 9]/OC 6 0 R/StructParent 3>>",
      12: "<</Type/Annot/Subtype/Popup/Rect[0 0 9 9]/OC 6 0 R/Contents(Secret)>>",
      20: `<</Type/StructTreeRoot/K[${[...kinds, 40].map(n => `${n} 0 R`).join(" ")}]/ParentTree<</Nums[0[${kinds
        .slice(0, 8)
        .map(n => `${n} 0 R`)
        .join(" ")}]1[38 0 R]2[39 0 R]3 40 0 R]>>/ParentTreeNextKey 4>>`,
      ...Object.fromEntries(
        kinds.map((n, i) => [n, `<</Type/StructElem/S/P/P 20 0 R/T(${i})${owner(i)}>>`]),
      ),
      40: "<</Type/StructElem/S/Form/P 20 0 R/T(10)/Pg 3 0 R/K<</Type/OBJR/Obj 11 0 R>>>>",
    });

    flattenLayers(pdf);

    const saved = loadPdf(savePdf(pdf));
    const left = saved.catalog
      .dict("StructTreeRoot")
      ?.array("K")
      ?.map(kid => (deref(kid) as PdfDict).text("T"));

    expect(left).toEqual(["0", "2", "4", "6", "8"]);
    expect(saved.pages[0].dict.has("Annots")).toBe(false);
    expect(everythingIn(pdf)).not.toMatch(/Secret|\/OC/);
  });

  // Copies remembered which tags the pages had
  it("takes no hidden tags along when pages are copied after it", () => {
    const pdf = createPdf({ tagged: true });
    const page = addPage(pdf, { size: SIZE });
    const layer = addLayer(pdf, "Hidden", { visible: false });

    drawText(page, { text: "Open", ...AT });
    drawGroup(page, { layer }, group =>
      drawImage(group, { image: IMAGE, ...AT }, { alt: "Secret" }),
    );
    expect(everythingIn(extractPages(pdf, [0]))).toContain("Secret");
    flattenLayers(pdf);
    expect(everythingIn(extractPages(pdf, [0]))).not.toContain("Secret");
  });

  it("goes by how layers are printed, if that is what counts", () => {
    const make = () => {
      const pdf = createPdf();
      const page = addPage(pdf, { size: SIZE });
      const layers = [
        addLayer(pdf, "Both"),
        addLayer(pdf, "Screen", { print: false }),
        addLayer(pdf, "Paper", { visible: false, print: true }),
        addLayer(pdf, "Neither", { visible: false }),
      ];

      layers.forEach((layer, i) =>
        drawGroup(page, { layer }, group => drawText(group, { text: layer.name, x: 0, y: 20 * i })),
      );

      return pdf;
    };
    const [screen, paper] = [make(), make()];

    flattenLayers(screen);
    flattenLayers(paper, { as: "print" });

    expect(extractText(screen.pages[0]).text).toBe("Both\nScreen");
    expect(extractText(paper.pages[0]).text).toBe("Both\nPaper");
    expect(everythingIn(paper)).not.toMatch(/Screen|Neither/);
  });

  describe("only some of them", () => {
    /** With a third layer, `/Open`, that can be shown and hidden afterwards, and a rule for all three */
    const loadThree = (content: string, rule = "<<>>") =>
      load(content, {
        1: "<</Type/Catalog/Pages 2 0 R/OCProperties<</OCGs[5 0 R 6 0 R 8 0 R]/D<</OFF[6 0 R]>>>>>>",
        2: `<</Type/Pages/Kids[3 0 R]/Count 1/Resources<</Font<</F ${FONT}>>/Properties<</On 5 0 R/Off 6 0 R/Open 8 0 R/Rule 7 0 R>>>>>>`,
        7: rule,
        8: "<</Type/OCG/Name(Open)>>",
      });
    const textIn = (layer: string, text: string, y: number) =>
      `/OC/${layer} BDC BT /F 9 Tf 1 0 0 1 5 ${y} Tm (${text}) Tj ET EMC`;
    const flattenTwo = (pdf: PdfDocument) => {
      const [shown, hidden] = getLayers(pdf);

      flattenLayers(pdf, { layers: [shown, hidden] });
    };

    it("lets people still show and hide the others", () => {
      const pdf = loadThree(
        [textIn("On", "One", 70), textIn("Off", "Two", 50), textIn("Open", "Three", 30)].join("\n"),
      );

      flattenTwo(pdf);
      expect(everythingIn(pdf)).not.toMatch(/Two|Shown|Hidden/);

      const saved = loadPdf(savePdf(pdf));

      expect(getLayers(saved).map(({ name }) => name)).toEqual(["Open"]);
      expect(extractText(saved.pages[0]).text).toBe("One\nThree");
      updateLayer(getLayer(saved, "Open")!, { visible: false });
      expect(extractText(saved.pages[0]).text).toBe("One");
    });

    it("keeps what the rules of the others mean", () => {
      const rules = [
        "/VE[/And 5 0 R 8 0 R]",
        "/VE[/And 6 0 R 8 0 R]",
        "/VE[/Or 5 0 R 8 0 R]",
        "/VE[/Or 6 0 R[/Not 8 0 R]]",
        "/VE[/Not[/And 5 0 R[/Or 6 0 R 8 0 R]]]",
        // The newer kind of rule comes first
        "/VE[/Not 8 0 R]/OCGs[5 0 R 8 0 R]",
        ...["AllOn", "AnyOn", "AnyOff", "AllOff"].flatMap(name =>
          ["5 0 R 8 0 R", "6 0 R 8 0 R", "5 0 R 6 0 R 8 0 R"].map(
            list => `/P/${name}/OCGs[${list}]`,
          ),
        ),
        "/OCGs 8 0 R",
        "/OCGs[]",
      ];

      for (const rule of rules) {
        for (const isOpen of [true, false]) {
          const shownIn = (flatten: boolean): string => {
            const pdf = loadThree(textIn("Rule", "Text", 50), `<</Type/OCMD${rule}>>`);

            if (flatten) {
              flattenTwo(pdf);
              expect(everythingIn(pdf)).not.toMatch(/Shown|Hidden/);
            }

            updateLayer(getLayer(pdf, "Open")!, { visible: isOpen });

            return `${rule} ${isOpen}: ${extractText(loadPdf(savePdf(pdf)).pages[0]).text}`;
          };

          expect(shownIn(true)).toBe(shownIn(false));
        }
      }
    });

    it("takes only them out of the lists of layers", () => {
      const lists =
        "/ON[5 0 R 8 0 R]/OFF[6 0 R 9 0 R]/Locked[5 0 R 9 0 R]/RBGroups[[5 0 R 6 0 R][6 0 R 8 0 R 9 0 R]]" +
        // What is below a layer that is gone moves up, and groups without any layer go
        "/Order[8 0 R 5 0 R[6 0 R 9 0 R]8 0 R[9 0 R][(Group) 5 0 R[(Inner) 6 0 R]][(Other) 8 0 R 6 0 R]]" +
        "/AS[<</Event/Print/Category[/Print]/OCGs[5 0 R 9 0 R]>>]";
      const pdf = load("/OC/Rule BDC f EMC", {
        1: `<</Type/Catalog/Pages 2 0 R/OCProperties<</OCGs[5 0 R 6 0 R 8 0 R 9 0 R]/D<<${lists}>>/Configs[<<${lists}>>]>>>>`,
        7: "<</Type/OCMD/OCGs[6 0 R 8 0 R 9 0 R]>>",
        8: "<</Type/OCG/Name(Eight)>>",
        9: "<</Type/OCG/Name(Nine)>>",
      });

      flattenTwo(pdf);

      const properties = pdf.catalog.dict("OCProperties");
      const read = (value: PdfValue | undefined): unknown => {
        const target = deref(value);

        return Array.isArray(target)
          ? target.map(read)
          : value instanceof PdfRef
            ? value.num
            : target instanceof PdfString
              ? textOf(target.bytes)
              : target;
      };

      expect(read(properties?.raw("OCGs"))).toEqual([8, 9]);
      expect(read((pdf.objects.get(7) as PdfDict).raw("OCGs"))).toEqual([8, 9]);

      for (const config of [properties?.dict("D"), deref(properties?.array("Configs")?.[0])]) {
        const get = (key: string) => read((config as PdfDict).raw(key));

        expect([get("ON"), get("OFF"), get("Locked")]).toEqual([[8], [9], [9]]);
        expect(get("RBGroups")).toEqual([[8, 9]]);
        expect(get("Order")).toEqual([8, 9, 8, [9], ["Other", 8]]);
        expect(read(((config as PdfDict).array("AS")![0] as PdfDict).raw("OCGs"))).toEqual([9]);
      }
    });

    it("comes to an end if lists are in themselves, or thousands in each other", () => {
      const depth = 5000;
      const pdf = load("", {
        1: "<</Type/Catalog/Pages 2 0 R/OCProperties<</OCGs[5 0 R 6 0 R 8 0 R]/D<</Order[9 0 R 10 0 R]>>>>>>",
        8: "<</Type/OCG/Name(Open)>>",
        9: "[8 0 R 9 0 R 9 0 R 9 0 R]",
        ...Object.fromEntries(
          Array.from({ length: depth }, (_, i) => [10 + i, `[8 0 R ${11 + i} 0 R]`]),
        ),
        [10 + depth]: "[6 0 R]",
      });

      flattenTwo(pdf);
      expect(getLayers(loadPdf(savePdf(pdf))).length).toBe(1);
    });

    it("does not need all marks of a page to go", () => {
      const pdf = loadThree("/OC/Open BDC /OC/Off BDC f EMC S EMC /OC/On BDC B EMC");

      flattenTwo(pdf);
      expect(textOf(pageContent(pdf.pages[0].dict)).replace(/\s+/g, " ").trim()).toBe(
        "/OC/Open BDC S EMC B",
      );
    });

    it("has to be layers of the document", () => {
      const [pdf, other] = [loadThree("f"), loadThree("f")];
      const before = textOf(savePdf(pdf, { objectStreams: false })).length;

      expect(() => flattenLayers(pdf, { layers: getLayers(other) })).toThrow("another document");
      flattenLayers(pdf, { layers: [] });
      expect(getLayers(pdf).length).toBe(3);
      expect(pdf.canSaveIncrementally).toBe(true);
      expect(textOf(savePdf(pdf, { objectStreams: false }))).toHaveLength(before);
    });
  });
});
