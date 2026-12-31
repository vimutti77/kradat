/**
 * Documents with thousands of things of a kind. These tests take a fraction of a second. If each
 * change went through all the others again, they would run into the time limit.
 */

import {
  bytesOf,
  makePdf,
  makePdfText,
  makeTrueType,
  ONE_PAGE,
  streamSource,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addLink } from "../annotations/add-link";
import { getAnnotations, type PdfLink } from "../annotations/annotation";
import { flattenAnnotations } from "../annotations/flatten-annotations";
import { loadFont } from "../fonts/font";
import { addTextField } from "../forms/add-field";
import { getField, getFields } from "../forms/get-fields";
import { removeField } from "../forms/remove-field";
import { drawGroup } from "../graphics/draw-group";
import { drawStamp } from "../graphics/draw-image";
import { drawRectangle } from "../graphics/draw-shapes";
import { drawText, layoutText } from "../graphics/draw-text";
import { createStamp } from "../graphics/stamp";
import type { TextContent, TextLayout } from "../graphics/text-layout";
import { PdfDict, PdfName, PdfString, toDict } from "../syntax/values";
import { extractText, type ExtractTextOptions } from "../text/extract-text";
import { addAttachment, getAttachment, getAttachments } from "./attachments";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { flattenPdf } from "./flatten";
import { loadPdf } from "./load";
import { extractPages, mergePdfs } from "./merge";
import { addPage, removePage } from "./pages";
import { redact } from "./redact";
import { savePdf } from "./save";
import { updatePdf } from "./update-pdf";

const COLORS = ["#000", "#c00"] as const;

const FONT = "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>";

const place = { x: 10, y: 10, width: 50, height: 12 };

const WORDS = "and then the river goes on through the hills";

const numbers = (count: number): number[] => Array.from({ length: count }, (_, i) => i);

