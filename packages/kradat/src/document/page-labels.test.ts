/** The numbers of pages, and how they stay right when the pages change. */

import { makePdf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { PdfDocument } from "./document";
import type { PageLabels } from "./page-labels";

const reload = (pdf: PdfDocument): PdfDocument => PdfDocument.load(pdf.save());

const labelsOf = (pdf: PdfDocument): string => pdf.pages.map(({ label }) => label).join(" ");

function withPages(count: number, labels: readonly PageLabels[] = []): PdfDocument {
  const pdf = PdfDocument.create();

  for (let i = 0; i < count; i++) {
    pdf.addPage({ size: { width: 200, height: 100 } });
  }

  pdf.pageLabels = labels;

  return pdf;
}

/** Three pages in front, and then a chapter */
const book = (): PdfDocument => withPages(6, [{ from: 0, style: "LowerRoman" }, { from: 3 }]);

/** A file with this number tree. More objects of it are 101, 102 and so on. */
function withTree(count: number, tree: string, ...objects: string[]): PdfDocument {
  const pages = Array.from({ length: count }, (_, i) => i + 3);

  return PdfDocument.load(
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

describe("labels of pages that do not exist yet", () => {
  const add = (pdf: PdfDocument, count: number): string => {
    for (let i = 0; i < count; i++) {
      pdf.addPage();
    }

    return labelsOf(pdf);
  };

  it("wait for them", () => {
    const pdf = withPages(0, [
      { from: 0, style: "LowerRoman" },
      { from: 2 },
      { from: 5, prefix: "A-" },
    ]);

    expect(pdf.pageLabels.map(({ from }) => from)).toEqual([0, 2, 5]);
    expect(add(pdf, 4)).toBe("i ii 1 2");
    expect(pdf.pageLabels.map(({ from }) => from)).toEqual([0, 2, 5]);
    // The file only has those of its pages, and the document goes on
    expect(reload(pdf).pageLabels.map(({ from }) => from)).toEqual([0, 2]);
    expect(add(pdf, 3)).toBe("i ii 1 2 3 A-1 A-2");
    expect(labelsOf(reload(pdf))).toBe("i ii 1 2 3 A-1 A-2");
  });

  it("can be the only ones", () => {
    const pdf = withPages(1, [{ from: 2, style: "UpperAlpha" }]);

    expect(labelsOf(pdf)).toBe("1");
    expect(pdf.catalog.has("PageLabels")).toBe(false);
    expect(add(pdf, 3)).toBe("1 2 A B");
    pdf.pageLabels = [{ from: 9 }];
    pdf.pageLabels = [];
    expect(add(pdf, 7)).toBe("1 2 3 4 5 6 7 8 9 10 11");
  });

  it("wait longer if a page comes in front of others, and shorter if one is removed", () => {
    const labels: PageLabels[] = [{ from: 0, style: "LowerRoman" }, { from: 3 }];
    const longer = withPages(2, labels);
    const shorter = withPages(2, labels);
    const moved = withPages(2, labels);

    longer.addPage({ at: 0 });
    expect(add(longer, 2)).toBe("i ii iii iv 1");
    shorter.removePage(0);
    expect(add(shorter, 2)).toBe("i ii 1");
    moved.movePage(0, 1);
    expect(add(moved, 2)).toBe("i ii iii 1");
  });

  it("are also for pages of another document", () => {
    const pdf = withPages(0, [{ from: 0, style: "LowerRoman" }, { from: 3 }]);

    pdf.addPagesFrom(withPages(2));
    pdf.addPagesFrom(withPages(4, [{ from: 0, style: "UpperAlpha" }]));
    // The first page of the second document is still in front of the chapter, but keeps its number
    expect(labelsOf(pdf)).toBe("i ii A 1 2 3");
    pdf.pageLabels = [{ from: 0 }, { from: 8, style: "UpperAlpha" }];
    pdf.addPagesFrom(book(), { at: 1 });
    expect(pdf.pageLabels.at(-1)?.from).toBe(14);
    // What is planned also comes before a part that begins later in the other document
    pdf.pageLabels = [{ from: 0 }, { from: 13, style: "UpperAlpha" }];
    pdf.addPagesFrom(book());
    expect(labelsOf(pdf).slice(-14)).toBe("12 i A B C D E");
  });

  it("only change when they are set", () => {
    const pdf = withPages(1, [{ from: 0 }, { from: 1 }]);

    for (const labels of pdf.pageLabels) {
      labels.prefix = "X";
    }

    expect(add(pdf, 1)).toBe("1 1");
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

    added.addPage();
    expect(labelsOf(added)).toBe("1 2 3");
    merged.addPagesFrom(withPages(1));
    expect(labelsOf(merged)).toBe("1 2 3");
    numbered.addPage();
    expect(labelsOf(numbered)).toBe("A B C");
  });

  it("belong to one document", () => {
    // This one is not in the file. It was the same object for all documents, and in all of them
    // the numbers were different after that
    const [first] = withTree(2, "<</Nums[1<</S/r>>]>>").pageLabels;

    first.prefix = "X";
    expect(labelsOf(withPages(3, [{ from: 1, style: "LowerAlpha" }]))).toBe("1 a b");
  });
});

describe("labels of pages that change", () => {
  it("go on when a page is added", () => {
    const pdf = book();

    // At the place of the first page of the chapter, which is the second one then
    pdf.addPage({ at: 3 });
    expect(labelsOf(pdf)).toBe("i ii iii 1 2 3 4");
    pdf.addPage({ at: 0 });
    pdf.addPage();
    expect(labelsOf(pdf)).toBe("i ii iii iv 1 2 3 4 5");
    expect(pdf.pageLabels.map(({ from }) => from)).toEqual([0, 4]);
  });

  it("go on when a page is removed", () => {
    const pdf = book();
    const [, , , chapter, second] = pdf.pages;

    pdf.removePage(1);
    expect(labelsOf(pdf)).toBe("i ii 1 2 3");
    pdf.removePage(chapter);
    expect(second.label).toBe("1");
    expect(chapter.label).toBe("");
    pdf.removePage(0);
    pdf.removePage(0);
    // Nothing is left of the pages in front
    expect(labelsOf(pdf)).toBe("1 2");
    expect(pdf.pageLabels).toHaveLength(1);
    pdf.removePage(0);
    pdf.removePage(0);
    expect(pdf.catalog.has("PageLabels")).toBe(false);
  });

  it("are those of the pages around the place that a page is moved to", () => {
    const moved = (from: number, to: number): string => {
      const pdf = book();
      const names = new Map(pdf.pages.map((page, i) => [page, "abcDEF"[i]]));

      pdf.movePage(from, to);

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

    expect(changed(pdf => pdf.movePage(3, 3))).toBe("Cover i ii Map 1 Back");
    expect(changed(pdf => pdf.removePage(3))).toBe("Cover i ii 1 Back");
    expect(changed(pdf => pdf.removePage(5))).toBe("Cover i ii Map 1");
    expect(
      changed(pdf => {
        pdf.removePage(5);
        pdf.addPage();
      }),
    ).toBe("Cover i ii Map 1 2");
    expect(changed(pdf => pdf.movePage(3, 1))).toBe("Cover i ii iii 1 Back");
    expect(changed(pdf => pdf.movePage(3, 4))).toBe("Cover i ii 1 2 Back");
    expect(changed(pdf => pdf.movePage(5, 2))).toBe("Cover i ii iii Map 1");
    expect(changed(pdf => pdf.movePage(0, 5))).toBe("i ii Map 1 Back Back");
  });

  it("go on in front of another part if someone asks for it", () => {
    const pdf = book();

    pdf.addPage({ at: 3, continueLabels: true });
    expect(labelsOf(pdf)).toBe("i ii iii iv 1 2 3");
    // There is nothing in front of the first page, and only one way at other places
    pdf.addPage({ at: 0, continueLabels: true });
    pdf.addPage({ at: 6, continueLabels: true });
    pdf.addPage({ continueLabels: true });
    expect(labelsOf(pdf)).toBe("i ii iii iv v 1 2 3 4 5");
  });

  it("can go on in the pages of another document", () => {
    const options = { continueLabels: true };
    const pdf = book();

    pdf.addPagesFrom(withPages(2), options);
    expect(labelsOf(pdf)).toBe("i ii iii 1 2 3 4 5");
    pdf.addPagesFrom(book(), { at: 1, pages: [0, 4], ...options });
    expect(labelsOf(reload(pdf))).toBe("i ii iii iv v 1 2 3 4 5");
    // The first document of all says how the pages are numbered
    expect(labelsOf(PdfDocument.merge([book(), book()], options))).toBe(
      "i ii iii 1 2 3 4 5 6 7 8 9",
    );
    expect(labelsOf(PdfDocument.merge([withPages(1), book()], options))).toBe("1 2 3 4 5 6 7");
    // Where a part begins, they go on with the one in front
    const other = book();

    other.addPagesFrom(book(), { at: 3, pages: [4, 5], ...options });
    expect(labelsOf(other)).toBe("i ii iii iv v 1 2 3");
  });

  it("begin with 1 in a new document if they are not kept", () => {
    expect(labelsOf(book().extractPages([4, 5], { keepLabels: false }))).toBe("1 2");
    expect(labelsOf(book().extractPages([4, 5], { keepLabels: true }))).toBe("2 3");
  });

  it("stay as they were in another document", () => {
    const pdf = withPages(2);

    pdf.addPagesFrom(book(), { pages: [1, 2, 3, 5], at: 1 });
    expect(labelsOf(pdf)).toBe("1 ii iii 1 3 2");
    expect(labelsOf(reload(pdf))).toBe("1 ii iii 1 3 2");
    expect(labelsOf(book().extractPages([4, 5]))).toBe("2 3");
    expect(labelsOf(PdfDocument.merge([book(), withPages(2), book()]))).toBe(
      "i ii iii 1 2 3 1 2 i ii iii 1 2 3",
    );
  });

  it("count all pages if no document has others", () => {
    // Many files say that they count from 1
    const pdf = PdfDocument.merge([withPages(2), withPages(2, [{ from: 0 }])]);

    expect(labelsOf(pdf)).toBe("1 2 3 4");
    expect(pdf.catalog.has("PageLabels")).toBe(false);
    expect(labelsOf(withPages(4, [{ from: 0 }]).extractPages([2, 3]))).toBe("1 2");
  });

  it("come along when a document gets its own pages again", () => {
    const pdf = book();

    pdf.addPagesFrom(pdf, { at: 1 });
    expect(labelsOf(pdf)).toBe("i i ii iii 1 2 3 ii iii 1 2 3");
  });
});
