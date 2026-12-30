/** The numbers of pages, and how they stay right when the pages change. */

import { makePdf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addPagesFrom } from "./add-pages-from";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { loadPdf } from "./load";
import { extractPages, mergePdfs } from "./merge";
import type { PageLabels } from "./page-labels";
import { addPage, movePage, removePage } from "./pages";
import { savePdf } from "./save";

const reload = (pdf: PdfDocument): PdfDocument => loadPdf(savePdf(pdf));

const labelsOf = (pdf: PdfDocument): string => pdf.pages.map(({ label }) => label).join(" ");

function withPages(count: number, labels: readonly PageLabels[] = []): PdfDocument {
  const pdf = createPdf();

  for (let i = 0; i < count; i++) {
    addPage(pdf, { size: { width: 200, height: 100 } });
  }

  pdf.pageLabels = labels;

  return pdf;
}

/** Three pages in front, and then a chapter */
const book = (): PdfDocument => withPages(6, [{ from: 0, style: "LowerRoman" }, { from: 3 }]);

/** A file with this number tree. More objects of it are 101, 102 and so on. */
function withTree(count: number, tree: string, ...objects: string[]): PdfDocument {
  const pages = Array.from({ length: count }, (_, i) => i + 3);

  return loadPdf(
    makePdf({
      objects: {
        1: `<</Type/Catalog/Pages 2 0 R/PageLabels ${tree}>>`,
        2: `<</Type/Pages/Count ${count}/Kids[${pages.map(num => `${num} 0 R`).join(" ")}]>>`,
        ...Object.fromEntries(
          pages.map(num => [num, "<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>"]),
        ),
        ...Object.fromEntries(objects.map((source, i) => [101 + i, source])),
      },
    }),
  );
}

describe("labels of pages", () => {
  it("count from 1 without anything else", () => {
    const pdf = withPages(3);

    expect(labelsOf(pdf)).toBe("1 2 3");
    expect(pdf.pageLabels).toEqual([]);
    expect(pdf.catalog.has("PageLabels")).toBe(false);
  });

  it("come back as they were", () => {
    const pdf = reload(
      withPages(7, [
        { from: 0, style: "None", prefix: "ปก" },
        { from: 1, style: "LowerRoman" },
        { from: 3 },
        { from: 5, style: "UpperAlpha", prefix: "A-", start: 3 },
      ]),
    );

    expect(labelsOf(pdf)).toBe("ปก i ii 1 2 A-C A-D");
    expect(pdf.pageLabels).toEqual([
      { from: 0, style: "None", prefix: "ปก", start: 1 },
      { from: 1, style: "LowerRoman", prefix: "", start: 1 },
      { from: 3, style: "Decimal", prefix: "", start: 1 },
      { from: 5, style: "UpperAlpha", prefix: "A-", start: 3 },
    ]);

    pdf.pageLabels = [];
    expect(labelsOf(reload(pdf))).toBe("1 2 3 4 5 6 7");
  });

  it("can be given in any order, and begin later", () => {
    const pdf = withPages(5, [
      { from: 4, style: "UpperRoman", start: 4 },
      { from: 2, prefix: "B" },
    ]);

    expect(labelsOf(pdf)).toBe("1 2 B1 B2 IV");
    // Every file needs one for the first page
    expect(pdf.pageLabels[0]).toEqual({ from: 0, style: "Decimal", prefix: "", start: 1 });
  });

  it("have all kinds of numbers", () => {
    const label = (style: PageLabels["style"], start: number): string =>
      withPages(1, [{ from: 0, style, start }]).pages[0].label;

    expect([1, 4, 9, 14, 40, 99, 444, 1994, 4000].map(n => label("LowerRoman", n))).toEqual([
      ...["i", "iv", "ix", "xiv", "xl", "xcix", "cdxliv", "mcmxciv", "mmmm"],
    ]);
    // "bb" comes after "aa", and not "ab" (Table 159)
    expect([1, 26, 27, 28, 53].map(n => label("LowerAlpha", n))).toEqual([
      ...["a", "z", "aa", "bb", "aaa"],
    ]);
    expect(label("UpperAlpha", 28)).toBe("BB");
    // This would be a text of a million letters
    expect(label("UpperRoman", 1e9)).toBe("1000000000");
  });

  it("cannot be what files cannot have", () => {
    const pdf = book();
    const code = "invalid-use";

    for (const labels of [
      [{ from: 6 }],
      [{ from: -1 }],
      [{ from: 0.5 }],
      [{ from: 0, start: 0 }],
      [{ from: 0, start: 1.5 }],
      [{ from: 1 }, { from: 1 }],
      [{ from: 0, style: "roman" as "None" }],
      [{ from: 0, style: "toString" as "None" }],
    ]) {
      let error: unknown;

      try {
        pdf.pageLabels = labels;
      } catch (caught) {
        error = caught;
      }

      expect((error as { code?: string }).code).toBe(code);
    }

    expect(labelsOf(pdf)).toBe("i ii iii 1 2 3");
  });
});

