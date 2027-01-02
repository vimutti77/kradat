import { makePdf, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addLink } from "../annotations/add-link";
import { getAnnotations, type PdfLink } from "../annotations/annotation";
import { setTargetStandards } from "../standards/target-standards";
import { decodeStream } from "../syntax/filters";
import type { PdfName, PdfValue } from "../syntax/values";
import { addPagesFrom } from "./add-pages-from";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { drawPage } from "./draw-page";
import { loadPdf, type LoadPdfOptions } from "./load";
import { extractPages, type ExtractPagesOptions, mergePdfs } from "./merge";
import { addPage } from "./pages";
import { savePdf } from "./save";

/** Four pages. The first has private data, and so has the drawing that all of them show */
const load = (preferences = "", options: LoadPdfOptions = {}): PdfDocument =>
  loadPdf(
    makePdf({
      objects: {
        1: `<</Type/Catalog/Pages 2 0 R/ViewerPreferences<<${preferences}>>/OutputIntents[8 0 R]>>`,
        2: "<</Type/Pages/Kids[3 0 R 4 0 R 5 0 R 6 0 R]/Count 4/MediaBox[0 0 99 99]/Resources<</XObject<</PieceInfo 7 0 R>>>>>>",
        3: "<</Type/Page/Parent 2 0 R/Contents 10 0 R/LastModified(D:2026)/PieceInfo<</App<</Private 9 0 R>>>>>>",
        4: "<</Type/Page/Parent 2 0 R/Contents 10 0 R>>",
        5: "<</Type/Page/Parent 2 0 R/Contents 10 0 R>>",
        6: "<</Type/Page/Parent 2 0 R/Contents 10 0 R>>",
        7: streamSource(
          "0 0 9 9 re f",
          "/Type/XObject/Subtype/Form/BBox[0 0 9 9]/PieceInfo<</App<</Private 9 0 R>>>>",
        ),
        8: "<</Type/OutputIntent/S/GTS_PDFX/OutputConditionIdentifier(FOGRA39)/DestOutputProfile 11 0 R>>",
        9: streamSource("An older version"),
        10: streamSource("/PieceInfo Do"),
        11: streamSource("A profile", "/N 4"),
      },
    }),
    options,
  );

const PRIVATE = "An older version";
const hasPrivate = (pdf: PdfDocument): number =>
  textOf(savePdf(pdf, { objectStreams: false })).split(PRIVATE).length - 1;

describe("the private data of programs", () => {
  // Illustrator keeps its own version of the page there, and copies had it too
  it("is copied only if somebody wants it", () => {
    const pages = [0, 1];
    const keepPieceInfo = true;

    for (const [options, count] of [
      [{}, 0],
      [{ keepPieceInfo: false }, 0],
      [{ keepPieceInfo }, 1],
    ] as const) {
      const pdf = createPdf();

      addPagesFrom(pdf, load(), { ...options, pages });
      expect(hasPrivate(pdf)).toBe(count);
      expect(pdf.pages[0].dict.has("PieceInfo")).toBe(count > 0);
      expect(hasPrivate(extractPages(load(), pages, options))).toBe(count);
      expect(hasPrivate(mergePdfs([load()], options))).toBe(count);
      // The drawing alone has it as well
      expect(hasPrivate(extractPages(load(), [1], options))).toBe(count);
      // It is the name of the drawing too, and that is something else
      expect(pdf.pages[1].dict.dict("Resources")?.dict("XObject")?.has("PieceInfo")).toBe(true);
    }

    // One after the other, from the same document
    const source = load();
    const both = createPdf();

    addPagesFrom(both, source, { pages: [1] });
    expect(hasPrivate(both)).toBe(0);
    addPagesFrom(both, source, { pages: [2], keepPieceInfo });
    expect(hasPrivate(both)).toBe(1);

    const drawn = createPdf();

    drawPage(addPage(drawn), { page: load().pages[0], x: 0, y: 0 });
    expect(hasPrivate(drawn)).toBe(0);
    // Who only opens and saves a file wants it as it was
    expect(hasPrivate(load())).toBe(1);
  });

  // Each of them began anew, so that the drawing was in the file again for each page
  it("does not make a page that is drawn again come along again", () => {
    const [source, target] = [load(), createPdf()];
    const page = addPage(target);

    for (const keepPieceInfo of [true, false, true, false]) {
      addPagesFrom(target, source, { pages: [0], keepPieceInfo });
      drawPage(page, { page: source.pages[0], x: 0, y: 0 });
    }

    const drawings = page.dict.dict("Resources")!.dict("XObject")!;

    expect(new Set(drawings.entries().map(([, ref]) => ref)).size).toBe(1);
  });

  // Links look for the pages that came along before, whatever these brought with them
  it("does not make links forget the pages that came along before", () => {
    const warnings: string[] = [];
    const [source, target] = [
      createPdf(),
      createPdf({ onWarning: ({ message }) => warnings.push(message) }),
    ];
    const pages = [0, 1, 2].map(() => addPage(source));

    addLink(pages[2], { area: { x: 0, y: 0, width: 9, height: 9 }, target: { page: pages[1] } });

    for (const [i, keepPieceInfo] of [true, false, true].entries()) {
      addPagesFrom(target, source, { pages: [i], keepPieceInfo });
    }

    const [link] = getAnnotations(target.pages[2]) as PdfLink[];

    expect(link.target?.page).toBe(target.pages[1]);
    expect(warnings).toEqual([]);
  });
});

