import { makePng, textOf } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { getAnnotations } from "../annotations/annotation";
import { createPdf, type CreatePdfOptions } from "../document/create";
import type { PdfPage } from "../document/page";
import { pageContent } from "../document/page-content";
import { addPage } from "../document/pages";
import { PdfStream } from "../syntax/values";
import { findText, readText } from "../text/read-text";
import type { Canvas } from "./canvas";
import { drawGroup } from "./draw-group";
import { drawImage, drawStamp } from "./draw-image";
import { drawEllipse, drawLine, drawRectangle } from "./draw-shapes";
import { drawText, layoutText } from "./draw-text";
import { createStamp } from "./stamp";
import {
  drawTable,
  type DrawTableOptions,
  type TableCell,
  type TableLayout,
  type TableRow,
} from "./table";

const SIZE = { width: 300, height: 200 };
const AT = { x: 10, y: 20 };
const RIGHT = { align: "right" } as const;
/** Without space around the texts, a line is as high as its size */
const PLAIN = { ...AT, padding: 0, size: 10, lineHeight: 1 };

/** With space between the columns, and no lines */
const PAGED = { ...PLAIN, width: 200, lines: "none" } as const;

const newPage = (options?: CreatePdfOptions): PdfPage =>
  addPage(createPdf(options), { size: SIZE });

const linesOf = (page: PdfPage): string[] => readText(page).lines.map(({ text }) => text);
const wordsOf = (page: PdfPage): string => linesOf(page).join(" ").replace(/\s+/g, " ").trim();
const widthsOf = ({ columns }: TableLayout): number[] =>
  columns.map(({ width }) => Math.round(width));
const heightsOf = ({ rows }: TableLayout): number[] => rows.map(({ height }) => Math.round(height));
const boxOf = (page: PdfPage, text: string) => findText(page, text)[0].box;
const widthOf = (text: string): number => layoutText(createPdf(), text).width;
const count = (length: number): string[] => Array.from({ length }, (_, i) => `w${i}`);

/** What is drawn besides texts, which are black */
function shapesOf(page: PdfPage): string[] {
  page.context.settle();

  return textOf(pageContent(page.dict))
    .split("\n")
    .filter(line => / (re|rg|RG|m|l|w)$|^[SBfh]$/.test(line) && line !== "0 0 0 rg");
}

/** Draw a table on as many pages as it takes */
function drawAll(
  rows: readonly TableRow[],
  options: DrawTableOptions,
  pdf = createPdf(),
): { pages: PdfPage[]; tables: TableLayout[] } {
  const tables = [drawTable(addPage(pdf, { size: SIZE }), rows, options)];

  for (let rest = tables[0].rest; rest && tables.length < 50; rest = tables.at(-1)?.rest) {
    tables.push(drawTable(addPage(pdf, { size: SIZE }), rest, options));
  }

  return { pages: [...pdf.pages], tables };
}

const { NODE_ENV } = process.env;
const { warn } = console;
let warnings: string[] = [];

beforeEach(() => {
  warnings = [];
  console.warn = (text: string) => warnings.push(text);
});

afterEach(() => {
  console.warn = warn;
  process.env.NODE_ENV = NODE_ENV;
});