describe("labels in files", () => {
  it("can be in a tree with branches", () => {
    const pdf = withTree(
      5,
      "<</Kids[101 0 R 102 0 R]>>",
      "<</Limits[0 1]/Nums[0<</S/R>>1 103 0 R]>>",
      "<</Limits[3 3]/Nums[3<</S/D/St 10>>]>>",
      "<</P(Map)>>",
    );

    expect(labelsOf(pdf)).toBe("I Map Map 10 11");
  });

  it("can be damaged", () => {
    // In the wrong order, for pages that do not exist, without the first page, and in a circle
    const pdf = withTree(
      4,
      "101 0 R",
      "<</Kids[101 0 R 99 0 R null]/Nums[9<</S/A>>2<</S/r/St -5>>1<</S/D/P 7/St 5>>(x)<<>>0.5<</S/A>>-1<</S/A>>3]>>",
    );

    expect(labelsOf(pdf)).toBe("1 5 i ii");
    expect(pdf.pageLabels.map(({ from }) => from)).toEqual([0, 1, 2]);

    // What was read can be written
    pdf.pageLabels = [...pdf.pageLabels];
    expect(labelsOf(reload(pdf))).toBe("1 5 i ii");
    expect(labelsOf(withTree(2, "[1 2]"))).toBe("1 2");
  });

  it("are left out if they do not say anything", () => {
    // The pages from there on had no number at all
    for (const nothing of ["null", "99 0 R", "(x)"]) {
      const pdf = withTree(4, `<</Nums[0<</S/r>>2 ${nothing}]>>`);

      expect(labelsOf(pdf)).toBe("i ii iii iv");
      expect(pdf.pageLabels).toHaveLength(1);
    }

    expect(labelsOf(withTree(2, "<</Nums[0 null]>>"))).toBe("1 2");
  });

  it("are not for pages that are added", () => {
    // Nothing is numbered from the third page on, because there is none. A new one was "i"
    const tree = "<</Nums[2<</S/r>>]>>";
    const added = withTree(2, tree);
    const merged = withTree(2, tree);
    const numbered = withTree(2, "<</Nums[0<</S/A>>2<</S/r>>]>>");

    addPage(added);
    expect(labelsOf(added)).toBe("1 2 3");
    addPagesFrom(merged, withPages(1));
    expect(labelsOf(merged)).toBe("1 2 3");
    addPage(numbered);
    expect(labelsOf(numbered)).toBe("A B C");
  });

  it("belong to one document", () => {
    // This one is not in the file. It was the same object for all documents, and in all of them
    // the numbers were different after that
    const [first] = withTree(2, "<</Nums[1<</S/r>>]>>").pageLabels;

    // @ts-expect-error -- It changes nothing, so TypeScript says that one has to set all of them
    first.prefix = "X";
    expect(labelsOf(withPages(3, [{ from: 1, style: "LowerAlpha" }]))).toBe("1 a b");
  });
});

