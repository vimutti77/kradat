import { textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { PdfDocument } from "../document/document";
import type { PdfPage } from "../document/page";
import { pageContent } from "../document/page-content";
import { PdfError } from "../syntax/errors";
import type { TableOptions, TableRow } from "./table";

const newPage = () => PdfDocument.create().addPage({ size: { width: 300, height: 200 } });
const AT = { x: 10, y: 20 };
const right = { align: "right" } as const;

const linesOf = (page: PdfPage): string[] => page.readText().lines.map(({ text }) => text);
const widths = (table: { columns: ReadonlyArray<{ width: number }> }): number[] =>
  table.columns.map(({ width }) => Math.round(width));
const boxOf = (page: PdfPage, text: string) => page.readText().find(text)[0].box;

/** What is drawn besides texts, which are black */
function shapesOf(page: PdfPage): string[] {
  page.context.settle();

  return textOf(pageContent(page.dict))
    .split("\n")
    .filter(line => / (re|rg|RG|m|l|w)$|^[SBfh]$/.test(line) && line !== "0 0 0 rg");
}

describe("the columns of a table", () => {
  it("are as wide as their texts, with space around them", () => {
    const page = newPage();
    const table = page.drawTable(
      [
        ["A", "Hello"],
        ["Longer than that", "B"],
      ],
      { ...AT, padding: { x: 5, y: 3 } },
    );
    const { width, height } = PdfDocument.create().layoutText("Longer than that");

    expect(table.columns[0].x).toBe(10);
    expect(table.columns[0].width).toBeCloseTo(width + 10, 1);
    expect(table.columns[1].x).toBeCloseTo(10 + width + 10, 1);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0]).toEqual({ y: 20, height: height + 6 });
    expect(table.height).toBeCloseTo(2 * (height + 6), 5);
    expect(table.rest).toBeUndefined();
    // On one line each, although the columns are not wider than that
    expect(page.readText().lines).toHaveLength(2);
    expect(boxOf(page, "Hello").x).toBeCloseTo(table.columns[1].x + 5, 1);
  });

  it("share the width that there is", () => {
    const rows = [["1", "A text that is much too long to be on one line of the table", "Short"]];
    const page = newPage();

    // The narrow ones have what they need, and the wide one gets the rest
    const table = page.drawTable(rows, { ...AT, width: 200 });

    expect(table.width).toBeCloseTo(200, 5);
    expect(widths(table)).toEqual([19, 141, 41]);
    expect(page.readText().lines.length).toBeGreaterThan(2);
    expect(widths(page.drawTable(rows, { ...AT, width: 200, columns: [{ width: 50 }] }))).toEqual([
      50, 109, 41,
    ]);

    // With more than they need, wide ones get more of it
    const [a, b] = widths(page.drawTable([["A", "Hello you"]], { ...AT, width: 200 }));

    expect(a + b).toBe(200);
    expect(b).toBeGreaterThan(2 * a);
  });

  it("have room for cells that go over several of them", () => {
    const page = newPage();
    const rows: TableRow[] = [
      ["1", "2", "3"],
      [{ text: "All of them together", span: 3 }],
      [{ text: "Total", span: 2, ...right }, "9"],
    ];
    const table = page.drawTable(rows, AT);
    const { width } = PdfDocument.create().layoutText("All of them together");

    expect(table.columns).toHaveLength(3);
    expect(table.width).toBeCloseTo(width + 12, 1);
    expect(page.readText().lines).toHaveLength(3);

    const total = boxOf(page, "Total");

    expect(total.x + total.width).toBeCloseTo(table.columns[2].x - 6, 1);
    // As far as there are columns
    expect(page.drawTable([["1", "2"], [{ text: "", span: Infinity }]], AT).columns).toHaveLength(
      2,
    );
  });
});