describe("the settings of a document that some of its pages are taken from", () => {
  const namesIn = (values: readonly PdfValue[] | undefined) =>
    values?.map(value => (value as PdfName).text);
  const extract = (preferences: string, pages: number[], options?: ExtractPagesOptions) =>
    extractPages(load(preferences), pages, options).catalog.dict("ViewerPreferences");

  it("say how to show and print them", () => {
    const all =
      "/Duplex/DuplexFlipLongEdge/PrintScaling/None/NumCopies 2/Enforce[/PrintScaling]/Own 9 0 R/Direction/R2L";
    const kept = extract(all, [0]);

    expect(kept?.name("Duplex")).toBe("DuplexFlipLongEdge");
    expect(kept?.name("PrintScaling")).toBe("None");
    expect(kept?.number("NumCopies")).toBe(2);
    expect(namesIn(kept?.array("Enforce"))).toEqual(["PrintScaling"]);
    expect(kept?.name("Direction")).toBe("R2L");
    // Nobody knows what that is, and what it leads to
    expect(kept?.has("Own")).toBe(false);

    const left = extract(all, [0], { keepViewerPreferences: false });

    expect(left?.keys()).toEqual(["Direction"]);
    expect(extract("", [0])).toBeUndefined();
  });

  it("name the pages to print where they are now", () => {
    const printed = (pages: number[], range = "1 2 4 4") =>
      extract(`/PrintPageRange[${range}]/NumCopies 1`, pages)?.numbers("PrintPageRange");

    expect(printed([0, 1, 2, 3])).toEqual([1, 2, 4, 4]);
    expect(printed([3, 2, 1])).toEqual([1, 1, 3, 3]);
    expect(printed([0, 3, 1])).toEqual([1, 3]);
    expect(printed([1, 1])).toEqual([1, 2]);
    // Viewers print all pages then. Without it, they would print others than the ones that were chosen
    expect(printed([2])).toBeUndefined();
    expect(printed([0], "1")).toBeUndefined();
    expect(printed([0], "")).toBeUndefined();
  });

  it("have the color profile that they are printed with", () => {
    const pdf = extractPages(load(), [1, 2]);
    const intents = pdf.catalog.array("OutputIntents") ?? [];
    const again = loadPdf(savePdf(pdf)).catalog.array("OutputIntents");

    expect(intents).toHaveLength(1);

    const [intent] = again as unknown as [{ value: NonNullable<ReturnType<typeof extract>> }];

    expect(intent.value.text("OutputConditionIdentifier")).toBe("FOGRA39");
    expect(textOf(decodeStream(intent.value.stream("DestOutputProfile")!).data)).toBe("A profile");
    expect(
      extractPages(load(), [1], { keepOutputIntents: false }).catalog.has("OutputIntents"),
    ).toBe(false);
  });

  it("fit the standards that the pages follow", () => {
    const source = createPdf();

    addPage(source);
    setTargetStandards(source, ["PDF/A-2b"]);

    const pdf = extractPages(loadPdf(savePdf(source)), [0]);

    expect(pdf.catalog.array("OutputIntents")).toHaveLength(1);
    setTargetStandards(pdf, ["PDF/A-2b"]);

    const saved = loadPdf(savePdf(pdf));

    expect(saved.standards).toEqual(["PDF/A-2b"]);
    expect(saved.catalog.array("OutputIntents")).toHaveLength(1);
  });
});