describe("labels of pages that change", () => {
  it("go on when a page is added", () => {
    const pdf = book();

    // At the place of the first page of the chapter, which is the second one then
    addPage(pdf, { at: 3 });
    expect(labelsOf(pdf)).toBe("i ii iii 1 2 3 4");
    addPage(pdf, { at: 0 });
    addPage(pdf);
    expect(labelsOf(pdf)).toBe("i ii iii iv 1 2 3 4 5");
    expect(pdf.pageLabels.map(({ from }) => from)).toEqual([0, 4]);
  });

  it("go on when a page is removed", () => {
    const pdf = book();
    const [, , , chapter, second] = pdf.pages;

    removePage(pdf, pdf.pages[1]);
    expect(labelsOf(pdf)).toBe("i ii 1 2 3");
    removePage(pdf, chapter);
    expect(second.label).toBe("1");
    expect(chapter.label).toBe("");
    removePage(pdf, pdf.pages[0]);
    removePage(pdf, pdf.pages[0]);
    // Nothing is left of the pages in front
    expect(labelsOf(pdf)).toBe("1 2");
    expect(pdf.pageLabels).toHaveLength(1);
    removePage(pdf, pdf.pages[0]);
    removePage(pdf, pdf.pages[0]);
    expect(pdf.catalog.has("PageLabels")).toBe(false);
  });

  it("are those of the pages around the place that a page is moved to", () => {
    const moved = (from: number, to: number): string => {
      const pdf = book();
      const names = new Map(pdf.pages.map((page, i) => [page, "abcDEF"[i]]));

      movePage(pdf, { page: pdf.pages[from], to });

      return pdf.pages.map(page => `${names.get(page)}${page.label}`).join(" ");
    };

    expect(moved(0, 1)).toBe("bi aii ciii D1 E2 F3");
    expect(moved(3, 4)).toBe("ai bii ciii E1 D2 F3");
    expect(moved(4, 3)).toBe("ai bii ciii E1 D2 F3");
    // To the end and to the start of what is in front, and to the first page of the chapter
    expect(moved(5, 2)).toBe("ai bii Fiii civ D1 E2");
    expect(moved(3, 0)).toBe("Di aii biii civ E1 F2");
    expect(moved(5, 3)).toBe("ai bii ciii F1 D2 E3");
    expect(moved(0, 3)).toBe("bi cii D1 a2 E3 F4");
    expect(moved(2, 5)).toBe("ai bii D1 E2 F3 c4");
    expect(moved(3, 3)).toBe("ai bii ciii D1 E2 F3");
  });

  it("end with the only page that has them", () => {
    const parts: PageLabels[] = [
      { from: 0, style: "None", prefix: "Cover" },
      { from: 1, style: "LowerRoman" },
      { from: 3, style: "None", prefix: "Map" },
      { from: 4 },
      { from: 5, style: "None", prefix: "Back" },
    ];
    const changed = (change: (pdf: PdfDocument) => void): string => {
      const pdf = withPages(6, parts);

      change(pdf);

      return labelsOf(reload(pdf));
    };

    expect(changed(pdf => movePage(pdf, { page: pdf.pages[3], to: 3 }))).toBe(
      "Cover i ii Map 1 Back",
    );
    expect(changed(pdf => removePage(pdf, pdf.pages[3]))).toBe("Cover i ii 1 Back");
    expect(changed(pdf => removePage(pdf, pdf.pages[5]))).toBe("Cover i ii Map 1");
    expect(
      changed(pdf => {
        removePage(pdf, pdf.pages[5]);
        addPage(pdf);
      }),
    ).toBe("Cover i ii Map 1 2");
    expect(changed(pdf => movePage(pdf, { page: pdf.pages[3], to: 1 }))).toBe(
      "Cover i ii iii 1 Back",
    );
    expect(changed(pdf => movePage(pdf, { page: pdf.pages[3], to: 4 }))).toBe(
      "Cover i ii 1 2 Back",
    );
    expect(changed(pdf => movePage(pdf, { page: pdf.pages[5], to: 2 }))).toBe(
      "Cover i ii iii Map 1",
    );
    expect(changed(pdf => movePage(pdf, { page: pdf.pages[0], to: 5 }))).toBe(
      "i ii Map 1 Back Back",
    );
  });

  it("go on in front of another part if someone asks for it", () => {
    const pdf = book();

    addPage(pdf, { at: 3, continuePageLabels: true });
    expect(labelsOf(pdf)).toBe("i ii iii iv 1 2 3");
    // There is nothing in front of the first page, and only one way at other places
    addPage(pdf, { at: 0, continuePageLabels: true });
    addPage(pdf, { at: 6, continuePageLabels: true });
    addPage(pdf, { continuePageLabels: true });
    expect(labelsOf(pdf)).toBe("i ii iii iv v 1 2 3 4 5");
  });

  it("can go on in the pages of another document", () => {
    const options = { continuePageLabels: true };
    const pdf = book();

    addPagesFrom(pdf, withPages(2), options);
    expect(labelsOf(pdf)).toBe("i ii iii 1 2 3 4 5");
    addPagesFrom(pdf, book(), { at: 1, pages: [0, 4], ...options });
    expect(labelsOf(reload(pdf))).toBe("i ii iii iv v 1 2 3 4 5");
    // The first document of all says how the pages are numbered
    expect(labelsOf(mergePdfs([book(), book()], options))).toBe("i ii iii 1 2 3 4 5 6 7 8 9");
    expect(labelsOf(mergePdfs([withPages(1), book()], options))).toBe("1 2 3 4 5 6 7");
    // Where a part begins, they go on with the one in front
    const other = book();

    addPagesFrom(other, book(), { at: 3, pages: [4, 5], ...options });
    expect(labelsOf(other)).toBe("i ii iii iv v 1 2 3");
  });

  it("begin with 1 in a new document if they are not kept", () => {
    expect(labelsOf(extractPages(book(), [4, 5], { keepPageLabels: false }))).toBe("1 2");
    expect(labelsOf(extractPages(book(), [4, 5], { keepPageLabels: true }))).toBe("2 3");
  });

  it("can begin with a page that was just added", () => {
    const pdf = createPdf();

    // Nobody knows how many pages there will be in front of a chapter
    for (const length of [2, 3, 1]) {
      const first = addPage(pdf);
      const prefix = `${pdf.pageLabels.length + 1}-`;

      pdf.pageLabels = [...pdf.pageLabels, { from: pdf.pages.indexOf(first), prefix }];

      for (let i = 1; i < length; i++) {
        addPage(pdf);
      }
    }

    expect(labelsOf(reload(pdf))).toBe("1-1 1-2 2-1 2-2 2-3 3-1");
  });

  it("stay as they were in another document", () => {
    const pdf = withPages(2);

    addPagesFrom(pdf, book(), { pages: [1, 2, 3, 5], at: 1 });
    expect(labelsOf(pdf)).toBe("1 ii iii 1 3 2");
    expect(labelsOf(reload(pdf))).toBe("1 ii iii 1 3 2");
    expect(labelsOf(extractPages(book(), [4, 5]))).toBe("2 3");
    expect(labelsOf(mergePdfs([book(), withPages(2), book()]))).toBe(
      "i ii iii 1 2 3 1 2 i ii iii 1 2 3",
    );
  });

  it("count all pages if no document has others", () => {
    // Many files say that they count from 1
    const pdf = mergePdfs([withPages(2), withPages(2, [{ from: 0 }])]);

    expect(labelsOf(pdf)).toBe("1 2 3 4");
    expect(pdf.catalog.has("PageLabels")).toBe(false);
    expect(labelsOf(extractPages(withPages(4, [{ from: 0 }]), [2, 3]))).toBe("1 2");
  });

  it("come along when a document gets its own pages again", () => {
    const pdf = book();

    addPagesFrom(pdf, pdf, { at: 1 });
    expect(labelsOf(pdf)).toBe("i i ii iii 1 2 3 ii iii 1 2 3");
  });
});
