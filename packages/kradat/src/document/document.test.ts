import { bytesOf, makePdf, makePdfText, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addMarkup } from "../annotations/add-comments";
import { drawText } from "../graphics/draw-text";
import type { PdfError } from "../syntax/errors";
import { sameValue } from "../syntax/store";
import { PdfDict, PdfRef, PdfStream } from "../syntax/values";
import { extractText } from "../text/extract-text";
import { addPagesFrom } from "./add-pages-from";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { drawPage } from "./draw-page";
import { loadPdf } from "./load";
import { extractPages } from "./merge";
import type { PdfPage } from "./page";
import { inch, mm } from "./page-size";
import { addPage, movePage, removePage } from "./pages";
import { protectPdf, unprotectPdf } from "./protect";
import { savePdf } from "./save";
import { updateInfo } from "./update-info";
import { updatePage } from "./update-page";
import { updatePdf } from "./update-pdf";

const reload = (pdf: PdfDocument): PdfDocument => loadPdf(savePdf(pdf));

/** A document with a page, because one without cannot be opened by viewers */
function newPdf(): PdfDocument {
  const pdf = createPdf();

  addPage(pdf);

  return pdf;
}

/** The widths of the pages, which the tests use to tell them apart */
const widths = (pdf: PdfDocument): number[] => pdf.pages.map(page => page.width);

const page = (width: number, parent: number, more = ""): string =>
  `<</Type/Page/Parent ${parent} 0 R/MediaBox[0 0 ${width} 100]${more}>>`;

/** Pages 1 and 2 in a node of their own, page 3 next to it */
const TREE = {
  1: "<</Type/Catalog/Pages 2 0 R>>",
  2: "<</Type/Pages/Kids[3 0 R 6 0 R]/Count 3>>",
  3: "<</Type/Pages/Parent 2 0 R/Kids[4 0 R 5 0 R]/Count 2/Rotate 90/Resources<</Font<</F 7 0 R>>>>>>",
  4: page(1, 3, "/Rotate 0"),
  5: page(2, 3, "/Rotate 0"),
  6: page(3, 2),
  7: "(font)",
};

/** The pages below a node, which all have to be there and lead back to it */
function leaves(node: PdfDict): PdfDict[] {
  return node.array("Kids")!.flatMap(kid => {
    const dict = (kid as PdfRef).value as PdfDict;

    expect(dict.dict("Parent")).toBe(node);

    return dict.has("Kids") ? leaves(dict) : [dict];
  });
}

const loadTree = (): PdfDocument => loadPdf(makePdf({ objects: TREE }));

describe("PdfDocument", () => {
  it("starts empty, and says what made it", () => {
    const pdf = createPdf();

    expect(pdf.pages).toHaveLength(0);
    expect(pdf.info.producer).toBe("kradat");
  });

  it("loads an ArrayBuffer, too", () => {
    const { buffer } = Uint8Array.from(makePdf({ objects: ONE_PAGE }));

    expect(loadPdf(buffer).pages).toHaveLength(1);
  });

  // Browsers do not make a Blob of shared memory
  it("gives back memory of its own", () => {
    const file = makePdf({ objects: ONE_PAGE });
    const shared = new Uint8Array(new SharedArrayBuffer(file.length));

    shared.set(file);

    // Nothing has changed, so this is the file itself
    const saved = savePdf(loadPdf(shared), { incremental: true });

    expect(saved.buffer).toBeInstanceOf(ArrayBuffer);
    expect(saved).toEqual(file);
  });

  it("has a direction", () => {
    const pdf = newPdf();

    expect(pdf.direction).toBeUndefined();
    updatePdf(pdf, { direction: null });
    expect(pdf.catalog.has("ViewerPreferences")).toBe(false);

    updatePdf(pdf, { direction: "rtl" });
    expect(reload(pdf).direction).toBe("rtl");
    // As viewers expect it (12.2)
    expect(reload(pdf).catalog.dict("ViewerPreferences")?.name("Direction")).toBe("R2L");

    updatePdf(pdf, { direction: "ltr" });
    expect(reload(pdf).direction).toBe("ltr");

    updatePdf(pdf, { direction: null });
    expect(reload(pdf).direction).toBeUndefined();

    // Damaged files can have something else there, and then nothing happened
    pdf.catalog.set("ViewerPreferences", 5);
    updatePdf(pdf, { direction: "rtl" });
    expect(reload(pdf).direction).toBe("rtl");
  });

  it("has a language", () => {
    const pdf = newPdf();

    updatePdf(pdf, { language: "th" });
    expect(reload(pdf).language).toBe("th");

    updatePdf(pdf, { language: null });
    expect(reload(pdf).language).toBeUndefined();
  });

  it("knows its version", () => {
    const text = makePdfText({ objects: { ...ONE_PAGE, 1: "<</Pages 2 0 R/Version/1.7>>" } });

    expect(loadPdf(bytesOf(text)).version).toBe("1.7");
    expect(loadPdf(bytesOf(text.replace("%PDF-1.7", "%PDF-2.0"))).version).toBe("2.0");
    expect(loadPdf(bytesOf(text.replace("%PDF-1.7", "%PDF-1.3"))).version).toBe("1.7");
    expect(loadPdf(bytesOf(text.replace("%PDF-1.7", "%PDF--33"))).version).toBe("1.7");
  });
});

