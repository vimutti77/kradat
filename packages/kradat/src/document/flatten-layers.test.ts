import { makeJpeg, makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { decodeStream } from "../syntax/filters";
import { PdfDict, PdfStream } from "../syntax/values";
import { PdfDocument } from "./document";
import { pageContent } from "./page-content";

const SIZE = { width: 200, height: 100 };
const AT = { x: 10, y: 20 };
const IMAGE = makeJpeg({ width: 30, height: 20, components: 3 });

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

const FONT = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>";

/** A page with a layer that is shown, `/On`, and one that is hidden, `/Off` */
const load = (content: string, more: Record<number, string> = {}, resources = "") =>
  PdfDocument.load(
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

  pdf.layers.flatten();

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
    ).toBe("1 0 0 rg /F 9 Tf 9 TL 1 Tw 2 Tc BT (Shown) Tj ET");
  });

  it("leaves texts where they are", () => {
    const pdf = load(
      "BT /F 10 Tf 20 50 Td (One) Tj /OC/Off BDC (Secret) Tj [(more)-500(text)]TJ EMC (Two) Tj " +
        "/OC/Off BDC 12 TL (a) ' 3 0.5 (b c) \" EMC (Three) Tj ET",
    );
    const words = ["One", "Two", "Three"];
    const placesOf = () => words.map(word => pdf.pages[0].readText().find(word)[0].box);
    const before = placesOf();

    pdf.layers.flatten();

    const after = placesOf();

    for (const [i, { x, y, width }] of before.entries()) {
      expect(after[i].x).toBeCloseTo(x, 2);
      expect(after[i].y).toBeCloseTo(y, 2);
      expect(after[i].width).toBeCloseTo(width, 2);
    }

    expect(textOf(pageContent(pdf.pages[0].dict))).not.toContain("Secret");
  });

  it("leaves nothing of the hidden ones in the file", () => {
    const pdf = PdfDocument.create({ tagged: true });
    const [page, other] = [pdf.addPage({ size: SIZE }), pdf.addPage({ size: SIZE })];
    const shown = pdf.layers.add("Shown");
    const hidden = pdf.layers.add("Hidden", { visible: false });

    page.drawText("Before", AT);
    page.drawGroup({ layer: hidden }, group => {
      group.drawText("Secret", { ...AT, tag: "H1" });
      group.drawImage(IMAGE, { ...AT, alt: "Secret picture" });
      group.drawGroup({ opacity: 0.5 }, inner => inner.drawText("Secret inside", AT));
    });
    page.drawGroup({ layer: shown }, group => group.drawText("Shown", AT));
    other.drawPage(page, { x: 0, y: 0, width: 100 });

    const text = page.readText().text;

    pdf.layers.flatten();

    const file = everythingIn(pdf);

    expect(page.readText().text).toBe(text);
    expect(file).not.toMatch(/Secret|Hidden|OCG|DCTDecode/);
    expect(file).toContain("Shown");
    expect(pdf.layers.size).toBe(0);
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

    pdf.addPage();
    pdf.layers.flatten();

    const { pages } = PdfDocument.load(pdf.save());

    expect(everythingIn(pdf)).not.toContain("Secret");
    expect(pages[0].dict.dict("Resources")?.dict("Font")?.keys()).toEqual(["F", "G"]);
    expect(pages[0].dict.dict("Resources")?.has("XObject")).toBe(false);
  });

  // Lists of resources can have more than what is drawn with them. Everything of that stayed in the file
  it("removes what they hide from the lists of others that do not draw it", () => {
    const lists =
      "/XObject<</X 8 0 R>>/Pattern<</P 9 0 R>>/ExtGState<</S 10 0 R>>/Properties<</W 11 0 R>>";
    const secret = (entries: string) =>
      streamSource("BT /F 9 Tf (Secret) Tj ET", `${entries}/Resources<</Font<</F ${FONT}>>>>`);
    const pdf = PdfDocument.load(
      makePdf({
        objects: {
          1: `<</Type/Catalog/Pages 2 0 R/AcroForm<</Fields[]/DR<<${lists}>>>>/OCProperties<</OCGs[6 0 R]/D<</OFF[6 0 R]>>>>>>`,
          2: "<</Type/Pages/Kids[3 0 R 5 0 R]/Count 2>>",
          3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<<${lists.replace("/W", "/Off 6 0 R/W")}>>>>`,
          4: streamSource(
            "/OC/Off BDC q /X Do /S gs /Pattern cs /P scn /Span/W BDC 0 0 9 9 re f EMC Q EMC",
          ),
          5: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 7 0 R/Resources<<${lists}>>>>`,
          6: "<</Type/OCG/Name(Hidden)>>",
          7: streamSource("0 0 5 5 re f"),
          8: secret("/Type/XObject/Subtype/Form/BBox[0 0 200 100]"),
          9: secret("/PatternType 1/PaintType 1/TilingType 1/BBox[0 0 9 9]/XStep 9/YStep 9"),
          10: "<</SMask<</S/Alpha/G 12 0 R>>>>",
          11: "<</ActualText(Secret)>>",
          12: secret("/Type/XObject/Subtype/Form/BBox[0 0 200 100]"),
        },
      }),
    );

    pdf.layers.flatten();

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
        // It draws itself, too
        10: streamSource(
          "/A Do /OC/L BDC 0 0 1 1 re f EMC",
          "/Type/XObject/Subtype/Form/BBox[0 0 9 9]/Resources<</XObject<</A 8 0 R>>/Properties<</L 6 0 R>>>>",
        ),
        11: streamSource("Secret", "/Type/XObject/Subtype/Image/Width 2/Height 1/OC 6 0 R"),
      },
      "/XObject<</A 8 0 R/B 9 0 R/C 10 0 R/I 11 0 R>>",
    );

    pdf.layers.flatten();

    const [page] = PdfDocument.load(pdf.save()).pages;
    const objects = page.dict.dict("Resources")!.dict("XObject")!;

    expect(textOf(pageContent(page.dict)).trim()).toBe("/A Do");
    expect(objects.keys()).toEqual(["A", "C"]);
    expect(textOf(decodeStream(objects.stream("A")!).data).trim()).toBe("/C Do");
    expect(textOf(decodeStream(objects.stream("C")!).data).trim()).toBe("/A Do");
    expect(everythingIn(pdf)).not.toMatch(/Secret|\/OC/);
  });

  it("removes comments and fields that are hidden", () => {
    const pdf = PdfDocument.create({ tagged: true });
    const page = pdf.addPage({ size: SIZE });
    const shown = pdf.layers.add("Shown");
    const hidden = pdf.layers.add("Hidden", { visible: false });
    const place = { page, ...AT, width: 50, height: 20 };

    page.annotations.addNote({ ...AT, contents: "Secret" }).dict.set("OC", hidden.ref);
    page.annotations.addNote({ ...AT, contents: "Shown" }).dict.set("OC", shown.ref);
    pdf.form.addTextField("secret", { ...place, label: "Secret", value: "Secret" });
    pdf.form.addTextField("shown", { ...place, label: "Shown", value: "Shown" });

    for (const annotation of page.dict.array("Annots") ?? []) {
      const dict = (annotation as { value?: unknown }).value;

      if (dict instanceof PdfDict && dict.text("T") === "secret") {
        dict.set("OC", hidden.ref);
      }
    }

    pdf.layers.flatten();

    const saved = PdfDocument.load(pdf.save());
    const { annotations, dict } = saved.pages[0];

    expect(everythingIn(pdf)).not.toMatch(/secret|\/OC/i);
    expect([...annotations].map(({ contents }) => contents)).toEqual(["Shown"]);
    expect(saved.form.values).toEqual({ shown: "Shown" });
    expect(dict.array("Annots")).toHaveLength(2);
  });

  it("lets more be drawn after it", () => {
    const pdf = PdfDocument.create();
    const page = pdf.addPage({ size: SIZE });
    const layer = pdf.layers.add("Hidden", { visible: false });

    page.drawText("One", AT);
    page.drawGroup({ layer }, group => group.drawText("Secret", AT));
    pdf.layers.flatten();
    page.drawText("Two", { x: 10, y: 60 });
    // Without layers there is nothing to do
    pdf.layers.flatten();

    expect(PdfDocument.load(pdf.save()).pages[0].readText().text).toBe("One\nTwo");
  });

  it("does not leave the original in the file", () => {
    const pdf = load("/OC/Off BDC (Secret) Tj EMC");

    expect(pdf.canSaveIncrementally).toBe(true);
    pdf.layers.flatten();
    expect(pdf.canSaveIncrementally).toBe(false);
    expect(() => pdf.save({ incremental: true })).toThrow("has to be written anew");
    expect(textOf(pdf.save({ objectStreams: false }))).not.toContain("Secret");
  });
});