describe("the columns of a table", () => {
  it("are as wide as their texts, with space around them", () => {
    const page = newPage();
    const table = drawTable(
      page,
      {
        rows: [
          ["A", "Hello"],
          ["Longer than that", "B"],
        ],
        ...AT,
      },
      { padding: { x: 5, y: 3 } },
    );
    const { width, height } = layoutText(createPdf(), "Longer than that");

    expect(table.columns[0].x).toBe(10);
    expect(table.columns[0].width).toBeCloseTo(width + 10, 1);
    expect(table.columns[1].x).toBeCloseTo(10 + width + 10, 1);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0]).toEqual({ y: 20, height: height + 6 });
    expect(table.height).toBeCloseTo(2 * (height + 6), 5);
    expect(table.rest).toBeUndefined();
    // On one line each, although the columns are not wider than that
    expect(readText(page).lines).toHaveLength(2);
    expect(boxOf(page, "Hello").x).toBeCloseTo(table.columns[1].x + 5, 1);
  });

  it("share the width that there is", () => {
    const rows = [["1", "A text that is much too long to be on one line of the table", "Short"]];
    const page = newPage();

    // The narrow ones have what they need, and the wide one gets the rest
    const table = drawTable(page, { rows, ...AT }, { width: 200 });

    expect(table.width).toBeCloseTo(200, 5);
    expect(widthsOf(table)).toEqual([19, 141, 41]);
    expect(readText(page).lines.length).toBeGreaterThan(2);
    expect(
      widthsOf(drawTable(page, { rows, ...AT }, { width: 200, columns: [{ width: 50 }] })),
    ).toEqual([50, 109, 41]);

    // With more than they need, wide ones get more of it
    const [a, b] = widthsOf(drawTable(page, { rows: [["A", "Hello you"]], ...AT }, { width: 200 }));

    expect(a + b).toBe(200);
    expect(b).toBeGreaterThan(2 * a);
  });

  it("are not narrower than their longest word, if others have space", () => {
    const mail = "somchai.jaidee@example.com";
    const text = "Many short words that can be on as many lines as they need to be";
    const page = newPage();
    const table = drawTable(page, { rows: [[text, mail, text]], ...AT }, { width: 280 });

    // It was divided in the middle, because each column got the same
    expect(linesOf(page).join(" ")).toContain(mail);
    expect(table.columns[1].width).toBeCloseTo(widthOf(mail) + 12, 1);
    expect(table.columns[0].width).toBeCloseTo(table.columns[2].width, 5);
    expect(table.width).toBeCloseTo(280, 5);

    // With less than that, there is still a letter in each line
    const narrow = drawTable(
      page,
      { rows: [["Hippopotamus", "Rhinoceros"]], ...AT },
      { width: 60 },
    );

    expect(narrow.width).toBeCloseTo(60, 5);
    expect(Math.min(...widthsOf(narrow))).toBeGreaterThan(23);
  });

  it("have a place also if the size of the text is none", () => {
    process.env.NODE_ENV = "production";

    const rows = [["Longer than the table", "Longer than the table"]];
    const table = drawTable(
      newPage(),
      { rows, x: PLAIN.x, y: PLAIN.y },
      { padding: PLAIN.padding, lineHeight: PLAIN.lineHeight, size: Number.NaN, width: 30 },
    );

    expect(widthsOf(table)).toEqual([15, 15]);
    expect(warnings).toHaveLength(1);
  });

  it("have room for cells that go over several of them", () => {
    const page = newPage();
    const table = drawTable(page, {
      rows: [
        ["1", "2", "3"],
        [{ text: "All of them together", colSpan: 3 }],
        [{ text: "Total", colSpan: 2, ...RIGHT }, "9"],
      ],
      ...AT,
    });

    expect(table.columns).toHaveLength(3);
    expect(table.width).toBeCloseTo(widthOf("All of them together") + 12, 1);
    expect(readText(page).lines).toHaveLength(3);

    const total = boxOf(page, "Total");

    expect(total.x + total.width).toBeCloseTo(table.columns[2].x - 6, 1);
    // As far as there are columns
    expect(
      drawTable(page, { rows: [["1", "2"], [{ colSpan: Infinity }]], ...AT }).columns,
    ).toHaveLength(2);
    expect(drawTable(page, { rows: [[{ colSpan: 1e9 }]], ...AT }).columns).toHaveLength(1000);
  });

  it("go from right to left with that direction", () => {
    const page = newPage();
    const { columns, width } = drawTable(
      page,
      {
        rows: [
          ["one", "two", "three"],
          ["four", { text: "wide", colSpan: 2, fill: "#f00" }],
        ],
        x: PLAIN.x,
        y: PLAIN.y,
      },
      {
        padding: PLAIN.padding,
        size: PLAIN.size,
        lineHeight: PLAIN.lineHeight,
        direction: "rtl",
        width: 150,
      },
    );

    expect(columns[0].x + columns[0].width).toBeCloseTo(10 + width, 5);
    expect(columns[1].x + columns[1].width).toBeCloseTo(columns[0].x, 5);
    expect(columns[2].x).toBeCloseTo(10, 5);
    expect(linesOf(page)[0]).toBe("three two one");

    // Below the second and the third one, with the line at its right side
    const [area] = shapesOf(page).filter(line => line.endsWith(" re"));
    const [x, y, areaWidth] = area.split(" ").map(Number);
    const edge = columns[0].x;

    expect([x, y]).toEqual([10, 30]);
    expect(areaWidth).toBeCloseTo(edge - 10, 3);
    expect(
      shapesOf(page)
        .filter(line => line.endsWith(" 40 l"))
        .at(-1),
    ).toMatch(/ 40 l$/);
    expect(Number(shapesOf(page).at(-2)?.split(" ")[0])).toBeCloseTo(columns[1].x, 3);
  });
});