describe("pages", () => {
  it("are found at all levels of the tree", () => {
    expect(widths(loadTree())).toEqual([1, 2, 3]);
  });

  it("are added with a size, in front of others or at the end", () => {
    const pdf = createPdf();

    addPage(pdf, { size: { width: 10, height: 20 } });
    addPage(pdf, { size: { width: 30, height: 20 }, landscape: true, at: 0 });
    addPage(pdf, { size: "letter", rotation: 90 });

    const saved = reload(pdf);

    expect(saved.pages.map(({ width, height }) => [width, height])).toEqual([
      [30, 20],
      [10, 20],
      [792, 612],
    ]);
    expect(saved.catalog.dict("Pages")?.number("Count")).toBe(3);
  });

  it("are A4 if nothing else is said", () => {
    const { width, height } = addPage(createPdf());

    expect(width).toBeCloseTo(mm(210), 1);
    expect(height).toBeCloseTo(mm(297), 1);
    expect(inch(8.5)).toBe(612);
  });

  it("can be removed, and leave empty nodes behind neither", () => {
    const pdf = loadTree();

    removePage(pdf, pdf.pages[0]);
    expect(widths(reload(pdf))).toEqual([2, 3]);

    removePage(pdf, pdf.pages[0]);

    const saved = reload(pdf);

    expect(widths(saved)).toEqual([3]);
    expect(saved.catalog.dict("Pages")?.array("Kids")).toHaveLength(1);
    expect(saved.catalog.dict("Pages")?.number("Count")).toBe(1);

    removePage(pdf, pdf.pages[0]);
    expect(widths(pdf)).toEqual([]);

    addPage(pdf, { size: { width: 9, height: 9 } });
    expect(widths(reload(pdf))).toEqual([9]);
  });

  it("can be moved", () => {
    for (const [from, to, expected] of [
      [0, 2, [2, 3, 1]],
      [2, 0, [3, 1, 2]],
      [0, 1, [2, 1, 3]],
      [1, 1, [1, 2, 3]],
    ] as const) {
      const pdf = loadTree();
      const moved = pdf.pages[from];

      movePage(pdf, { page: moved, to });

      expect(pdf.pages[to]).toBe(moved);
      expect(widths(reload(pdf))).toEqual([...expected]);
    }
  });

  it("can be changed while going through them", () => {
    const pdf = loadTree();
    const { pages } = pdf;

    for (const own of pages) {
      removePage(pdf, own);
    }

    expect(pdf.pages).toHaveLength(0);
    expect(pages).toHaveLength(3);

    for (const own of loadTree().pages) {
      addPage(pdf, { size: own, at: 0 });
    }

    expect(widths(reload(pdf))).toEqual([3, 2, 1]);
  });

  it("keep what they take from the node above when they leave it", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...TREE,
          4: page(1, 3),
          3: TREE[3].replace("/Rotate 90", "/Rotate 90/CropBox[0 0 50 50]"),
        },
      }),
    );

    movePage(pdf, { page: pdf.pages[0], to: 2 });

    const moved = reload(pdf).pages[2];

    expect(moved.rotation).toBe(90);
    expect(moved.dict.dict("Resources")?.dict("Font")?.has("F")).toBe(true);
  });

  it("do not take entries from a node they were not made for", () => {
    const pdf = loadTree();

    addPage(pdf, { size: { width: 5, height: 6 }, at: 1 });

    const added = reload(pdf).pages[1];

    expect([added.width, added.height, added.rotation]).toEqual([5, 6, 0]);
    expect(added.dict.dict("Resources")?.size).toBe(0);
  });

  it("keep the usual size without one in the file, wherever they go", () => {
    // Viewers show such a page as Letter. Below another node, it took the size of that
    for (const entry of ["/MediaBox[200 200 0 0]", "/CropBox[0 0 50 50]"]) {
      const load = () =>
        loadPdf(
          makePdf({
            objects: {
              ...TREE,
              3: TREE[3].replace("/Rotate 90", entry),
              6: "<</Type/Page/Parent 2 0 R>>",
            },
          }),
        );
      const letter = { x: 0, y: 0, width: 612, height: 792 };
      const moved = load();
      const added = load();

      movePage(moved, { page: moved.pages[2], to: 1 });
      addPagesFrom(added, load(), { pages: [2], at: 1 });

      for (const pdf of [moved, added]) {
        const { mediaBox, cropBox } = reload(pdf).pages[1];

        expect([mediaBox, cropBox]).toEqual([letter, letter]);
      }
    }
  });

  it("have indexes that exist", () => {
    const pdf = loadTree();
    const removed = pdf.pages[2];

    removePage(pdf, removed);

    const calls: Array<() => void> = [
      () => movePage(pdf, { page: removed, to: 0 }),
      () => movePage(pdf, { page: pdf.pages[0], to: 2 }),
      () => movePage(pdf, { page: pdf.pages[0], to: -1 }),
      () => movePage(pdf, { page: pdf.pages[0], to: 0.5 }),
      () => void addPage(pdf, { at: 3 }),
    ];

    for (const call of calls) {
      let code: string | undefined;

      try {
        call();
      } catch (error) {
        ({ code } = error as PdfError);
      }

      expect(code).toBe("invalid-use");
    }

    expect(widths(pdf)).toEqual([1, 2]);
  });

  it("can be removed again without a change, but only from their own document", () => {
    const [pdf, other] = [loadTree(), loadTree()];
    const [first] = pdf.pages;

    removePage(pdf, first);
    removePage(pdf, first);
    expect(widths(pdf)).toEqual([2, 3]);

    // It was removed from the other document, which the caller did not name
    for (const change of [
      removePage,
      (_: PdfDocument, page: PdfPage) => movePage(pdf, { page, to: 0 }),
    ]) {
      expect(() => change(pdf, other.pages[0])).toThrow("belongs to another document");
    }

    expect(widths(other)).toEqual([1, 2, 3]);
    expect(widths(pdf)).toEqual([2, 3]);
  });

  describe("in damaged trees", () => {
    const cases: Record<string, [objects: Record<number, string>, widths: number[]]> = {
      "null and other things in Kids": [
        { ...TREE, 2: "<</Kids[null 3 0 R 99 0 R 7 0 R 5 6 0 R]/Count 3>>" },
        [1, 2, 3],
      ],
      "a node inside of itself": [
        { ...TREE, 3: "<</Kids[4 0 R 2 0 R 5 0 R]/Parent 2 0 R>>" },
        [1, 2, 3],
      ],
      "a wrong Count": [{ ...TREE, 2: "<</Kids[3 0 R 6 0 R]/Count 77>>" }, [1, 2, 3]],
      "no types": [
        {
          1: "<</Pages 2 0 R>>",
          2: "<</Kids[4 0 R]>>",
          4: "<</MediaBox[0 0 4 100]/Parent 2 0 R>>",
        },
        [4],
      ],
      "a page instead of the tree": [{ ...TREE, 1: "<</Pages 6 0 R>>" }, [3]],
      "a page that is a stream": [
        { 1: "<</Pages 6 0 R>>", 6: streamSource("", "/Type/Page/MediaBox[0 0 3 100]") },
        [3],
      ],
      "a page that is there twice": [{ ...TREE, 2: "<</Kids[6 0 R 6 0 R]/Count 2>>" }, [3, 3]],
      "pages that are not objects": [{ ...TREE, 2: `<</Kids[${page(8, 2)}]/Count 1>>` }, [8]],
      "nothing usable in Kids": [
        {
          ...TREE,
          2: "<</Kids[0 0 R(3 0 R)]/Count 3/MediaBox[0 0 7 100]>>",
          6: "<</Type/Page/Parent 2 0 R>>",
        },
        [1, 2, 7],
      ],
      "no tree": [{ 1: "<</Type/Catalog/Pages 9 0 R>>", 4: page(4, 2), 5: page(5, 2) }, [4, 5]],
      "no catalog": [{ 4: page(4, 2), 5: page(5, 2) }, [4, 5]],
      "wrong parents": [
        { ...TREE, 4: page(1, 6, "/Rotate 0"), 5: page(2, 4, "/Rotate 0") },
        [1, 2, 3],
      ],
    };

    for (const [name, [objects, expected]] of Object.entries(cases)) {
      it(`are found and can be changed: ${name}`, () => {
        const pdf = loadPdf(makePdf({ objects }));

        expect(widths(pdf)).toEqual(expected);

        addPage(pdf, { size: { width: 50, height: 60 }, at: 1 });

        const saved = reload(pdf);

        expect(widths(saved)).toEqual(expected.toSpliced(1, 0, 50));

        removePage(saved, saved.pages[1]);
        expect(widths(reload(saved))).toEqual(expected);
      });

      // The pages were found, but the new file had the same damage
      it(`are in order in a new file: ${name}`, () => {
        const pdf = loadPdf(makePdf({ objects }));
        const { catalog } = loadPdf(savePdf(pdf));
        const pages = catalog.dict("Pages")!;

        expect(pages.name("Type")).toBe("Pages");
        expect(pages.number("Count")).toBe(expected.length);
        expect(leaves(pages).map(leaf => leaf.numbers("MediaBox")?.[2])).toEqual(expected);
      });
    }
  });

  // The pages are still in the file, and are looked for in damaged ones
  it("that were all removed do not come back", () => {
    const pdf = loadPdf(makePdf({ objects: TREE }), { onError() {} });

    for (let i = 0; i < 3; i++) {
      removePage(pdf, pdf.pages[0]);
    }

    expect(loadPdf(savePdf(pdf, { incremental: true })).pages).toHaveLength(0);
  });

  it("that were removed leave the file, also if a bookmark refers to them", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...TREE,
          1: "<</Pages 2 0 R/OpenAction[6 0 R/Fit]>>",
          6: page(3, 2, "/Contents 8 0 R"),
          8: streamSource("secret"),
        },
      }),
    );

    removePage(pdf, pdf.pages[2]);

    expect(textOf(savePdf(pdf, { objectStreams: false }))).not.toContain("secret");
  });
});