/** The text of a very wide page */
function readPage(content: string): string {
  const pdf = loadPdf(
    makePdf({
      objects: {
        ...ONE_PAGE,
        3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 999999 999]/Contents 4 0 R/Resources<</Font<</F ${FONT}>>>>>>`,
        4: streamSource(content),
      },
    }),
  );

  return extractText(pdf.pages[0]).text;
}

/**
 * The same for a table with too many ways to divide it. It is right to read it row by row, but there could have been
 * columns that nobody looked for.
 */
function readTable(content: string): string {
  const { warn } = console;
  const warnings: string[] = [];

  console.warn = (text: string) => warnings.push(text);

  try {
    return readPage(content);
  } finally {
    console.warn = warn;
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("too many gaps to look for columns in all of them");
    expect(warnings[0]).toContain("detectColumns: false");
  }
}

function withPages(count: number): PdfDocument {
  const pdf = createPdf();

  for (let i = 0; i < count; i++) {
    addPage(pdf);
  }

  return pdf;
}

describe("many", () => {
  it("pages", () => {
    const pdf = withPages(100_000);

    expect(pdf.pages).toHaveLength(100_000);
    expect(pdf.catalog.dict("Pages")?.number("Count")).toBe(100_000);
  });

  it("streams in a damaged file that have no end, or that lack a word at the end", () => {
    const head =
      "%PDF-1.7\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]>>endobj\n";
    const files = {
      // The next `endobj` was looked for in all the rest of the file
      "no endobj": (i: number) => `${i + 10} 0 obj<</Length 9>>stream\nabcdefghijkl\nendstream\n`,
      "no endstream": (i: number) => `${i + 10} 0 obj<</Length 9>>stream\nabcdefghijkl\nendobj\n`,
      // And a trailer, up to the end of the file behind each object
      "no letter t": (i: number) => `${i + 10} 0 obj 5 endobj\n`,
    };

    for (const objectOf of Object.values(files)) {
      const pdf = loadPdf(bytesOf(head + numbers(60_000).map(objectOf).join("")));

      expect([...pdf.objects.numbers()]).toHaveLength(60_002);
    }
  });

  // Each of them was read up to the end of the file. 300 KB took half a minute
  it("texts without an end in a damaged file", () => {
    const pages =
      "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R>>endobj\n";
    const catalog = "\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj";

    for (const [start, hasTrailer] of [
      ["9 0 obj(", true],
      ["9 0 obj<</A(", true],
      ["9 0 obj<", true],
      ["trailer(", true],
    ] as const) {
      const file = `%PDF-1.7${catalog}\n${pages}${start.repeat(100_000)}${hasTrailer ? "\ntrailer<</Root 1 0 R>>" : ""}`;

      expect(loadPdf(bytesOf(file)).pages).toHaveLength(1);
    }
  });

  // The same if a table leads to them, if they are in an object stream, and if nothing leads to the pages. Only the search
  // for objects had a limit
  it("texts without an end that a file leads to", () => {
    const count = 6000;
    const text = "(without an end\n";
    const list = `[${numbers(count)
      .map(i => `${10 + i} 0 R`)
      .join(" ")}]`;
    const index = `${numbers(count)
      .map(i => `${10 + i} ${i * text.length}`)
      .join(" ")} `;
    const objects = { ...ONE_PAGE, 1: "<</Type/Catalog/Pages 2 0 R/A 4 0 R>>", 4: list };
    const texts = numbers(count).map(i => [10 + i, text]);
    const packed = streamSource(
      index + text.repeat(count),
      `/Type/ObjStm/N ${count}/First ${index.length}`,
    );
    const files = [
      makePdf({ objects: { ...objects, ...Object.fromEntries(texts) } }),
      // Without its table, the objects in the stream are looked for
      bytesOf(makePdfText({ objects: { ...objects, 5: packed } }).replace("startxref", "")),
    ];

    for (const file of files) {
      expect(savePdf(loadPdf(file), { incremental: false }).length).toBeGreaterThan(count);
    }

    const lost = texts.map(([num]) => `${num} 0 obj${text}`).join("");

    expect(() => loadPdf(bytesOf(`%PDF-1.7\n${lost}`))).toThrow("too damaged to read");
  });

  // The next word for the end was looked for up to the end of the file, and again for each object
  it("streams without an end that a table leads to", () => {
    const count = 20_000;
    const pages = numbers(count).map(i => [10 + i, "<</Type/Page>>stream\n"]);
    const file = makePdfText({
      objects: { ...ONE_PAGE, ...Object.fromEntries(pages) },
      // The table still has the right places
    }).replaceAll(/(<<\/Type\/Page>>stream\n\s*)endobj/g, "$1      ");
    const { objects } = loadPdf(bytesOf(file));

    expect(objects.numbers()).toHaveLength(count + 3);
    expect(numbers(count).filter(i => toDict(objects.get(10 + i))?.has("Type"))).toHaveLength(
      count,
    );
  });

  // How much was read had a limit for the whole life of a document. After it, objects ended where a text said "12 0 obj",
  // and the rest was gone from the file
  it("incremental saves, which read the objects again", () => {
    const contents = "An object begins with 12 0 obj and ends with endobj";
    const note = (text: string) =>
      `<</Type/Annot/Subtype/Text/Rect[1 1 9 9]/Contents(${text})/T(Mali)>>`;
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 99 99]/Annots[5 0 R 6 0 R]>>",
          5: note("First"),
          6: note(contents),
        },
      }),
    );
    const { length } = savePdf(pdf, { incremental: true });

    for (let i = 0; i < 200; i++) {
      expect(savePdf(pdf, { incremental: true })).toHaveLength(length);
    }

    const [, last] = getAnnotations(loadPdf(savePdf(pdf)).pages[0]);

    expect([last.contents, last.author]).toEqual([contents, "Mali"]);
  });

  it("pages with one list for all of their images, of which some are removed or extracted", () => {
    const count = 6000;
    const list = numbers(count).map(i => `/I${i} ${2 * count + i} 0 R`);
    const file = makePdf({
      objects: {
        ...ONE_PAGE,
        2: `<</Type/Pages/Count ${count}/Kids[${numbers(count)
          .map(i => `${10 + i} 0 R`)
          .join(" ")}]/Resources 4 0 R>>`,
        4: `<</XObject<<${list.join("")}>>>>`,
        ...Object.fromEntries(
          numbers(count).flatMap(i => [
            [10 + i, `<</Type/Page/Parent 2 0 R/Contents ${4 * count + i} 0 R>>`],
            [2 * count + i, streamSource("1", "/Subtype/Image/Width 1/Height 1")],
            [4 * count + i, streamSource(`/I${i} Do`)],
          ]),
        ),
      },
    });
    const pdf = loadPdf(file);

    removePage(pdf, pdf.pages[0]);

    // Each page looked through the images of all pages
    for (const left of [pdf, extractPages(loadPdf(file), numbers(count - 1))]) {
      const { pages } = loadPdf(savePdf(left));

      expect(pages[9].dict.dict("Resources")?.dict("XObject")?.size).toBe(1);
    }
  });

  it("pages with numbers of their own", () => {
    const pdf = withPages(5000);

    updatePdf(pdf, { pageLabels: numbers(5000).map(from => ({ from, prefix: `${from}-` })) });

    for (let i = 0; i < 3000; i++) {
      addPage(pdf);
    }

    expect(pdf.pages[7999].label).toBe("4999-3001");
    expect(pdf.pages.map(page => page.label)).toHaveLength(8000);
  });

  it("marks in each other", () => {
    const count = 60_000;
    const text = readPage(`BT /F 10 Tf ${"/P BMC ".repeat(count)}${"(a) Tj ".repeat(count)}ET`);

    expect(text).toHaveLength(count);
  });

  it("files that have an attachment with the same name", () => {
    const invoice = withPages(1);

    addAttachment(invoice, { name: "invoice.xml", data: new Uint8Array(10) });

    const file = savePdf(invoice);
    const pdf = mergePdfs(numbers(300).map(() => file));

    const again = loadPdf(savePdf(pdf));

    expect(getAttachments(again).length).toBe(300);
    expect(getAttachment(again, "invoice (300).xml")).toBeDefined();
  });

  it("form fields", () => {
    const pdf = withPages(40);
    const names = numbers(3000).map(i => `row${i % 1000}.${i}`);

    for (const [i, name] of names.entries()) {
      addTextField(pdf, { name, page: pdf.pages[i % 40], ...place });
    }

    expect(getFields(pdf).length).toBe(3000);

    for (const name of names.slice(0, 1500)) {
      removeField(pdf, getField(pdf, name)!);
    }

    removePage(pdf, pdf.pages[0]);
    expect(getFields(pdf).length).toBe(1500 - 37);
    flattenPdf(pdf);
    expect(getFields(pdf).length).toBe(0);
  });

  it("comments on a page", () => {
    const pdf = withPages(1);
    const { dict } = pdf.pages[0];

    dict.set(
      "Annots",
      numbers(30_000).map(i =>
        pdf.objects.add(
          new PdfDict({
            Subtype: PdfName.of("Highlight"),
            Rect: [0, i, 9, i + 9],
            QuadPoints: [0, i + 9, 9, i + 9, 0, i, 9, i],
          }),
        ),
      ),
    );
    expect(getAnnotations(pdf.pages[0]).length).toBe(30_000);
    expect(flattenAnnotations(pdf.pages[0])).toEqual([]);
    expect(getAnnotations(pdf.pages[0]).length).toBe(0);
  });

  it("transparent groups on a page", () => {
    const pdf = withPages(1);
    const [page] = pdf.pages;

    for (const x of numbers(30_000)) {
      drawGroup(page, { opacity: 0.5 }, group => {
        drawRectangle(group, { x, y: 0, width: 1, height: 1 });
        drawRectangle(group, { x, y: 1, width: 1, height: 1 });
      });
    }

    expect(page.dict.dict("Resources")?.dict("XObject")?.size).toBe(30_000);
  });

  it("pages of a long text", () => {
    const pdf = createPdf();
    const paragraph = "Some words that go on, and on. ".repeat(40);
    const text = Array.from({ length: 400 }, (_, i) => `${i} ${paragraph}`).join("\n");
    const options = { width: 500, fontSize: 10 };
    const lines: string[] = [];
    let { rest, lines: first } = layoutText(pdf, text, { ...options, height: 700 });

    lines.push(...first.map(line => line.text));

    while (rest) {
      ({ rest, lines: first } = layoutText(pdf, rest, { ...options, height: 700 }));
      lines.push(...first.map(line => line.text));
    }

    expect(lines).toEqual(layoutText(pdf, text, options).lines.map(line => line.text));
  });

  // Such as a program whose words have colors
  it("parts of a text that look different", () => {
    const pdf = createPdf();
    const parts = numbers(50_000).map(i => ({ text: "word ", color: COLORS[i % 2] }));
    let rest: TextContent | undefined = parts;
    let count = 0;

    while (rest) {
      const layout: TextLayout = layoutText(pdf, rest, { width: 500, height: 700 });

      count += layout.lines.map(line => line.text).join("").length;
      ({ rest } = layout);
    }

    expect(count).toBe(50_000 * 5);
  });

  it("lines of a text without any spaces", () => {
    const pdf = createPdf();
    const { lines } = layoutText(pdf, "a".repeat(200_000), { width: 1 });

    expect(lines).toHaveLength(200_000);
  });

  it("spaces in a field", () => {
    const pdf = withPages(1);
    const value = `a${" ".repeat(200_000)}b`;

    expect(addTextField(pdf, { name: "a", page: pdf.pages[0], ...place }, { value }).value).toBe(
      value,
    );
  });

  it("columns of a table", () => {
    const line = (y: number) =>
      numbers(22)
        .map(i => `1 0 0 1 ${i * 45} ${y} Tm (ipsum) Tj`)
        .join(" ");
    const lines = numbers(40).map(i => line(900 - i * 15));
    const cells = numbers(22).map(() => "ipsum");

    const content = `BT /F 7 Tf ${lines.join(" ")} ET`;
    const text = lines.map(() => cells.join(" ")).join("\n");

    // The time doubled with each column
    expect(readTable(content)).toBe(text);
  });

  it("columns of a table with empty cells", () => {
    // Each way to divide it leaves out other rows, so that hardly any parts of it are the same
    const rows = numbers(40).map(row =>
      numbers(25)
        .filter(column => (row * 7 + column * 11) % 10 > 0)
        .map(column => ({ column, text: column % 2 === 0 ? WORDS : "ipsum" })),
    );
    const cells = rows.flatMap((row, i) =>
      row.map(({ column, text }) => `1 0 0 1 ${column * 200} ${900 - i * 15} Tm (${text}) Tj`),
    );

    expect(readTable(`BT /F 7 Tf ${cells.join(" ")} ET`)).toBe(
      rows.map(row => row.map(({ text }) => text).join(" ")).join("\n"),
    );
  });

  it("columns of a table above text in columns", () => {
    const put = (x: number, y: number, text: string) => `1 0 0 1 ${x} ${y} Tm (${text}) Tj`;
    const table = numbers(40 * 16).map(i =>
      put((i % 16) * 45, 990 - Math.floor(i / 16) * 15, "ipsum"),
    );
    const heading = put(0, 385, "A heading over all columns. ".repeat(8));
    const columns = ["one", "two", "three"].map((name, column) =>
      numbers(25).map(i => ({ x: column * 330, y: 365 - i * 14, text: `${name} ${i} ${WORDS}` })),
    );
    const text = columns.flat().map(({ x, y, text }) => put(x, y, text));
    const content = [...table, "/F 10 Tf", heading, ...text].join(" ");

    // The table used up all of the steps, so this was a table as well, and read row by row
    expect(readPage(`BT /F 7 Tf ${content} ET`).split("\n").slice(-75)).toEqual(
      columns.flat().map(({ text }) => text),
    );
  });

  it("times the same text on a page", () => {
    // From right to left, so that each letter is a text of its own
    const text = numbers(99_000)
      .map(i => `1 0 0 1 ${(1100 - Math.floor(i / 90)) * 6} ${(i % 90) * 11} Tm (a) Tj`)
      .join(" ");

    expect(readPage(`BT /F 10 Tf ${text} ET`).replace(/\s/g, "")).toHaveLength(99_000);
  });

  it("signs on a letter", () => {
    const signs = "\u0301".repeat(50_000);
    const pdf = withPages(1);
    const font = loadFont(
      makeTrueType([{ width: 500 }, { chars: "a", width: 500 }, { chars: "\u0301", width: 0 }]),
    );

    drawText(pdf.pages[0], { text: `a${signs}`, x: 10, y: 10 }, { font });
    expect(extractText(loadPdf(savePdf(pdf)).pages[0]).text.normalize("NFD")).toBe(`a${signs}`);
  });

  it("links in a text", () => {
    const page = addPage(createPdf({ tagged: true }));
    const content = numbers(8000).map(i => ({ text: `w${i} `, link: { url: `#${i}` } }));

    drawText(page, { text: content, x: 0, y: 0 }, { width: 500 });

    expect(getAnnotations(page).length).toBe(8000);
  });

  it("links to places with a name", () => {
    const pdf = withPages(10);
    const name = (i: number) => PdfString.ofText(`section.${10_000 + i}`);

    pdf.catalog.set(
      "Names",
      new PdfDict({
        Dests: new PdfDict({
          Names: numbers(5000).flatMap(i => [name(i), [pdf.pages[i % 10].ref, PdfName.of("Fit")]]),
        }),
      }),
    );

    const [page] = pdf.pages;

    for (const i of numbers(5000)) {
      addLink(page, { area: place, target: { page } }).dict.set("Dest", name(i));
    }

    const again = loadPdf(savePdf(pdf));
    const links = getAnnotations(again.pages[0]) as PdfLink[];

    expect(links).toHaveLength(5000);
    expect(links.every((link, i) => link.target?.page === again.pages[i % 10])).toBe(true);
  });

  it("areas of a page to redact", () => {
    // With marks in each other around the first one, which all have words that have to go
    const count = 60_000;
    const marks = `${"/P <</ActualText(a)>> BDC ".repeat(count)}0 0 5 5 re f ${"EMC ".repeat(count)}`;
    const text = `BT /F 5 Tf 0 20 Td ${"0 1 Td (some text) Tj ".repeat(900)}ET`;
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          3: `<</Type/Page/Parent 2 0 R/MediaBox[0 0 1000 1000]/Contents 4 0 R/Resources<</Font<</F ${FONT}>>>>>>`,
          4: streamSource(marks + text),
        },
      }),
    );
    const [page] = pdf.pages;

    redact(page, [
      { x: 0, y: 990, width: 10, height: 10 },
      ...numbers(2000).map(i => ({ x: 200 + (i % 50) * 10, y: 100 + i / 4, width: 5, height: 5 })),
    ]);

    // The text is between the areas, so all of it stays
    expect(extractText(page).text.match(/some text/g)).toHaveLength(900);
  });

  it("pages with the same stamp to redact", () => {
    const pdf = withPages(1500);
    const stamp = createStamp(pdf, { width: 50, height: 50 });

    drawRectangle(stamp, { x: 0, y: 0, width: 10, height: 10 }, { fill: "#000" });
    drawRectangle(stamp, { x: 30, y: 30, width: 10, height: 10 }, { fill: "#000" });
    pdf.pages.forEach(page => drawStamp(page, { stamp, x: 0, y: 0 }));

    for (const page of pdf.pages) {
      redact(page, { x: 0, y: 0, width: 20, height: 20 });
    }

    const { objects } = loadPdf(savePdf(pdf));
    const kinds = [...objects.numbers()].map(i => toDict(objects.get(i))?.name("Subtype"));

    // Each page has what is left of it, and the original is gone
    expect(kinds.filter(kind => kind === "Form")).toHaveLength(1500);
  });
});