describe("the cells of a table", () => {
  it("can be numbers, or empty", () => {
    const page = newPage();
    const table = drawTable(page, {
      rows: [[5, 0, 1.5, 12n], [null, undefined, "", { text: 7 }], [{}, { text: null }], []],
      ...AT,
    });

    expect(linesOf(page)).toEqual(["5 0 1.5 12", "7"]);
    // Rows without a text are as high as the others. One without cells had only the space around them
    expect(new Set(heightsOf(table)).size).toBe(1);
  });

  it("are at least as high as the caller wants", () => {
    const page = newPage();
    const heights = (rows: TableRow[], options: Partial<DrawTableOptions>) =>
      heightsOf(
        drawTable(
          page,
          { rows, x: PLAIN.x, y: PLAIN.y },
          {
            padding: PLAIN.padding,
            size: PLAIN.size,
            lineHeight: PLAIN.lineHeight,
            width: 100,
            ...options,
          },
        ),
      );

    expect(heights([["a"], [], ["a\nb\nc\nd"]], { minHeight: 30 })).toEqual([30, 30, 40]);
    expect(heights([["a", { minHeight: 25 }], ["a"]], {})).toEqual([25, 10]);
    expect(heights([["a", "b"]], { columns: [{}, { minHeight: 15 }] })).toEqual([15]);
    // With the space around the text
    expect(heights([["a"]], { minHeight: 30, padding: 5 })).toEqual([30]);
  });

  it("have their text at the top, in the middle, or at the bottom", () => {
    const page = newPage();

    drawTable(
      page,
      {
        rows: [
          [
            "a\nb\nc",
            "top",
            { text: "middle", verticalAlign: "middle" },
            { text: "bottom", verticalAlign: "bottom" },
          ],
        ],
        x: PLAIN.x,
        y: PLAIN.y,
      },
      { padding: PLAIN.padding, size: PLAIN.size, lineHeight: PLAIN.lineHeight },
    );
    drawTable(
      page,
      { rows: [["a\nb\nc", "low"]], x: PLAIN.x, y: 100 },
      {
        padding: PLAIN.padding,
        size: PLAIN.size,
        lineHeight: PLAIN.lineHeight,
        verticalAlign: "bottom",
      },
    );

    const top = boxOf(page, "top").y;

    expect(boxOf(page, "middle").y).toBeCloseTo(top + 10, 5);
    expect(boxOf(page, "bottom").y).toBeCloseTo(top + 20, 5);
    expect(boxOf(page, "low").y).toBeCloseTo(top + 100, 5);
  });

  it("take several rows, and the rows below leave them out", () => {
    const page = newPage();
    const table = drawTable(
      page,
      {
        rows: [
          [{ text: "A", rowSpan: 2 }, "B", { text: "C", rowSpan: Infinity }],
          ["D"],
          ["E", "F"],
        ],
        x: PLAIN.x,
        y: PLAIN.y,
      },
      {
        padding: PLAIN.padding,
        size: PLAIN.size,
        lineHeight: PLAIN.lineHeight,
        columns: [{ width: 20 }, { width: 20 }, { width: 20 }],
      },
    );
    const placeOf = (text: string) => {
      const { x, y } = boxOf(page, text);

      return [Math.floor((x - 10) / 20), Math.floor((y - 20 + 2) / 10)];
    };

    expect(heightsOf(table)).toEqual([10, 10, 10]);
    expect(["A", "B", "C", "D", "E", "F"].map(placeOf)).toEqual([
      ...[
        [0, 0],
        [1, 0],
        [2, 0],
      ],
      ...[
        [1, 1],
        [0, 2],
        [1, 2],
      ],
    ]);
  });

  it("end where a cell from above is", () => {
    const page = newPage();

    drawTable(
      page,
      {
        rows: [
          ["a", { text: "b", rowSpan: 2 }, "c"],
          [{ text: "d", colSpan: 3 }, "e"],
        ],
        x: PLAIN.x,
        y: PLAIN.y,
      },
      {
        padding: PLAIN.padding,
        size: PLAIN.size,
        lineHeight: PLAIN.lineHeight,
        columns: [{ width: 40 }, { width: 40 }, { width: 40 }],
      },
    );

    expect(["d", "b", "e"].map(text => Math.round(boxOf(page, text).x))).toEqual([10, 50, 90]);
  });

  it("make all of their rows higher if they need that", () => {
    const page = newPage();
    const high = "a\nb\nc\nd";

    expect(
      heightsOf(
        drawTable(
          page,
          { rows: [[{ text: high, rowSpan: 2 }, "x"], ["y"], ["z", ""]], x: PLAIN.x, y: PLAIN.y },
          { padding: PLAIN.padding, size: PLAIN.size, lineHeight: PLAIN.lineHeight },
        ),
      ),
    ).toEqual([20, 20, 10]);
    // Also if no other cell is in these rows
    expect(
      heightsOf(
        drawTable(
          page,
          { rows: [[{ text: high, rowSpan: 2 }], []], x: PLAIN.x, y: PLAIN.y },
          { padding: PLAIN.padding, size: PLAIN.size, lineHeight: PLAIN.lineHeight },
        ),
      ),
    ).toEqual([20, 20]);
  });

  it("can be links that look like others, in spite of the color of the table", () => {
    const page = newPage();
    const link = { url: "https://example.com" };

    drawTable(
      page,
      {
        rows: [
          [
            { text: "one", link },
            { text: [{ text: "two", link }, " plain"] },
            { text: "three", link, color: "#0f0" },
          ],
        ],
        x: PLAIN.x,
        y: PLAIN.y,
      },
      {
        padding: PLAIN.padding,
        size: PLAIN.size,
        lineHeight: PLAIN.lineHeight,
        color: "#999",
        columns: [{}, { color: "#777" }],
        lines: "none",
      },
    );

    // They were gray like the table, but with a line below them
    expect(new Set(shapesOf(page).filter(line => line.endsWith(" rg")))).toEqual(
      new Set(["0 0.4 0.8 rg", "0.4667 0.4667 0.4667 rg", "0 1 0 rg"]),
    );
    expect(getAnnotations(page).length).toBe(3);
  });
});