describe("the look of a table", () => {
  const rows = [
    ["Water", "1"],
    ["Cups", "200"],
  ];

  it("comes from the cell, the head, the column and the table, in this order", () => {
    const page = newPage();

    page.drawTable([["a", "b", { text: "c", size: 5 }]], {
      ...{ ...AT, head: ["d", "e", { text: "f", size: 6 }], size: 10 },
      ...{ columns: [{}, { size: 8 }, { size: 8 }], headStyle: { size: 9 } },
    });

    const sizes = page
      .readText()
      .lines.flatMap(({ spans }) => spans)
      .map(({ text, fontSize }) => [text.trim(), fontSize]);

    expect(Object.fromEntries(sizes)).toEqual({ a: 10, b: 8, c: 5, d: 9, e: 9, f: 6 });
  });

  it("has a bold head and lines between the rows, if there is nothing about it", () => {
    const page = newPage();
    const table = page.drawTable(rows, {
      ...{ ...AT, head: ["Name", "Count"], headStyle: { color: "#000" }, columns: [{}, right] },
    });
    const [head] = page.readText().lines;
    const [first, second] = table.rows;
    const count = boxOf(page, "200");

    expect(head.spans[0].fontName).toBe("Helvetica-Bold");
    expect(count.x + count.width).toBeCloseTo(10 + table.width - 6, 1);
    expect(shapesOf(page).filter(line => line.endsWith(" m"))).toEqual([
      `10 ${first.y} m`,
      `10 ${second.y} m`,
    ]);
    // A font of the table is also that of the head
    page.drawTable([], { x: 10, y: 150, head: ["Times"], font: "Times-Roman" });
    expect(page.readText().lines.at(-1)?.spans[0].fontName).toBe("Times-Roman");
  });

  it("can have a grid, which does not go through wide cells", () => {
    const page = newPage();
    const wide = [{ text: "x", span: 2 }];
    const options = { ...AT, columns: [{ width: 20 }, { width: 30 }], padding: 0, size: 10 };

    page.drawTable([wide, ["a", "b"]], { ...options, lines: "grid", stroke: "#f00" });

    const [{ y, height }, second] = page.drawTable([wide, ["a", "b"]], {
      ...{ ...options, lines: "none" },
    }).rows;

    expect(shapesOf(page)).toEqual([
      ...["1 0 0 RG", "0.5 w", `10 ${second.y} m`, `60 ${second.y} l`],
      ...[`10 ${y} m`, `60 ${y} l`, `60 ${y + 2 * height} l`, `10 ${y + 2 * height} l`, "h"],
      ...[`30 ${second.y} m`, `30 ${second.y + height} l`, "S"],
    ]);
  });

  it("has areas of one color in one piece", () => {
    const page = newPage();
    const { rows: places } = page.drawTable([...rows, ["Rent", { text: "9", fill: "#00f" }]], {
      ...{ ...AT, head: ["a", "b"], headStyle: { fill: "#0f0" }, stripe: "#f00", lines: "none" },
      columns: [{ width: 20 }, { width: 30 }],
      ...{ padding: 0, size: 5 },
    });
    const { height } = places[0];

    // Viewers show the page between two areas that touch
    expect(shapesOf(page)).toEqual([
      ...["0 1 0 rg", `10 20 50 ${height} re`, "f"],
      ...["1 0 0 rg", `10 ${places[1].y} 50 ${height} re`, "f"],
      ...["0 0 1 rg", `30 ${places[2].y} 30 ${height} re`, "f"],
    ]);
  });
});

describe("a table over several pages", () => {
  const options: TableOptions = { ...AT, head: ["No.", "Name"], height: 150 };

  /** Draw a table on as many pages as it takes */
  function drawAll(rows: TableRow[], options: TableOptions): PdfPage[] {
    const pdf = PdfDocument.create();
    const size = { width: 300, height: 200 };
    let page = pdf.addPage({ size });
    let table = page.drawTable(rows, options);

    while (table.rest && pdf.pages.length < 50) {
      page = pdf.addPage({ size });
      table = page.drawTable(table.rest, options);
    }

    return [...pdf.pages];
  }

  it("goes on with the rest, below the same head", () => {
    const names = Array.from({ length: 20 }, (_, i) => `Name ${i + 1}`);
    const pages = drawAll(
      names.map((name, i) => [`${i + 1}`, i === 15 ? `${name} is the longest of all` : name]),
      { ...options, stripe: "#f00", lines: "none" },
    );
    const texts = pages.map(linesOf);

    expect(texts).toHaveLength(4);
    expect(texts.map(([head]) => head)).toEqual(Array(4).fill("No. Name"));
    expect(texts.flatMap(lines => lines.slice(1)).map(line => line.split(" ")[0])).toEqual(
      names.map((_, i) => `${i + 1}`),
    );
    // All pages know the longest text, which is on the third
    expect(new Set(pages.map(page => boxOf(page, "Name").x)).size).toBe(1);

    // The colors go on as well: every second one is red, so 5 rows begin with another one each time
    const isRed = pages.map(page => {
      const [first] = shapesOf(page).filter(line => line.endsWith(" re"));

      return Number(first.split(" ")[1]) < 45;
    });

    expect(texts[0]).toHaveLength(6);
    expect(isRed).toEqual([false, true, false, true]);
  });

  it("leaves everything to the next page if not even one row fits", () => {
    const page = newPage();
    const table = page.drawTable([["1", "Name"]], { ...options, height: 40 });

    expect([table.height, table.rows.length, table.rest?.rows.length]).toEqual([0, 0, 1]);
    // A head alone would say nothing
    expect(page.readText().text).toBe("");
  });

  it("divides a row that is too high for a page", () => {
    const words = Array.from({ length: 200 }, (_, i) => `word${i}`);
    const rows = [
      ["1", words.join(" ")],
      ["2", "after"],
    ];

    // It went on with new pages forever, also in a table that is not as high as half of a page
    for (const height of [150, 60]) {
      const pages = drawAll(rows, { ...options, width: 280, height, stripe: "#f00" });
      const lines = pages.flatMap(page => linesOf(page).slice(1));

      expect(pages.length).toBeLessThan(50);
      expect(lines.join(" ")).toBe(`1 ${words.join(" ")} 2 after`);
    }
  });

  it("measures again if the next page has another width", () => {
    const page = newPage();
    const rows = Array.from({ length: 9 }, () => ["a", "b"]);
    const { rest } = page.drawTable(rows, { ...options, width: 200 });

    expect(rest && page.drawTable(rest, { ...options, width: 100 }).width).toBeCloseTo(100, 5);
  });
});

it("cannot be drawn if there is no space for it", () => {
  const page = newPage();
  const rows = [["a", "b"]];

  for (const options of [
    { width: 10 },
    { width: 100, columns: [{ width: 200 }] },
    { padding: -1 },
    { strokeWidth: -1, lines: "grid" },
  ] as const) {
    expect(() => page.drawTable(rows, { ...AT, ...options })).toThrow(PdfError);
  }

  expect(page.drawTable([], AT)).toEqual({
    ...{ width: 0, height: 0, columns: [], rows: [], rest: undefined },
  });
});