describe("a page", () => {
  const load = (entries: string): PdfPage =>
    loadPdf(makePdf({ objects: { ...ONE_PAGE, 3: `<</Type/Page/Parent 2 0 R${entries}>>` } }))
      .pages[0];

  it("has the size that viewers show", () => {
    const { width, height } = load("/MediaBox[0 0 200 100]/CropBox[10 20 110 80]/Rotate 90");

    expect([width, height]).toEqual([60, 100]);
  });

  it("has boxes that make sense, whatever the file says", () => {
    expect(load("/MediaBox[200 100 0 0]").mediaBox).toEqual({
      x: 0,
      y: 0,
      width: 200,
      height: 100,
    });
    expect(load("").width).toBe(612);
    expect(load("/MediaBox[0 0 0 0]").height).toBe(792);
    expect(load("/MediaBox[0 0 200 100]/CropBox[-50 -50 100 500]").cropBox).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
    expect(load("/MediaBox[0 0 200 100]/CropBox[500 500 600 600]").width).toBe(200);
    expect(load("/MediaBox[0 0 9 9]/TrimBox[1 1 8 8]").trimBox.width).toBe(7);
    expect(load("/MediaBox[0 0 9 9]").bleedBox.width).toBe(9);
  });

  it("has a rotation of 0, 90, 180 or 270", () => {
    const rotations = ["0", "90", "-90", "450", "/None"].map(
      value => load(`/Rotate ${value}`).rotation,
    );

    expect(rotations).toEqual([0, 90, 270, 90, 0]);

    // Kradat rounded them, but viewers show such a page as if it said nothing
    for (const value of ["45", "60", "89.9", "-45"]) {
      expect(load(`/Rotate ${value}`).rotation).toBe(0);
    }
  });

  it("can change its boxes and rotation", () => {
    const pdf = createPdf();
    const added = addPage(pdf);

    updatePage(added, { mediaBox: { x: 0, y: 0, width: 300, height: 200 } });
    updatePage(added, { cropBox: { x: 10, y: 10, width: 100, height: 50 } });
    updatePage(added, { rotation: 270 });

    const [saved] = reload(pdf).pages;

    expect([saved.width, saved.height, saved.rotation]).toEqual([50, 100, 270]);
    expect(saved.mediaBox.width).toBe(300);
  });

  // Numbers such as 200.7 came back as 200.70000000000002, and a signed file had a changed page
  it("stays the same with the values that it has", () => {
    const boxes =
      "/MediaBox[0.1 0.2 200.7 100.4]/CropBox[10.3 90.6 190.1 10.7]/TrimBox[11.1 11.2 80.6 80.1]";
    const file = makePdf({
      objects: { ...ONE_PAGE, 3: `<</Type/Page/Parent 2 0 R/Rotate -270${boxes}>>` },
    });
    const pdf = loadPdf(file);
    const [added] = pdf.pages;
    const { rotation, mediaBox, cropBox, trimBox, bleedBox } = added;
    const before = added.dict.clone();

    updatePage(added, { rotation, mediaBox, cropBox, trimBox });
    expect(sameValue(added.dict, before)).toBe(true);
    // It only takes this one from the crop box, and keeps it from now on
    updatePage(added, { bleedBox });
    updatePage(added, { cropBox: null });
    expect(added.bleedBox).toEqual(bleedBox);
  });

  // Viewers showed all of the page, or nothing
  it("has no box without an area, or beside the paper", () => {
    const pdf = createPdf();
    const added = addPage(pdf, { size: { width: 200, height: 100 } });
    const box = { x: 10, y: 10, width: 50, height: 50 };

    updatePage(added, { cropBox: box });

    for (const [changes, message] of [
      [{ mediaBox: { ...box, width: 0 } }, "The mediaBox of a page cannot be 0 × 50 at 10, 10"],
      [{ cropBox: { ...box, height: -5 } }, "The cropBox of a page cannot be 50 × -5 at 10, 10"],
      [{ cropBox: { ...box, x: 300 } }, "The cropBox of a page has to overlap the mediaBox"],
      [
        { mediaBox: { ...box, width: 20 }, trimBox: { ...box, x: 40 } },
        "The trimBox of a page has to overlap the mediaBox",
      ],
      [{ cropBox: 5 as never }, "The cropBox of a page cannot be"],
    ] as const) {
      expect(() => updatePage(added, changes)).toThrow(message);
      expect([added.mediaBox.width, added.cropBox]).toEqual([200, box]);
    }

    // Both at once
    updatePage(added, { cropBox: { ...box, x: 300 }, mediaBox: { ...box, x: 290 } });
    expect(reload(pdf).pages[0].cropBox.x).toBe(300);
  });

  // Only the crop box said what viewers show (14.11.2.1). So the others could not be written back
  it("has all boxes only as far as there is paper", () => {
    const boxes = "/TrimBox[300 300 400 400]/ArtBox[0 0 0 0]/BleedBox[-5 -5 250 50]";
    const file = makePdf({
      objects: {
        ...ONE_PAGE,
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/CropBox[10 10 90 90]${boxes}>>`,
      },
    });
    const [added] = loadPdf(file).pages;
    const { cropBox, trimBox, artBox, bleedBox } = added;

    expect([trimBox, artBox]).toEqual([cropBox, cropBox]);
    expect(bleedBox).toEqual({ x: 0, y: 0, width: 200, height: 50 });
    updatePage(added, { trimBox, artBox, bleedBox });
    expect([added.trimBox, added.artBox, added.bleedBox]).toEqual([trimBox, artBox, bleedBox]);
  });

  // Without an entry of its own, it had the part of the pages above again
  it("shows everything without a crop box, also if there is one for several pages", () => {
    const tree = { ...TREE, 3: TREE[3].replace("/Rotate 90", "/CropBox[1 1 2 2]") };
    const pdf = loadPdf(makePdf({ objects: { ...tree, 4: page(20, 3), 5: page(30, 3) } }));
    const [first, second] = pdf.pages;

    expect([first.cropBox.width, second.cropBox.width]).toEqual([1, 1]);
    updatePage(first, { cropBox: null });

    const again = reload(pdf);

    expect(again.pages.map(({ cropBox }) => cropBox.width).slice(0, 2)).toEqual([20, 1]);
    // It can get another one at the same time
    updatePage(second, { mediaBox: { x: 0, y: 0, width: 7, height: 8 }, cropBox: null });
    expect(second.cropBox).toEqual({ x: 0, y: 0, width: 7, height: 8 });
  });

  it("counts from the top left corner that viewers show", () => {
    // Corners of the crop box in the file: left 10, bottom 20, right 110, top 80
    const box = "/MediaBox[0 0 200 100]/CropBox[10 20 110 80]";
    const corners = [
      [0, { x: 10, y: 80 }, { x: 110, y: 20 }],
      [90, { x: 10, y: 20 }, { x: 110, y: 80 }],
      [180, { x: 110, y: 20 }, { x: 10, y: 80 }],
      [270, { x: 110, y: 80 }, { x: 10, y: 20 }],
    ] as const;

    for (const [rotation, topLeft, bottomRight] of corners) {
      const { matrix, width, height } = load(`${box}/Rotate ${rotation}`);

      expect(matrix.apply({ x: 0, y: 0 })).toEqual(topLeft);
      expect(matrix.apply({ x: width, y: height })).toEqual(bottomRight);
    }
  });

  it("is measured in points, also if the units of the file are larger", () => {
    // 2 x 3 inches, with 36 points for each unit
    const plan = load("/MediaBox[1 1 5 7]/UserUnit 36/Rotate 90");

    expect([plan.width, plan.height]).toEqual([216, 144]);
    expect(plan.matrix.apply({ x: 216, y: 144 })).toEqual({ x: 5, y: 7 });

    const usual = addPage(createPdf(), { size: { width: 216, height: 144 } });
    const copy = addPage(createPdf());
    const markup = { x: 72, y: 36, width: 36, height: 18 };
    const at = { x: 72, y: 36 };

    drawText(plan, { text: "Door", ...at });
    drawText(usual, { text: "Door", ...at });

    expect(drawPage(copy, { page: plan, x: 0, y: 0 })).toEqual({
      x: 0,
      y: 0,
      width: 216,
      height: 144,
    });

    for (const page of [plan, usual, copy]) {
      const [{ box, spans }] = extractText(page).lines;
      const [door] = extractText(usual).lines;

      expect(spans[0].fontSize).toBeCloseTo(12);
      expect(box.x).toBeCloseTo(72);
      expect(box.y).toBeCloseTo(door.box.y);
      expect(box.width).toBeCloseTo(door.box.width);
    }

    expect(addMarkup(plan, markup).box).toEqual(markup);
  });

  it("has the usual units if the file gives some that make no sense", () => {
    for (const unit of ["0", "-1", "/Two", "(3)"]) {
      expect(load(`/MediaBox[0 0 9 9]/UserUnit ${unit}`).width).toBe(9);
    }
  });
});

describe("addPagesFrom", () => {
  const source = (): PdfDocument =>
    loadPdf(
      makePdf({
        objects: {
          ...TREE,
          4: page(1, 3, "/Annots[8 0 R 9 0 R]/Contents 10 0 R"),
          8: "<</Subtype/Link/P 4 0 R/Dest[5 0 R/Fit]>>",
          9: "<</Subtype/Link/Dest[6 0 R/Fit]>>",
          10: streamSource("/F 9 Tf"),
        },
      }),
    );

  it("copies pages with everything they need", () => {
    const pdf = createPdf();

    addPage(pdf, { size: { width: 50, height: 50 } });

    const [copy] = addPagesFrom(pdf, source(), { pages: [0], at: 0 }).pages;

    expect(pdf.pages[0]).toBe(copy);
    expect(widths(pdf)).toEqual([100, 50]);

    const [saved] = reload(pdf).pages;

    expect(saved.rotation).toBe(90);
    expect(saved.dict.dict("Resources")?.dict("Font")?.text("F")).toBe("font");
    expect(textOf(saved.dict.stream("Contents")?.data ?? new Uint8Array(0))).toBe("/F 9 Tf");
  });

  it("copies all pages, in any order, or several times", () => {
    const pdf = createPdf();

    addPagesFrom(pdf, loadTree());
    addPagesFrom(pdf, loadTree(), { pages: [2, 0, 0], at: 1 });

    expect(widths(reload(pdf))).toEqual([1, 3, 1, 1, 2, 3]);
  });

  it("makes links lead to the copies, or nowhere", () => {
    const pdf = createPdf();

    addPagesFrom(pdf, source(), { pages: [0, 1] });

    const [first, second] = pdf.pages;
    const [toCopy, toMissing] = (first.dict.array("Annots") ?? []).map(
      item => (item as PdfRef).value as PdfDict,
    );

    expect(toCopy.raw("P")).toBe(first.ref);
    expect(toCopy.array("Dest")?.[0]).toBe(second.ref);
    expect(toMissing.array("Dest")?.[0]).toBeNull();
  });

  it("does not bring the other pages along", () => {
    const pdf = createPdf();

    addPagesFrom(pdf, source(), { pages: [0] });

    const saved = reload(pdf);
    const pages = saved.objects.numbers().filter(num => {
      const value = saved.objects.get(num);

      return value instanceof PdfDict && value.name("Type") === "Page";
    });

    expect(pages).toHaveLength(1);
  });

  // Copying page by page used to copy shared fonts and images again for each one
  it("shares what pages share, also between calls", () => {
    const pdf = createPdf();
    const from = loadPdf(
      makePdf({
        objects: {
          ...TREE,
          4: page(1, 3, "/Contents 8 0 R"),
          5: page(2, 3, "/Contents 8 0 R"),
          8: streamSource("/F 9 Tf"),
        },
      }),
    );

    addPagesFrom(pdf, from, { pages: [0] });
    addPagesFrom(pdf, from, { pages: [1] });

    const fonts = pdf.pages.map(({ dict }) => dict.dict("Resources")?.dict("Font")?.raw("F"));

    expect(fonts[0]).toBeInstanceOf(PdfRef);
    expect(fonts[0]).toBe(fonts[1]);
  });

  it("leaves the source as it was", () => {
    const from = source();

    addPagesFrom(createPdf(), from);

    expect(from.objects.changes().size).toBe(0);
  });

  it("copes with very long chains of objects", () => {
    const objects: Record<number, string> = { ...ONE_PAGE, 3: page(3, 2, "/First 10 0 R") };

    for (let num = 10; num < 20_000; num++) {
      objects[num] = `<</Next ${num + 1} 0 R>>`;
    }

    const pdf = createPdf();

    addPagesFrom(pdf, loadPdf(makePdf({ objects })));
    expect(pdf.objects.numbers().length).toBeGreaterThan(19_990);
  });
});

describe("extractPages", () => {
  it("makes a new document", () => {
    const pdf = loadTree();
    const extracted = reload(extractPages(pdf, [2, 1]));

    expect(widths(extracted)).toEqual([3, 2]);
    expect(widths(pdf)).toEqual([1, 2, 3]);
  });
});

describe("protection", () => {
  it("is set and removed", () => {
    const pdf = loadTree();

    expect(pdf.protection).toBeUndefined();
    protectPdf(pdf, { userPassword: "open", ownerPassword: "all", permissions: { print: false } });

    const file = savePdf(pdf);

    expect(() => loadPdf(file)).toThrow("needs a password");

    const opened = loadPdf(file, { password: "open" });

    expect(opened.protection?.isOwner).toBe(false);
    expect(opened.protection?.permissions.print).toBe(false);
    expect(opened.protection?.permissions.copy).toBe(true);
    expect(widths(opened)).toEqual([1, 2, 3]);

    // Stays unless it is removed
    expect(() => loadPdf(savePdf(opened))).toThrow("needs a password");

    unprotectPdf(opened);
    expect(loadPdf(savePdf(opened)).protection).toBeUndefined();
  });

  // Without XMP metadata, there was nothing to read, and nobody heard of it
  it("can leave the metadata readable", () => {
    const [messages, pdf] = [[] as string[], loadTree()];

    updateInfo(pdf, { title: "Readable title" });
    protectPdf(pdf, { userPassword: "open", plainMetadata: true });
    expect(textOf(savePdf(pdf))).toContain("Readable title");

    updateInfo(pdf, { title: "Other title" });
    expect(textOf(savePdf(pdf))).toContain("Other title");

    const old = createPdf({ onError: ({ message }) => messages.push(message) });
    const options = { userPassword: "open", plainMetadata: true, algorithm: "rc4-128" } as const;

    protectPdf(old, options);
    expect(messages).toEqual(["The metadata cannot be readable with the algorithm rc4-128"]);

    // Whoever caught the error had a protected document anyway
    const strict = createPdf();

    expect(() => protectPdf(strict, options)).toThrow("rc4-128");
    addPage(strict);
    expect(textOf(savePdf(strict))).not.toContain("/Encrypt");
  });

  it("cannot change in an update", () => {
    const pdf = loadTree();

    expect(pdf.canSaveIncrementally).toBe(true);
    // It protects nothing, and so changes nothing
    expect(() => protectPdf(pdf)).toThrow("Use a userPassword");
    expect(pdf.canSaveIncrementally).toBe(true);
    protectPdf(pdf, { userPassword: "secret" });
    expect(pdf.canSaveIncrementally).toBe(false);
    expect(() => savePdf(pdf, { incremental: true })).toThrow("protection has changed");
  });
});

describe("save", () => {
  it("leaves the original bytes alone if asked to", () => {
    const file = makePdf({ objects: TREE });
    const pdf = loadPdf(file);

    updatePage(pdf.pages[0], { rotation: 180 });

    const saved = savePdf(pdf, { incremental: true });

    expect(saved.subarray(0, file.length)).toEqual(file);
    expect(loadPdf(saved).pages[0].rotation).toBe(180);
    expect(createPdf().canSaveIncrementally).toBe(false);
  });

  it("only touches the nodes on the way to a page that was added", () => {
    const file = makePdf({ objects: TREE });
    const pdf = loadPdf(file);

    addPage(pdf, { at: 1 });

    expect([...pdf.objects.changes().keys()].toSorted((a, b) => a - b)).toEqual([2, 3, 8]);
  });

  it("does not break signatures, unless told to", () => {
    const signed = makePdf({
      objects: {
        ...TREE,
        1: "<</Pages 2 0 R/AcroForm<</SigFlags 3/Fields[8 0 R]>>>>",
        8: "<</T(group)/Kids[9 0 R]>>",
        9: "<</FT/Sig/T(name)/V 10 0 R>>",
        10: "<</Type/Sig/ByteRange[0 1 2 3]/Contents<00>>>",
      },
    });
    const told: string[] = [];
    const pdf = loadPdf(signed, { onError: ({ message }) => told.push(message) });

    updatePage(pdf.pages[0], { rotation: 90 });

    expect(pdf.isSigned).toBe(true);
    expect(savePdf(pdf).subarray(0, signed.length)).toEqual(signed);
    expect(told).toEqual([
      'The signature "group.name" does not allow these changes: page 1. Make these changes before the document is signed',
    ]);
    expect(savePdf(pdf, { incremental: false }).length).toBeLessThan(signed.length);
    expect(loadTree().isSigned).toBe(false);
  });

  it("looks for signatures only once in each field", () => {
    const levels = Array.from({ length: 28 }, (_, i) => i + 10);
    const objects = {
      ...TREE,
      1: "<</Pages 2 0 R/AcroForm<</SigFlags 3/Fields[10 0 R]>>>>",
      // Each level doubled the work
      ...Object.fromEntries(levels.map(i => [i, `<</Kids[${i + 1} 0 R ${i + 1} 0 R]>>`])),
    };

    expect(loadPdf(makePdf({ objects })).isSigned).toBe(false);
  });
});

describe("objects", () => {
  it("are there for everything else", () => {
    const pdf = newPdf();

    pdf.catalog.set("Data", new PdfStream(new PdfDict({ A: 1 }), bytesOf("data")));

    expect(reload(pdf).catalog.stream("Data")?.dict.number("A")).toBe(1);
  });
});