describe("drawings in the cells of a table", () => {
  const png = makePng({ width: 4, height: 2, bits: 8, type: 0, data: new Uint8Array(8) });

  it("make the row as high as they are, and the column as wide", () => {
    const page = newPage();
    const widths: number[] = [];
    const table = drawTable(
      page,
      {
        rows: [
          [
            {
              draw: (cell, width) => {
                widths.push(width);
                drawImage(cell, { image: png, x: 0, y: 0 }, { width });
              },
            },
            { draw: cell => drawRectangle(cell, { x: 5, y: 2, width: 30, height: 20 }) },
            { text: "x", verticalAlign: "bottom" },
          ],
        ],
        x: PLAIN.x,
        y: PLAIN.y,
      },
      {
        size: PLAIN.size,
        lineHeight: PLAIN.lineHeight,
        columns: [{ width: 100 }],
        padding: 5,
        lines: "none",
      },
    );

    // Half as high as wide
    expect(heightsOf(table)).toEqual([55]);
    expect(widthsOf(table)).toEqual([100, 45, 15]);
    expect(new Set(widths)).toEqual(new Set([90]));
    expect(shapesOf(page)).toEqual(["5 2 30 20 re", "f"]);
    expect(textOf(pageContent(page.dict))).toContain("1 0 0 1 115 25 cm");
  });

  it("are measured with everything that they can have", () => {
    const heightOf = (draw: TableCell["draw"]): number =>
      Math.round(
        drawTable(
          newPage(),
          { rows: [[{ draw }]], x: PLAIN.x, y: PLAIN.y },
          { padding: PLAIN.padding, size: PLAIN.size, lineHeight: PLAIN.lineHeight },
        ).height,
      );
    const box = { x: 0, y: 0, width: 10, height: 10 };
    const stamp = (cell: Canvas) => drawRectangle(cell, { ...box, height: 40 });

    expect(
      heightOf(cell => drawText(cell, { text: "a\nb", x: 0, y: 5 }, { size: 10, lineHeight: 1 })),
    ).toBe(25);
    expect(
      heightOf(cell => drawLine(cell, { from: box, to: { x: 5, y: 9 } }, { strokeWidth: 2 })),
    ).toBe(10);
    expect(heightOf(cell => drawRectangle(cell, { ...box, width: 30 }, { rotate: 90 }))).toBe(30);
    expect(
      heightOf(cell => drawGroup(cell, { y: 5, scale: 2 }, group => drawRectangle(group, box))),
    ).toBe(25);
    // Only as much of a group as can be seen
    expect(heightOf(cell => drawGroup(cell, { clip: { ...box, height: 7 } }, stamp))).toBe(7);
    expect(heightOf(cell => drawGroup(cell, { clip: { ...box, y: 50 } }, stamp))).toBe(0);
    expect(
      heightOf(cell =>
        drawGroup(cell, { clip: { ...box, height: 30 } }, outer =>
          drawGroup(outer, { y: 10, clip: { ...box, height: 90 } }, stamp),
        ),
      ),
    ).toBe(30);
    expect(
      heightOf(cell =>
        drawTable(
          cell,
          { rows: [["a"], ["b"]], x: 0, y: 0 },
          { size: PLAIN.size, lineHeight: PLAIN.lineHeight, padding: 3 },
        ),
      ),
    ).toBe(32);
    expect(heightOf(() => undefined)).toBe(0);
  });

  it("leave nothing of the times that they were tried", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: SIZE });
    const stamp = createStamp(pdf, { width: 20, height: 10 });
    const box = { x: 0, y: 40, width: 20, height: 10 };
    const dot = (canvas: Canvas) => drawEllipse(canvas, { x: 2, y: 2, radius: 1 });
    const before = pdf.context.objects.size;

    drawTable(page, {
      rows: [
        [
          {
            draw: cell => {
              drawText(
                cell,
                { text: "Here", x: 0, y: 0 },
                { link: { url: "https://example.com" } },
              );
              drawGroup(cell, { opacity: 0.5 }, group =>
                drawImage(group, { image: png, x: 0, y: 20 }),
              );
              drawStamp(cell, { stamp, x: 0, y: 30 });
              drawRectangle(cell, box, { fill: { pattern: dot, width: 4, height: 4 } });
              drawGroup(cell, { mask: dot }, dot);
            },
          },
        ],
      ],
      ...AT,
    });
    // It is on the page once, and so has one link
    drawText(stamp, { text: "Later", x: 0, y: 0 }, { link: { url: "https://example.org" } });

    expect(wordsOf(page)).toBe("Here Later");
    expect(getAnnotations(page).length).toBe(2);
    page.context.settle();

    const { objects } = pdf.context;
    const added = Array.from({ length: objects.size - before }, (_, i) =>
      objects.get(before + i),
    ).filter(object => object instanceof PdfStream);

    // The group and its image, and not once more for each time. Then the mask, and what is behind it
    expect(added.map(({ dict }) => dict.name("Subtype")).filter(Boolean)).toEqual([
      "Image",
      "Form",
      "Form",
      "Form",
    ]);
    expect(added.filter(({ dict }) => dict.has("PatternType"))).toHaveLength(1);
  });

  it("tell once what is wrong with them", () => {
    const errors: string[] = [];
    const pdf = createPdf({ onError: ({ message }) => errors.push(message) });
    const page = addPage(pdf, { size: SIZE });

    drawTable(page, {
      rows: [[{ draw: cell => drawText(cell, { text: "ก", x: 0, y: 0 }), text: "a" }]],
      ...AT,
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("no glyph");

    // Nobody would hear of a text that is measured before, if trying to draw it counted
    const layout = layoutText(pdf, "ข");

    drawTable(page, { rows: [[{ draw: cell => drawText(cell, { layout, x: 0, y: 0 }) }]], ...AT });
    expect(errors).toHaveLength(2);
  });

  it("can be tables", () => {
    const page = newPage();
    const inner = { x: 0, y: 0, padding: 10, size: 10, lineHeight: 1, lines: "none" } as const;
    const { columns, height } = drawTable(
      page,
      {
        rows: [
          [
            {
              draw: cell =>
                void drawTable(
                  cell,
                  { rows: [["a"], ["b"]], x: inner.x, y: inner.y },
                  {
                    padding: inner.padding,
                    size: inner.size,
                    lineHeight: inner.lineHeight,
                    lines: inner.lines,
                  },
                ),
            },
          ],
        ],
        x: PLAIN.x,
        y: PLAIN.y,
      },
      { padding: PLAIN.padding, size: PLAIN.size, lineHeight: PLAIN.lineHeight },
    );

    // Also the space around the texts, where nothing is drawn
    expect(height).toBeCloseTo(60, 5);
    expect(columns[0].width).toBeCloseTo(widthOf("a") * (10 / 12) + 20, 1);
    expect(linesOf(page)).toEqual(["a", "b"]);
  });

  it("are not there if a text of the table is an error", () => {
    const page = newPage();

    const link = { page: newPage() };

    expect(() => drawTable(page, { rows: [["a"], ["ก"]], ...AT })).toThrow("no glyph");
    expect(() => drawTable(page, { rows: [["a"], [{ text: "b", link }]], ...AT })).toThrow(
      "another document",
    );
    expect(textOf(pageContent(page.dict))).toBe("");
  });
});

describe("the look of a table", () => {
  const rows = [
    ["Water", "1"],
    ["Cups", "200"],
  ];

  it("comes from the cell, the head, the column and the table, in this order", () => {
    const page = newPage();

    drawTable(
      page,
      { rows: [["a", "b", { text: "c", size: 5 }]], ...AT },
      {
        head: [["d", "e", { text: "f", size: 6 }]],
        size: 10,
        columns: [{}, { size: 8 }, { size: 8 }],
        headStyle: { size: 9 },
      },
    );

    const sizes = readText(page)
      .lines.flatMap(({ spans }) => spans)
      .map(({ text, fontSize }) => [text.trim(), fontSize]);

    expect(Object.fromEntries(sizes)).toEqual({ a: 10, b: 8, c: 5, d: 9, e: 9, f: 6 });
  });

  it("does not change where the caller gives undefined", () => {
    const page = newPage();

    // A color for some rows, and undefined for the others, made those black
    drawTable(
      page,
      { rows: [[{ text: "a", color: undefined, size: undefined, fill: undefined }]], ...AT },
      {
        color: "#f00",
        size: 20,
        lines: "none",
        columns: [{ fill: "#0f0", color: undefined }],
        headStyle: undefined,
      },
    );

    expect(readText(page).lines[0].spans[0].fontSize).toBe(20);
    expect(shapesOf(page).filter(line => line.endsWith(" rg"))).toEqual(["0 1 0 rg", "1 0 0 rg"]);
  });

  it("has a bold head, if there is no font for it", () => {
    const fontOf = (options: Partial<DrawTableOptions>): string | undefined => {
      const page = newPage();

      drawTable(page, { rows: [], ...AT }, { head: [["Head"]], ...options });

      return readText(page).lines[0].spans.at(-1)?.fontName;
    };

    expect(fontOf({})).toBe("Helvetica-Bold");
    // A font of the table is also that of the head
    expect(fontOf({ font: "Times-Roman" })).toBe("Times-Roman");
    // That of a column was not, and so letters were missing that only this font has
    expect(fontOf({ columns: [{ font: "Courier" }] })).toBe("Courier");
    expect(fontOf({ font: "Courier", headStyle: { font: "Times-Bold" } })).toBe("Times-Bold");
  });

  it("has lines around all cells, but none that goes through a cell", () => {
    const page = newPage();
    const options = { ...PLAIN, columns: [{ width: 20 }, { width: 30 }, { width: 40 }] };

    drawTable(
      page,
      {
        rows: [
          [{ text: "x", colSpan: 2 }, { rowSpan: 2 }],
          ["a", "b"],
        ],
        x: options.x,
        y: options.y,
      },
      {
        columns: options.columns,
        padding: options.padding,
        size: options.size,
        lineHeight: options.lineHeight,
        stroke: "#f00",
      },
    );

    expect(shapesOf(page)).toEqual([
      ...["1 0 0 RG", "0.5 w"],
      ...["10 20 m", "100 20 l", "100 40 l", "10 40 l", "h"],
      ...["10 30 m", "60 30 l"],
      ...["30 30 m", "30 40 l", "60 20 m", "60 40 l", "S"],
    ]);
  });

  it("can have lines only between the rows, or none", () => {
    const [page, other] = [newPage(), newPage()];
    const options = { ...PLAIN, columns: [{ width: 20 }, { width: 30 }] };

    drawTable(
      page,
      { rows: [[{ text: "x", rowSpan: 2 }, "a"], ["b"], ["c"]], x: options.x, y: options.y },
      {
        columns: options.columns,
        padding: options.padding,
        size: options.size,
        lineHeight: options.lineHeight,
        lines: "rows",
      },
    );
    drawTable(
      other,
      { rows, x: options.x, y: options.y },
      {
        columns: options.columns,
        padding: options.padding,
        size: options.size,
        lineHeight: options.lineHeight,
        lines: "none",
      },
    );

    expect(shapesOf(page)).toEqual([
      ...["0.8 0.8 0.8 RG", "0.5 w", "30 30 m", "60 30 l", "10 40 m", "60 40 l", "S"],
    ]);
    expect(shapesOf(other)).toEqual([]);
  });

  it("has areas of one color in one piece", () => {
    const page = newPage();

    drawTable(
      page,
      { rows: [...rows, ["Rent", { text: "9", fill: "#00f" }]], x: PLAIN.x, y: PLAIN.y },
      {
        padding: PLAIN.padding,
        size: PLAIN.size,
        lineHeight: PLAIN.lineHeight,
        head: [["a", "b"]],
        headStyle: { fill: "#0f0" },
        stripe: "#f00",
        columns: [{ width: 40 }, { width: 30 }],
        lines: "none",
      },
    );

    // Viewers show the page between two areas that touch
    expect(shapesOf(page)).toEqual([
      ...["0 1 0 rg", "10 20 70 10 re", "f"],
      ...["1 0 0 rg", "10 40 70 10 re", "f"],
      ...["0 0 1 rg", "50 50 30 10 re", "f"],
    ]);
  });

  it("has one area for the color of a column, and of cells with the same color", () => {
    const page = newPage();
    const columns = [{ width: 20 }, { width: 30, fill: "#0f0" as const }, { width: 40 }];

    // There were white lines between the rows
    drawTable(
      page,
      { rows: [["a"], ["b"], ["c"]], x: PLAIN.x, y: PLAIN.y },
      {
        padding: PLAIN.padding,
        size: PLAIN.size,
        lineHeight: PLAIN.lineHeight,
        columns,
        lines: "none",
      },
    );
    drawTable(
      page,
      { rows: [[{ fill: { gray: 0.5 } }, { fill: { gray: 0.5 } }]], x: PLAIN.x, y: 100 },
      {
        padding: PLAIN.padding,
        size: PLAIN.size,
        lineHeight: PLAIN.lineHeight,
        columns,
        lines: "none",
      },
    );

    expect(shapesOf(page).filter(line => line.endsWith(" re"))).toEqual([
      ...["30 20 30 30 re", "10 100 50 10 re"],
    ]);
  });

  it("gives a cell of several rows the color of its first one", () => {
    const page = newPage();

    drawTable(
      page,
      { rows: [["1", "2"], [{ text: "3", rowSpan: 2 }, "4"], ["5"]], x: PLAIN.x, y: PLAIN.y },
      {
        padding: PLAIN.padding,
        size: PLAIN.size,
        lineHeight: PLAIN.lineHeight,
        columns: [{ width: 20 }, { width: 30 }],
        stripe: "#f00",
        lines: "none",
      },
    );

    expect(shapesOf(page).filter(line => line.endsWith(" re"))).toEqual([
      ...["10 30 50 10 re", "10 40 20 10 re"],
    ]);
  });

  it("can have gradients, which go over all that has them", () => {
    const page = newPage();
    const fill = { linear: ["#f00", "#00f"], angle: 90 } as const;

    drawTable(
      page,
      { rows: [["a", "b"]], x: PLAIN.x, y: PLAIN.y },
      {
        padding: PLAIN.padding,
        size: PLAIN.size,
        lineHeight: PLAIN.lineHeight,
        head: [["c", "d"]],
        headStyle: { fill },
        stroke: fill,
        color: fill,
        columns: [{ width: 20 }, { width: 30 }],
      },
    );
    page.context.settle();

    const content = textOf(pageContent(page.dict));

    // One for the head, and one for the lines
    expect(content.match(/ sh$/gm)).toHaveLength(1);
    expect(content.match(/ SCN$/gm)).toHaveLength(1);
    expect(content.match(/ scn$/gm)).toHaveLength(4);
  });
});

describe("a table over several pages", () => {
  const options: DrawTableOptions = { ...AT, head: [["No.", "Name"]], height: 150, lines: "none" };

  it("goes on with the rest, below the same head", () => {
    const names = Array.from({ length: 20 }, (_, i) => `Name ${i + 1}`);
    const { pages } = drawAll(
      names.map((name, i) => [i + 1, i === 15 ? `${name} is the longest of all` : name]),
      { ...options, stripe: "#f00" },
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
    const table = drawTable(page, [["1", "Name"]], { ...options, height: 40 });

    expect([table.height, table.rows.length, table.rest?.rows.length]).toEqual([0, 0, 1]);
    // A head alone would say nothing
    expect(readText(page).text).toBe("");
  });

  it("divides a row that is too high for a page", () => {
    const words = count(200).join(" ");
    const rows = [
      ["1", words],
      ["2", "after"],
    ];

    // It went on with new pages forever, also in a table that is not as high as half of a page
    for (const height of [150, 60]) {
      const { pages } = drawAll(rows, { ...options, width: 280, height, stripe: "#f00" });

      expect(pages.length).toBeLessThan(50);
      expect(pages.flatMap(page => linesOf(page).slice(1)).join(" ")).toBe(`1 ${words} 2 after`);
    }
  });

  it("leaves a row in one piece, unless the caller wants all of the page", () => {
    const text = "a\nb\nc\nd";
    const rows = [["1", "x"], ["2", text], [{ text: "3", minHeight: 40 }]];
    const plain = { ...PAGED, height: 30 } as const;
    const page = (options: Partial<DrawTableOptions>) =>
      drawAll(rows, { ...plain, ...options }).pages.map(wordsOf);

    expect(page({ height: 40 })).toEqual(["1 x", "2 a b c d", "3"]);
    expect(page({ height: 40, splitRows: true })).toEqual(["1 x 2 a b c", "d", "3"]);
    // Only the height would be cut, and so all of the row goes on
    expect(page({ height: 60, splitRows: true })).toEqual(["1 x 2 a b c d", "3"]);
  });

  it("does not begin a row at the end of a page if one of its cells has no space there", () => {
    const rows: TableRow[] = [
      ["1", "x"],
      ["a\nb", { text: "Large", size: 25 }],
    ];
    const { pages } = drawAll(rows, { ...PAGED, height: 30, splitRows: true });

    expect(pages.map(wordsOf)[0]).toBe("1 x");
    expect(pages.map(wordsOf)[1]).toContain("Large");
  });

  it("leaves rows that share a cell together", () => {
    const group = (name: string): TableRow[] => [
      [{ text: name, rowSpan: 3 }, `${name}1`],
      [`${name}2`],
      [`${name}3`],
    ];
    const rows = [...group("A"), ...group("B"), ["C", "C1"]];
    const plain = { ...PAGED, height: 50 } as const;

    expect(drawAll(rows, plain).pages.map(wordsOf)).toEqual(["A A1 A2 A3", "B B1 B2 B3 C C1"]);

    const { pages, tables } = drawAll(rows, { ...plain, splitRows: true });

    expect(pages.map(wordsOf)).toEqual(["A A1 A2 A3 B B1 B2", "B3 C C1"]);
    // The column of the cell is still there on the next page
    expect(boxOf(pages[1], "B3").x).toBeCloseTo(boxOf(pages[0], "B2").x, 5);
    expect(tables.map(({ rows }) => rows.length)).toEqual([5, 2]);
  });

  it("divides a row as high as a cell from above needs it", () => {
    const span = { text: count(9).join("\n"), size: 11, rowSpan: 2 };
    const { pages, tables } = drawAll([[span, "r"], [count(9).join("\n")]], {
      ...{ ...PAGED, height: 45, splitRows: true },
    });

    // Four lines of the first cell, although three of the other one are not as high as that
    expect(wordsOf(pages[0])).toBe("w0 w1 w2 w3 r w0 w1 w2");
    expect(tables.map(({ height }) => Math.round(height))).toEqual([44, 44, 20]);
  });

  it("waits for one more page before it divides a row, or draws one that is too high", () => {
    const pdf = createPdf();
    const next = (
      height: number,
      table: TableLayout | undefined,
      rows: readonly TableRow[] = [],
    ) => {
      const page = addPage(pdf, { size: SIZE });

      return drawTable(page, table?.rest ?? rows, { ...PAGED, height });
    };
    const heights = (rows: readonly TableRow[], pages: readonly number[]): number[] => {
      let table: TableLayout | undefined;

      return pages.map(height => {
        table = next(height, table, rows);

        return Math.round(table.height);
      });
    };

    // At the end of a page
    expect(heights([[count(8).join("\n")]], [60, 150])).toEqual([0, 80]);
    // It would be an error to draw the second one before
    expect(heights([[count(4).join("\n")], ["a"]], [40, 5, 50])).toEqual([40, 0, 10]);
    // But not longer than that, so that there is no other empty page
    expect(() => heights([["a"]], [5, 8, 50])).toThrow("A height of 8 has no space for a row");

    const high: TableCell = {
      draw: cell => drawRectangle(cell, { x: 0, y: 0, width: 5, height: 130 }),
    };

    // More than half of the page is all that there is
    expect(() => heights([["a"], [high]], [135, 110])).toThrow("A height of 110 has no space");
  });

  it("does not make what is left of a row as high as all of it", () => {
    const rows = [[{ text: count(12).join("\n"), minHeight: 105 }], ["a"], ["b"]];
    const { tables } = drawAll(rows, { ...PAGED, height: 110 });

    expect(tables.map(heightsOf)).toEqual([[110], [10, 10, 10]]);
  });

  it("keeps the color of a row that is divided", () => {
    const rows = [["a"], [count(15).join("\n")], ["b"], ["c"]];
    const { pages } = drawAll(rows, { ...PAGED, height: 110, stripe: "#f00", splitRows: true });

    // The end of the second row, and all of the last one
    expect(shapesOf(pages[1]).filter(line => line.endsWith(" re"))).toEqual([
      ...["10 20 200 50 re", "10 80 200 10 re"],
    ]);
  });

  it("counts empty cells as high as a line", () => {
    const { tables } = drawAll([[""], [null], []], { ...PAGED, columns: [{}], height: 25 });

    expect(tables.map(heightsOf)).toEqual([[10, 10], [10]]);
  });

  it("goes on with the text of a cell that takes several rows", () => {
    const rows = [
      [{ text: count(24).join("\n"), rowSpan: 15 }, "r0"],
      ...Array.from({ length: 14 }, (_, i) => [`r${i + 1}`]),
      ["end"],
    ];
    const { pages, tables } = drawAll(rows, { ...PAGED, height: 101 });
    const wordsWith = (page: PdfPage, prefix: string) =>
      wordsOf(page)
        .split(" ")
        .filter(word => word.startsWith(prefix)).length;

    // The page ends between two rows. The last one has the rest of the text, and so is higher
    expect(pages.map(page => wordsWith(page, "w"))).toEqual([10, 4, 10, 0]);
    expect(pages.map(page => wordsWith(page, "r"))).toEqual([10, 4, 1, 0]);
    expect(tables.map(({ height }) => Math.round(height))).toEqual([100, 40, 100, 10]);
    expect(wordsOf(pages[3])).toBe("end");
  });

  it("puts each drawing on one page", () => {
    const drawing = (height: number): TableCell => ({
      draw: cell => {
        drawText(cell, { text: `h${height}`, x: 0, y: 0 }, { size: 10, lineHeight: 1 });
        drawRectangle(cell, { x: 0, y: 0, width: 5, height });
      },
    });
    const rows: TableRow[] = [
      ["1", drawing(20)],
      ["2", drawing(35)],
      [count(8).join("\n"), drawing(45)],
    ];
    const plain = { ...PAGED, height: 50 } as const;

    expect(drawAll(rows, plain).pages.map(wordsOf)).toEqual([
      ...["1 h20", "2 h35", "w0 h45 w1 w2 w3 w4", "w5 w6 w7"],
    ]);
    expect(drawAll(rows, { ...plain, splitRows: true }).pages.map(wordsOf)).toEqual([
      ...["1 h20", "2 h35", "w0 h45 w1 w2 w3 w4", "w5 w6 w7"],
    ]);

    // The text begins on a page that is too low for the drawing, which waits for the next one
    const page = newPage();
    const { rest } = drawTable(page, [[count(20).join("\n"), drawing(130)]], {
      ...{ ...PAGED, height: 110 },
    });
    const other = newPage();

    drawTable(other, rest!, { ...PAGED, height: 150 });
    expect(wordsOf(page)).toBe(count(11).join(" "));
    expect(shapesOf(page)).toEqual([]);
    expect(wordsOf(other)).toContain("h130");
  });

  it("measures again if the next page has another width, or more columns", () => {
    const page = newPage();
    const rows = Array.from({ length: 9 }, () => ["a", "b"]);
    const { rest } = drawTable(page, rows, { ...options, width: 200 });

    expect(rest && drawTable(page, rest, { ...options, width: 100 }).width).toBeCloseTo(100, 5);
    // That was an error, because nobody knew how wide the third column is
    expect(
      rest && drawTable(page, rest, { ...options, width: 200, head: [["a", "b", "c"]] }).columns,
    ).toHaveLength(3);
  });

  it("ends, also if there is never enough space", () => {
    process.env.NODE_ENV = "production";

    const rows = [
      ["1", "a\nb"],
      ["2", "c"],
    ];
    const isTooLow = (options: Partial<DrawTableOptions>) => {
      warnings = [];

      const { pages, tables } = drawAll(rows, { ...PAGED, ...options });

      expect(tables.at(-1)?.rest).toBeUndefined();
      expect(pages.map(wordsOf).join(" ").replaceAll("Head ", "").trim()).toBe("1 a b 2 c");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("has no space for a row of the table");

      return pages.length;
    };

    // There were new pages without an end, until there was no memory left
    expect(isTooLow({ height: 5 })).toBe(4);
    expect(isTooLow({ height: 30, head: [["Head\nHead\nHead\nHead"]] })).toBe(4);
    expect(isTooLow({ height: -10 })).toBe(4);
  });

  it("draws what is too high for each page, without an empty one before it", () => {
    process.env.NODE_ENV = "production";

    const high: TableCell = {
      draw: cell => drawRectangle(cell, { x: 0, y: 0, width: 5, height: 500 }),
    };
    const { pages, tables } = drawAll([["a"], [high], ["b"]], { ...PAGED, height: 150 });

    expect(tables.map(({ rows }) => rows.length)).toEqual([1, 1, 1]);
    expect(pages.map(wordsOf)).toEqual(["a", "", "b"]);
    expect(warnings).toHaveLength(1);

    process.env.NODE_ENV = "development";
    warnings = [];
    expect(() => drawAll([["a"], [high]], { ...PAGED, height: 150 })).toThrow("has no space");
  });

  it("keeps texts on the page beside something that is too high", () => {
    process.env.NODE_ENV = "production";

    const high: TableCell = {
      draw: cell => drawRectangle(cell, { x: 0, y: 0, width: 5, height: 500 }),
    };

    for (const rowSpan of [1, 2]) {
      const low = { text: "low", verticalAlign: "bottom", rowSpan } as const;
      const { pages } = drawAll([[high, low], []], { ...PAGED, height: 5 });
      const page = pages.find(page => wordsOf(page) === "low");

      // It was at the bottom of its cell, which is below the end of the page
      expect(page && boxOf(page, "low").y).toBeLessThan(40);
    }
  });

  it("does not tell yet what is wrong with the rows of the next pages", () => {
    const { rest } = drawTable(newPage(), [["a"], ["b"], ["c"], ["ก"]], { ...PAGED, height: 10 });

    expect(() => drawTable(newPage(), rest!, PAGED)).toThrow("no glyph");
  });

  it("tells once for all pages what is wrong", () => {
    const errors: string[] = [];
    const pdf = createPdf({ onError: ({ message }) => errors.push(message) });
    const rows = Array.from({ length: 40 }, () => ["a", { text: "b", color: "#zz" as const }]);

    drawAll(rows, { ...PAGED, height: 100, lines: "grid", stroke: "#yy", padding: -1 }, pdf);
    expect(pdf.pages.length).toBeGreaterThan(3);
    expect(errors.map(message => message.split(".")[0]).sort()).toEqual([
      ...["Not a color: #yy", "Not a color: #zz", "The padding of a table cannot be -1"],
    ]);
  });

  it("does not lay out a long text again for each page", () => {
    const text = count(20_000).join(" ");
    const start = performance.now();
    const pdf = createPdf();
    let table = drawTable(
      addPage(pdf),
      { rows: [["1", text]], ...AT },
      { width: 500, height: 750 },
    );

    while (table.rest) {
      table = drawTable(addPage(pdf), { rows: table.rest, ...AT }, { width: 500, height: 750 });
    }

    // With 80,000 words, that took 35 seconds, and takes 1.5 now
    expect(pdf.pages.length).toBeGreaterThan(30);
    expect(performance.now() - start).toBeLessThan(20_000);
  });
});
