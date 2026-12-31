/** Values of drawings that cannot be: an error during development, and a warning in production. */

import { makeJpeg, makePng, textOf } from "@kradat/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { deflateSync } from "node:zlib";

import {
  addFileAnnotation,
  addMarkup,
  addNote,
  addReply,
  addStampAnnotation,
  addTextBoxAnnotation,
} from "../annotations/add-comments";
import { addLink } from "../annotations/add-link";
import {
  addEllipseAnnotation,
  addInkAnnotation,
  addPolygonAnnotation,
  addPolyLineAnnotation,
  addRectangleAnnotation,
} from "../annotations/add-shapes";
import { getAnnotations, type PdfLink, removeAnnotation } from "../annotations/annotation";
import type { Destination } from "../annotations/destination";
import { flattenAnnotation } from "../annotations/flatten-annotations";
import { updateAnnotation } from "../annotations/update-annotation";
import type { TextDirection } from "../fonts/bidi";
import { addButton, addTextField } from "../forms/add-field";
import type { ButtonAction } from "../forms/button-action";
import { flattenField } from "../forms/flatten-form";
import { getButton, getTextField } from "../forms/get-fields";
import { removeField } from "../forms/remove-field";
import { updateField } from "../forms/update-field";
import type { Canvas, Place } from "../graphics/canvas";
import type { Color } from "../graphics/color";
import { drawGroup } from "../graphics/draw-group";
import { drawImage, drawStamp } from "../graphics/draw-image";
import { drawEllipse, drawLine, drawPath, drawRectangle } from "../graphics/draw-shapes";
import { drawText } from "../graphics/draw-text";
import { loadImage } from "../graphics/image";
import type { Matrix, Point } from "../graphics/matrix";
import { createStamp } from "../graphics/stamp";
import { drawTable, type DrawTableOptions, type TableRow } from "../graphics/table";
import type { PdfTag } from "../graphics/tags";
import { drawSvg } from "../svg/draw-svg";
import { PdfError } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { extractText } from "../text/extract-text";
import { extractTextIn } from "../text/page-text";
import { addPagesFrom } from "./add-pages-from";
import { addAttachment } from "./attachments";
import { addBookmark, getBookmarks, removeBookmark, updateBookmark } from "./bookmarks";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { addLayer, updateLayer } from "./layers";
import { loadPdf } from "./load";
import { mergePdfs } from "./merge";
import type { PdfPage, Rotation } from "./page";
import { pageContent } from "./page-content";
import { addPage } from "./pages";
import { redact } from "./redact";
import { savePdf } from "./save";
import { updateInfo } from "./update-info";
import { updatePage } from "./update-page";
import { updatePdf } from "./update-pdf";

const AT = { x: 10, y: 20 };
const BOX = { ...AT, width: 30, height: 40 };
const [FROM, TO] = [
  { x: 0, y: 0 },
  { x: 9, y: 9 },
];
const RED_TO_BLUE = { linear: ["#f00", "#00f"] } as const;
const DAMAGED = makePng({
  ...{ width: 1, height: 1, bits: 8, type: 0, data: new Uint8Array(0) },
});

interface Case {
  name: string;
  draw: (page: PdfPage, pdf: PdfDocument) => unknown;
  /** What the warning says about it */
  about: string;
  outcome: string;
  /** What is on the page instead. Undefined if nothing is */
  instead?: string;
}

const COLORS: Case[] = [
  {
    name: "the text of a color",
    draw: page => drawRectangle(page, BOX, { fill: "#zz" }),
    about: "This is not a color: #zz",
    outcome: "Kradat uses black instead",
    instead: "0 0 0 rg",
  },
  {
    name: "the parts of a color",
    draw: page =>
      drawText(page, { text: "a", x: 0, y: 0 }, { color: { rgb: [255, -1, Number.NaN] } }),
    about: "from 0 to 1, and cannot be 255, -1, NaN",
    outcome: "the nearest numbers",
    instead: "1 0 0 rg",
  },
  {
    // It stopped the program in production
    name: "a color that is an object without parts",
    draw: page => drawRectangle(page, BOX, { fill: {} as Color }),
    about: "This is not a color: {}",
    outcome: "Kradat uses black instead",
    instead: "0 0 0 rg",
  },
  {
    // The message was to have all of it, so that there was a TypeError also in production
    name: "a color that contains itself",
    draw: page => drawRectangle(page, BOX, { fill: page as unknown as Color }),
    about: "This is not a color: a value of the type object",
    outcome: "Kradat uses black instead",
    instead: "0 0 0 rg",
  },
  {
    name: "a color that JSON cannot write",
    draw: page => drawRectangle(page, BOX, { fill: 5n as unknown as Color }),
    about: "This is not a color: a value of the type bigint",
    outcome: "Kradat uses black instead",
    instead: "0 0 0 rg",
  },
  {
    // It was written with two numbers, which damages the page
    name: "a color with too few parts",
    draw: page =>
      drawText(page, { text: "a", x: 0, y: 0 }, { color: { rgb: [1, 0] } as unknown as Color }),
    about: 'This is not a color: {"rgb":[1,0]}',
    outcome: "Kradat ignores it",
    instead: "0 0 0 rg",
  },
  {
    name: "a color of a gradient",
    draw: page => drawRectangle(page, BOX, { fill: { linear: ["#zz", "#fff"] } }),
    about: "This is not a color: #zz",
    outcome: "Kradat uses black instead",
    instead: "/Sh1 sh",
  },
];

const LINES: Case[] = [
  {
    name: "the width of a line",
    draw: page => drawLine(page, { from: FROM, to: TO }, { strokeWidth: -1 }),
    about: "The strokeWidth of a line cannot be -1",
    outcome: "Kradat uses 1 instead",
    instead: "9 9 l",
  },
  {
    name: "the width of a line around an area",
    draw: page => drawRectangle(page, BOX, { stroke: "#f00", strokeWidth: Number.NaN }),
    about: "The strokeWidth of a line cannot be NaN",
    outcome: "Kradat uses 1 instead",
    instead: "1 0 0 RG",
  },
  {
    name: "the dashes of a line",
    draw: page => drawLine(page, { from: FROM, to: TO }, { dash: [Infinity, 1] }),
    about: "The dash of a line has to be a list of lengths, and cannot be Infinity, 1",
    outcome: "a solid line",
    instead: "9 9 l",
  },
];

const PATTERNS_AND_OUTLINES: Case[] = [
  {
    name: "how far a corner goes",
    draw: page => drawLine(page, { from: FROM, to: TO }, { miterLimit: 0 }),
    about: "is 1 or more, and cannot be 0",
    outcome: "Kradat uses 10 instead",
    instead: "9 9 l",
  },
  {
    name: "the size of what is repeated",
    draw: page =>
      drawRectangle(page, BOX, {
        stroke: "#f00",
        fill: { pattern: () => undefined, width: Infinity, height: 5 },
      }),
    about: "cannot be Infinity × 5",
    outcome: "Kradat leaves the pattern out",
    instead: "10 20 30 40 re",
  },
  {
    name: "the line around letters",
    draw: page =>
      drawText(
        page,
        { text: ["a", { text: "b", underline: true }], x: 0, y: 0 },
        { outline: { stroke: "#f00", strokeWidth: -1 } },
      ),
    about: "The strokeWidth of a line cannot be -1",
    outcome: "Kradat uses 1 instead",
    instead: "1 0 0 RG",
  },
  {
    name: "the color of the line around letters",
    draw: page => drawText(page, { text: "a", x: 0, y: 0 }, { outline: { stroke: "#red" } }),
    about: "This is not a color: #red",
    outcome: "Kradat uses black instead",
    instead: "0 0 0 RG",
  },
];

const TEXTS: Case[] = [
  {
    name: "the size of a text",
    draw: page =>
      drawText(page, { text: ["a", { text: "b", underline: true }], x: 0, y: 0 }, { fontSize: 0 }),
    about: "has to be more than 0, and cannot be 0",
    outcome: "Kradat ignores it",
    instead: "/F1 12 Tf",
  },
  {
    name: "the width of a text",
    draw: page => drawText(page, { text: "a b", x: 0, y: 0 }, { width: -5 }),
    about: "has to be more than 0, not -5",
    outcome: "does not break the lines",
    instead: "(a b) Tj",
  },
  {
    name: "the fonts of a text",
    draw: page =>
      drawText(page, { text: ["a", { text: "b", underline: true }], x: 0, y: 0 }, { font: [] }),
    about: "The list of fonts is empty",
    outcome: "Kradat ignores it",
    instead: "/F1 12 Tf",
  },
];

for (const [name, value] of [
  ["lineHeight", -1],
  ["letterSpacing", Number.NaN],
  ["rise", Infinity],
] as const) {
  TEXTS.push({
    name: `the ${name} of a text`,
    draw: page =>
      drawText(
        page,
        { text: ["a", { text: "b", underline: true }], x: 0, y: 0 },
        { [name]: value },
      ),
    about: `The ${name} of text cannot be ${value}`,
    outcome: "Kradat ignores it",
    instead: "(a) Tj",
  });
}

TEXTS.push({
  name: "the height of a text on each page",
  draw: page => {
    let { rest } = drawText(page, { text: "a\nb\nc", x: 0, y: 0 }, { height: 5 });

    // There were new pages without an end
    while (rest) {
      ({ rest } = drawText(page, { text: rest, x: 0, y: 0 }, { height: 5 }));
    }
  },
  about: "A height of 5 has no space for a line of the text",
  outcome: "Kradat draws one line anyway",
  instead: "(c) Tj",
});

const ROWS = [
  ["a", "b"],
  ["c", "d"],
];
const table = (options: DrawTableOptions, rows: unknown = ROWS, place: Partial<Point> = {}) => {
  return (page: PdfPage) =>
    drawTable(
      page,
      { rows: rows as readonly TableRow[], ...AT, ...place },
      { padding: 2, ...options },
    );
};

const TABLES: Case[] = [
  {
    name: "the space in the cells of a table",
    draw: table({ padding: { x: -1, y: 3 } }),
    about: "The padding of a table cannot be -1",
    outcome: "Kradat uses 6 instead",
    instead: "(d) Tj",
  },
  {
    name: "the width of a table",
    draw: table({ width: Number.NaN }),
    about: "The width of a table has to be more than 0, not NaN",
    outcome: "as wide as its cells need",
    instead: "(d) Tj",
  },
  {
    name: "a table that is too narrow for its cells",
    draw: table({ width: 10 }),
    about: "has to be at least 22 wide, not 10",
    outcome: "Kradat makes the table wider",
    instead: "9.75 20 m",
  },
  {
    name: "a table that is too narrow for its columns",
    draw: table({ width: 50, columns: [{ width: 60 }, { width: 70 }] }),
    about: "has to be at least 130 wide, not 50",
    outcome: "Kradat makes the table wider",
    instead: "(d) Tj",
  },
  {
    name: "a column that is too narrow for anything",
    draw: table({ columns: [{ width: 4 }] }),
    about: "A column of a table cannot be 4 wide with its padding",
    outcome: "Kradat uses 16 instead",
    instead: "(d) Tj",
  },
  {
    name: "a column without a width",
    draw: table({ columns: [{ width: Number.NaN }] }),
    about: "A column of a table cannot be NaN wide",
    outcome: "as wide as its cells need",
    instead: "(d) Tj",
  },
  {
    // Such as a price times a quantity that is missing. It was on the bill
    name: "a cell with a number that is none",
    draw: table({}, [["a", Number.NaN, "d"]]),
    about: "A cell of a table cannot be NaN",
    outcome: "The cell is empty",
    instead: "(d) Tj",
  },
  {
    name: "the height of a table",
    draw: table({ height: Number.NaN }),
    about: "The height of a table cannot be NaN",
    outcome: "Kradat draws all rows",
    instead: "(d) Tj",
  },
  {
    name: "the height of the rows of a table",
    draw: table({ columns: [{ minHeight: -5 }] }),
    about: "The minHeight of a table row cannot be -5",
    outcome: "Kradat ignores it",
    instead: "(d) Tj",
  },
  {
    // Each of the cells said it, and once more for each time that it was measured
    name: "the size of the text in a table",
    draw: table({ fontSize: -1, head: [["e", "f"]] }),
    about: "The fontSize has to be more than 0, and cannot be -1",
    outcome: "Kradat ignores it",
    instead: "/F1 12 Tf",
  },
  {
    name: "the size of the text in a column",
    draw: table({ columns: [{ fontSize: 0 }] }),
    about: "The fontSize has to be more than 0, and cannot be 0",
    outcome: "Kradat ignores it",
    instead: "/F1 12 Tf",
  },
  {
    name: "the color of the text in a table",
    draw: table({ color: "#zz" }),
    about: "This is not a color: #zz",
    outcome: "Kradat ignores it",
    instead: "0 0 0 rg",
  },
  {
    name: "the color behind the rows of a table",
    draw: table({ stripe: { gray: 7 } }, [...ROWS, ...ROWS, ...ROWS]),
    about: "from 0 to 1, and cannot be 7",
    outcome: "the nearest numbers",
    instead: "1 g",
  },
  {
    name: "the lines of a table",
    draw: table({ strokeWidth: -1 }),
    about: "The strokeWidth of a line cannot be -1",
    outcome: "Kradat uses 0.5 instead",
    instead: "0.5 w",
  },
  {
    name: "how many columns a cell takes",
    draw: table({}, [["a", "b"], [{ text: "d", colSpan: 0 }]]),
    about: "A cell cannot span 0 columns",
    outcome: "Kradat uses 1 instead",
    instead: "(d) Tj",
  },
  {
    name: "how many rows a cell takes",
    draw: table({}, [[{ text: "a", rowSpan: 2.5 }, "b"], ["d"]]),
    about: "A cell cannot span 2.5 rows",
    outcome: "Kradat uses 1 instead",
    instead: "(d) Tj",
  },
  {
    // Databases give dates, and decimal numbers that are objects
    name: "a cell that is no text",
    draw: table({}, [
      [
        "a",
        new (class Decimal {
          toString = () => "12.50";
        })(),
      ],
    ]),
    about: "needs a text or a number, and not 12.50",
    outcome: "Kradat writes it as a text",
    instead: "(12.50) Tj",
  },
  {
    name: "the text of a cell that is none",
    draw: table({}, [["a", { text: true }]]),
    about: "needs a text or a number, and not true",
    outcome: "Kradat writes it as a text",
    instead: "(true) Tj",
  },
  {
    name: "a head that is not a list of rows",
    draw: table({ head: ["ab"] as unknown as TableRow[] }),
    about: "A row of a table has to be a list of cells",
    outcome: "Kradat uses it as one cell",
    instead: "(ab) Tj",
  },
  {
    name: "a drawing in a cell",
    draw: table({}, [["d", { draw: (cell: Canvas) => drawRectangle(cell, BOX, { fill: "#zz" }) }]]),
    about: "This is not a color: #zz",
    outcome: "Kradat uses black instead",
    instead: "(d) Tj",
  },
];

const OTHERS: Case[] = [
  {
    name: "how much can be seen through it",
    draw: page => drawRectangle(page, BOX, { opacity: -3 }),
    about: "from 0 to 1, and cannot be -3",
    outcome: "Kradat uses 0 instead",
    instead: "/GS1 gs",
  },
  {
    name: "how much can be seen through a group",
    draw: page => drawGroup(page, { opacity: Number.NaN }, () => drawRectangle(page, BOX)),
    about: "from 0 to 1, and cannot be NaN",
    outcome: "Kradat uses 1 instead",
    instead: "/X1 Do",
  },
  {
    name: "the path of an SVG",
    draw: page => drawPath(page, "M 0 0 L 5 5 L 7", { stroke: "#000" }),
    about: "This is not a valid SVG path",
    outcome: "up to there",
    instead: "5 5 l",
  },
  {
    // It is written once to know its size, and once more as a frame
    name: "the path of an SVG with a gradient",
    draw: page => drawPath(page, "M 0 0 L 5 5 L 7", { fill: RED_TO_BLUE, stroke: RED_TO_BLUE }),
    about: "This is not a valid SVG path",
    outcome: "up to there",
    instead: "5 5 l",
  },
  {
    name: "what a group shows, as a path",
    draw: page => drawGroup(page, { clip: "M 0 0 L" }, () => drawRectangle(page, BOX)),
    about: "This is not a valid SVG path",
    outcome: "Kradat cuts nothing off",
    instead: "10 20 30 40 re",
  },
  {
    name: "what a group shows, as a box",
    draw: page =>
      drawGroup(page, { clip: { ...BOX, x: Number.NaN } }, () => drawRectangle(page, BOX)),
    about: "A position or a size cannot be NaN",
    outcome: "Kradat cuts nothing off",
    instead: "10 20 30 40 re",
  },
  {
    // It stopped with an error that said nothing about it
    name: "how a group is moved, as files have it",
    draw: page =>
      drawGroup(page, { transform: [2, 0, 0, 2, 0, 0] as unknown as Matrix }, () =>
        drawRectangle(page, BOX),
      ),
    about: "The transform has to be a Matrix",
    outcome: "Kradat ignores it",
    instead: "10 20 30 40 re",
  },
];

const LEFT_OUT: Case[] = [
  {
    name: "the place of a shape",
    draw: page => drawRectangle(page, { ...BOX, y: Number.NaN }),
    about: "A position or a size cannot be NaN",
    outcome: "Kradat leaves the drawing out",
  },
  {
    name: "the place of a text",
    draw: page =>
      drawText(page, { text: "a", x: Number.NaN, y: 0 }, { link: { url: "https://example.com" } }),
    about: "A position or a size cannot be NaN",
    outcome: "Kradat leaves the drawing out",
  },
  {
    name: "the place of a stamp",
    draw: (page, pdf) =>
      drawStamp(
        page,
        { stamp: createStamp(pdf, { width: 10, height: 10 }), x: 0, y: 0 },
        { width: Infinity },
      ),
    about: "A position or a size cannot be",
    outcome: "Kradat leaves the drawing out",
  },
  {
    name: "the size of a stamp that is distorted",
    draw: (page, pdf) =>
      drawStamp(
        page,
        { stamp: createStamp(pdf, { width: 10, height: 10 }), ...AT },
        { height: BOX.height, width: Number.NaN, fit: "stretch" },
      ),
    about: "A position or a size cannot be NaN",
    outcome: "Kradat leaves the drawing out",
  },
  {
    name: "the place of a group",
    draw: page =>
      drawGroup(page, { x: Number.NaN }, () => {
        drawText(page, { text: "a", x: 0, y: 0 }, { link: { url: "https://example.com" } });
        drawGroup(page, { opacity: 0.5 }, () => drawRectangle(page, BOX));
      }),
    about: "A position or a size cannot be NaN",
    outcome: "Kradat leaves the drawing out",
  },
  {
    // The error came in the middle of what the group writes, and the next drawings went on from there
    name: "the scale of a group",
    draw: page => drawGroup(page, { scale: Infinity }, () => drawRectangle(page, BOX)),
    about: "A position or a size cannot be",
    outcome: "Kradat leaves the drawing out",
  },
  {
    // It was a drawing that nobody could see, and nobody heard of
    name: "the scale of a path",
    draw: page => drawPath(page, "M 0 0 L 5 5", { scale: Number.NaN }),
    about: "A position or a size cannot be NaN",
    outcome: "Kradat leaves the drawing out",
  },
  {
    name: "the place of what is repeated",
    draw: page =>
      drawRectangle(page, BOX, {
        fill: { pattern: () => undefined, width: 5, height: 5, x: Number.NaN },
      }),
    about: "A position or a size cannot be NaN",
    outcome: "Kradat leaves the drawing out",
  },
  {
    name: "a circle without a radius",
    // @ts-expect-error It needs both, or a radius
    draw: page => drawEllipse(page, { x: 0, y: 0, radiusX: 5 }),
    about: "needs a radius",
    outcome: "Kradat leaves the drawing out",
  },
  {
    name: "the file of an image",
    draw: page => drawImage(page, { image: DAMAGED, x: 0, y: 0 }, { width: 10 }),
    about: "no pixels",
    outcome: "Kradat leaves the image out",
  },
  {
    name: "a file that is no image",
    draw: page => drawImage(page, { image: new Uint8Array(9), x: 0, y: 0 }),
    about: "This is not an image",
    outcome: "Kradat leaves the image out",
  },
];

LEFT_OUT.push({
  name: "the place of a table",
  draw: table({}, ROWS, { x: Number.NaN }),
  about: "A position or a size cannot be NaN",
  outcome: "Kradat leaves the table out",
});

/** A box, where the size is an option. Only TypeScript says that it does not fit */
const SIZED_PLACE = BOX as Point as Place;
const SIZED: Case[] = [
  {
    name: "a width beside the place of a text",
    draw: page => drawText(page, { text: "a", ...SIZED_PLACE, height: undefined }),
    about: "Pass the width in the options",
    outcome: "Kradat ignores it there",
    instead: "(a) Tj",
  },
  {
    name: "a size beside the place of a table",
    draw: page => drawTable(page, { rows: ROWS, ...SIZED_PLACE }),
    about: "Pass the width and the height in the options",
    outcome: "Kradat ignores it there",
    instead: "(d) Tj",
  },
  {
    name: "a size beside the place of an image",
    draw: page =>
      drawImage(page, { image: makeJpeg({ width: 1, height: 1, components: 3 }), ...SIZED_PLACE }),
    about: "Pass the width and the height in the options",
    outcome: "Kradat ignores it there",
    instead: "/X1 Do",
  },
];

/** Another thing has the name already */
const TAKEN: Case[] = [
  {
    name: "the name of a file",
    draw: (_, pdf) => {
      const file = { name: "a.txt", data: new Uint8Array(1) };

      return [addAttachment(pdf, file), addAttachment(pdf, file)];
    },
    about: 'already has a file "a.txt"',
    outcome: 'The new file is called "a (2).txt"',
  },
  {
    name: "the name of a field",
    draw: (page, pdf) => {
      const field = { name: "a.b", page, ...BOX };

      return [addTextField(pdf, field), addTextField(pdf, field)];
    },
    about: 'already has a field "a.b"',
    outcome: 'The new field is called "a.b (2)"',
  },
  {
    name: "a bookmark in front of one that is somewhere else",
    draw: (_, pdf) => {
      const first = addBookmark(pdf, "First");

      return addBookmark(first, "Second", { before: first });
    },
    about: 'The bookmark "First" is not in this list of bookmarks',
    outcome: "Kradat adds the new bookmark at the end",
  },
];

const COMMENTS: Case[] = [
  {
    name: "the place of a note",
    draw: page => addNote(page, { x: Number.NaN, y: 0, contents: "Here" }),
    about: "A position or a size cannot be NaN",
    outcome: "Kradat leaves it out",
  },
  {
    name: "the place of a link",
    draw: page =>
      addLink(page, {
        area: { ...BOX, height: Number.NaN },
        target: { url: "https://example.com" },
      }),
    about: "A position or a size cannot be NaN",
    outcome: "Kradat leaves it out",
  },
  {
    name: "a signature without a line",
    draw: page => addInkAnnotation(page, [[]]),
    about: "at least one line with a point",
    outcome: "Kradat leaves it out",
  },
  {
    name: "an area with two corners",
    draw: page => addPolygonAnnotation(page, [FROM, TO]),
    about: "at least three corners",
    outcome: "Kradat leaves it out",
  },
  {
    name: "a line with one point",
    draw: page => addPolyLineAnnotation(page, [FROM], { end: "OpenArrow" }),
    about: "at least two points",
    outcome: "Kradat leaves it out",
  },
  {
    name: "an ellipse without a radius",
    // @ts-expect-error It needs one
    draw: page => addEllipseAnnotation(page, { x: 0, y: 0 }),
    about: "needs a radius",
    outcome: "Kradat leaves it out",
  },
  {
    name: "an answer to a comment that is gone",
    draw: page => {
      const note = addNote(page, { x: 0, y: 0, contents: "Here" });

      removeAnnotation(note.page, note);

      return addReply(note, "Where?");
    },
    about: "The comment was removed from its page",
    outcome: "Kradat leaves it out",
  },
];

const CASES = [
  ...[...COLORS, ...LINES, ...PATTERNS_AND_OUTLINES, ...TEXTS, ...TABLES],
  ...[...OTHERS, ...LEFT_OUT, ...COMMENTS, ...SIZED, ...TAKEN],
];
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

const contentOf = (page: PdfPage): string[] =>
  textOf(pageContent(page.dict)).split("\n").filter(Boolean);

/** The page after it was saved, which is where wrong numbers would be an error too */
const saved = (pdf: PdfDocument): PdfPage => loadPdf(savePdf(pdf)).pages[0];

/** What each page has, and what is left of groups */
const EMPTY = ["q", "1 0 0 -1 0 841.89 cm", "Q"];

describe("values that cannot be", () => {
  for (const { name, draw, about, outcome, instead } of CASES) {
    it(`are an error during development: ${name}`, () => {
      process.env.NODE_ENV = "development";

      const pdf = createPdf();
      const page = addPage(pdf);
      let error: unknown;

      try {
        draw(page, pdf);
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(PdfError);
      expect(String(error)).toContain(about);
      // Whoever catches it can go on
      expect(getAnnotations(page).length).toBe(0);

      const content = contentOf(saved(pdf));
      const count = (operator: string) => content.filter(line => line === operator).length;

      expect(count("q")).toBe(count("Q"));
    });

    it(`are a warning in production, and the rest is there: ${name}`, () => {
      process.env.NODE_ENV = "production";

      const pdf = createPdf();
      const page = addPage(pdf);

      draw(page, pdf);
      draw(page, pdf);
      drawText(page, { text: "After it", x: 0, y: 0 });

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(about);
      expect(warnings[0]).toContain(outcome);

      const result = saved(pdf);
      const content = contentOf(result);

      expect(getAnnotations(result).length).toBe(0);
      expect(content).toContain("(After it) Tj");

      if (instead) {
        expect(content).toContain(instead);
      } else {
        // Nothing but the text
        expect(content.filter(line => !EMPTY.includes(line))).toHaveLength(6);
      }
    });

    it(`go to the caller once, wherever it runs: ${name}`, () => {
      for (const mode of ["development", "production"]) {
        process.env.NODE_ENV = mode;

        const seen: string[] = [];
        const pdf = createPdf({ onError: error => seen.push(error.message) });

        draw(addPage(pdf), pdf);

        expect([seen.length, warnings]).toEqual([1, []]);
        expect(seen[0]).toContain(about);
        saved(pdf);
      }
    });
  }
});

// It was black, or had a size of 12, whatever the rest looked like. Black cells hid their texts
describe("values that cannot be, in a part", () => {
  const LOOK = { color: "#f00", fontSize: 20, letterSpacing: 1, rise: 2 } as const;
  const WRONG_LOOK: Record<string, unknown> = {
    ...{ color: "#zz", fontSize: 0, letterSpacing: Number.NaN, rise: Infinity },
  };
  const WRONG_CELL = {
    ...WRONG_LOOK,
    fill: "#zz",
    align: "middle",
    verticalAlign: 5,
    minHeight: -5,
  };
  const CELL = { fill: "#0f0", align: "right", verticalAlign: "bottom", minHeight: 50 } as const;
  const url = "https://example.com";

  const text = (page: PdfPage, part: object, options: object = LOOK) =>
    drawText(page, { text: ["a", { text: "b", ...part }], x: 0, y: 0 }, options);
  const cells = (page: PdfPage, cell: object, options: object) =>
    table({ ...LOOK, ...options }, [["a", { text: "b", ...cell }], ["a"], ["a"]])(page);

  const PARTS: Record<string, [object, (page: PdfPage, part: object) => unknown]> = {
    "a part of a text": [WRONG_LOOK, text],
    "a part of a text with an empty color": [{ color: "" }, text],
    "a link in a text": [WRONG_LOOK, (page, part) => text(page, { ...part, link: { url } })],
    "the look of links": [
      WRONG_LOOK,
      (page, linkStyle) => text(page, { link: { url } }, { ...LOOK, linkStyle }),
    ],
    "a text that is a link": [
      WRONG_LOOK,
      (page, part) => text(page, {}, { ...part, link: { url }, linkStyle: LOOK }),
    ],
    "a cell": [
      WRONG_CELL,
      (page, cell) => cells(page, cell, { columns: [{}, { ...CELL, width: 60 }] }),
    ],
    "a cell with empty colors": [
      { color: "", fill: "" },
      (page, cell) => cells(page, cell, { columns: [{}, CELL] }),
    ],
    "a cell with a link": [
      WRONG_CELL,
      (page, cell) => cells(page, { ...cell, link: { url } }, { columns: [{}, CELL] }),
    ],
    "a column": [
      { ...WRONG_LOOK, verticalAlign: 5, minHeight: -5 },
      (page, column) =>
        cells(page, {}, { verticalAlign: "bottom", minHeight: 50, columns: [{}, column] }),
    ],
    "the head of a table": [
      WRONG_CELL,
      (page, headStyle) => cells(page, {}, { columns: [CELL], head: [["h"]], headStyle }),
    ],
    "a table": [
      { ...WRONG_LOOK, stripe: "#zz", stroke: "#zz", strokeWidth: -1 },
      (page, options) => table(options)(page),
    ],
    "the line of a cell": [
      { stroke: "#zz", strokeWidth: -1 },
      (page, bottom) => cells(page, { lines: { bottom } }, { stroke: "#00f", strokeWidth: 3 }),
    ],
  };

  for (const [name, [wrong, draw]] of Object.entries(PARTS)) {
    it(`are as in what is around it: ${name}`, () => {
      const contentWith = (part: object, seen: string[] = []): string[] => {
        const pdf = createPdf({ onError: error => seen.push(error.message) });

        draw(addPage(pdf), part);

        return contentOf(saved(pdf));
      };

      const expected = contentWith({});

      for (const [key, value] of Object.entries(wrong)) {
        const seen: string[] = [];

        expect([key, contentWith({ [key]: value }, seen)]).toEqual([key, expected]);
        expect(seen).toHaveLength(1);
      }
    });
  }
});

// It was a `RangeError`, which nobody could decide about
describe("dates that are none", () => {
  const wrong = new Date("yesterday");
  const written: Record<string, (pdf: PdfDocument, date: Date) => Date | undefined> = {
    "an attachment": (pdf, created) =>
      addAttachment(pdf, { name: "a.txt", data: new Uint8Array(1) }, { created }).created,
    "a file on a page": (pdf, modified) =>
      addFileAnnotation(
        addPage(pdf),
        { name: "a.txt", data: new Uint8Array(1), x: 0, y: 0 },
        { modified },
      ).file?.modified,
  };

  for (const [name, write] of Object.entries(written)) {
    it(`are left out in production: ${name}`, () => {
      const right = new Date(Date.UTC(2026, 0, 2));

      expect(() => write(createPdf(), wrong)).toThrow("This is not a valid date");
      process.env.NODE_ENV = "production";
      expect(write(createPdf(), wrong)).toBeUndefined();
      expect(warnings).toHaveLength(1);
      expect(write(createPdf(), right)).toEqual(right);
    });
  }

  it("leave the date of the document as it was", () => {
    const again = createPdf();
    const { info } = again;
    const date = new Date(Date.UTC(2026, 0, 2));

    updateInfo(again, { modified: date });
    expect(() => updateInfo(again, { modified: wrong })).toThrow("This is not a valid date");
    process.env.NODE_ENV = "production";
    updateInfo(again, { modified: wrong });
    expect(info.modified).toEqual(date);
    expect(warnings).toHaveLength(1);
    updateInfo(again, { modified: null });
    expect(info.modified).toBeUndefined();
  });
});

describe("wrong values elsewhere", () => {
  const newPage = () => {
    process.env.NODE_ENV = "production";

    const pdf = createPdf();

    return { pdf, page: addPage(pdf) };
  };

  it("have the nearest one in comments, in the file and in how they look", () => {
    const { pdf, page } = newPage();

    addRectangleAnnotation(page, BOX, { strokeWidth: -2, dash: [-1], opacity: 7, stroke: "#red" });
    addMarkup(page, BOX, { style: "highlight" as "Highlight", color: { gray: 3 } });
    addTextBoxAnnotation(
      page,
      { text: "a", ...AT },
      {
        width: BOX.width,
        height: BOX.height,
        fontSize: -1,
        color: "#zz",
        fill: "#yy",
        strokeWidth: -7,
      },
    );

    const [square, mark, text] = getAnnotations(saved(pdf));
    const lookOf = ({ dict }: typeof square) =>
      textOf(decodeStream(dict.dict("AP")!.stream("N")!).data);

    expect(square.dict.numbers("C")).toEqual([0, 0, 0]);
    expect(square.dict.number("CA")).toBe(1);
    expect(square.dict.dict("BS")?.number("W")).toBe(1);
    expect(square.dict.dict("BS")?.has("D")).toBe(false);
    expect(square.box).toEqual({ x: 10, y: 20, width: 30, height: 40 });
    expect(lookOf(square)).toContain("0 0 0 RG");
    expect([mark.type, mark.color]).toEqual(["Highlight", { gray: 1 }]);
    expect(lookOf(mark)).toContain("1 g");
    expect(textOf(text.dict.string("DA")!.bytes)).toBe("/Helv 12 Tf 0 0 0 rg");
    expect(lookOf(text)).toContain("/F1 12 Tf");
    // One for each of them
    expect(warnings).toHaveLength(10);
  });

  // TypeScript says nothing about an option that nobody knows if it comes in a variable
  it("are told if an option has its name from version 0.3, and do nothing", () => {
    const old = { size: 40, color: "#f00" } as const;
    const calls: Array<(page: PdfPage, pdf: PdfDocument) => unknown> = [
      page => drawText(page, { text: "a", ...AT }, old),
      page => drawText(page, { text: [{ text: "a", ...old }], ...AT }),
      page => drawTable(page, { rows: [["a"]], ...AT }, old),
      page => drawTable(page, { rows: [[{ text: "a", ...old }]], ...AT }),
      page => redact(page, BOX, { text: "a", ...old }),
      (page, pdf) => addTextField(pdf, { name: "a", page, ...BOX }, old),
      (page, pdf) => updateField(addTextField(pdf, { name: "a", page, ...BOX }), old),
    ];

    for (const call of calls) {
      const { pdf, page } = newPage();

      warnings = [];
      call(page, pdf);
      expect(warnings).toEqual([
        'kradat: "size" is called "fontSize" now. Kradat ignores the old name',
      ]);
    }

    const { pdf, page } = newPage();
    const { lines } = drawText(page, { text: "a", ...AT }, old);

    expect(lines[0].fragments[0].style.fontSize).toBe(12);

    const other = newPage();

    addBookmark(other.pdf, "A", { target: { page: other.page } });
    warnings = [];
    addPagesFrom(pdf, other.pdf, { bookmarks: false } as object);
    expect(warnings).toEqual([
      'kradat: "bookmarks" is called "keepBookmarks" now. Kradat ignores the old name',
    ]);
    expect(getBookmarks(pdf)).toHaveLength(1);
    // Pages have a size, and that is still what it is called
    addPage(pdf, { size: "a5" });
    expect(warnings).toHaveLength(1);
  });

  it("have the nearest one in form fields", () => {
    const { pdf, page } = newPage();
    const look = { fill: "#zz", stroke: "#yy", color: "#xx" } as const;

    addTextField(
      pdf,
      { name: "a", page, ...BOX },
      { value: "a", fontSize: -4, strokeWidth: Number.NaN, ...look },
    );
    updateField(getTextField(pdf, "a"), { fontSize: Infinity, color: { gray: -1 } });

    const { dict } = getTextField(loadPdf(savePdf(pdf)), "a");

    expect(dict.dict("MK")?.numbers("BG")).toEqual([0, 0, 0]);
    expect(dict.dict("BS")?.number("W")).toBe(1);
    // As without a size, which is not 12 for a field
    expect(textOf(dict.string("DA")!.bytes)).toBe("/Helv 0 Tf 0 g");
    expect(warnings).toHaveLength(7);
    expect(warnings.filter(text => text.includes("Kradat uses auto instead"))).toHaveLength(1);
    expect(warnings.filter(text => text.includes("Kradat keeps the old value"))).toHaveLength(1);
  });

  // Nobody could save the document
  it("are left out of the places that links, bookmarks and buttons lead to", () => {
    const { pdf, page } = newPage();
    const wrong = Number.NaN;

    addLink(page, { area: BOX, target: { page, x: wrong, y: 40, zoom: Infinity } });
    addBookmark(pdf, "One", { target: { page, ...BOX, height: wrong, fit: "FitR" } });
    addButton(pdf, { name: "b", page, ...BOX }, { action: { page, y: wrong } });

    const file = loadPdf(savePdf(pdf));
    const [link] = getAnnotations(file.pages[0]);
    const [bookmark] = getBookmarks(file);
    const place = getButton(file, "b").dict.dict("A")?.array("D");

    expect(link.target).toEqual({ page: file.pages[0], y: 40 });
    const { y, height } = bookmark.target as Destination;

    expect(y).toBeCloseTo(20);
    expect(height).toBeCloseTo(page.height - 20);
    expect(place?.[3]).toBeCloseTo(page.height);
    expect(warnings).toHaveLength(4);
    expect(warnings[0]).toContain("The x of a target cannot be NaN. Kradat ignores it");

    process.env.NODE_ENV = "development";
    expect(() => addBookmark(pdf, "Two", { target: { page, y: wrong } })).toThrow(
      "The y of a target",
    );
    expect(getBookmarks(pdf)).toHaveLength(1);
  });

  // The file had what no viewer knows, or nobody could save it
  it("leave pages as they were", () => {
    const { pdf, page } = newPage();
    const box = { x: 0, y: 0, width: 50, height: 60 };

    updatePage(page, { rotation: 90 });
    updatePage(page, { mediaBox: box });

    for (const wrong of [45, Number.NaN, "90"]) {
      updatePage(page, { rotation: wrong as Rotation });
      expect(page.rotation).toBe(90);
    }

    for (const key of ["mediaBox", "cropBox", "bleedBox", "trimBox", "artBox"] as const) {
      updatePage(page, { [key]: { ...BOX, width: Number.NaN } });
      expect(page[key]).toEqual(box);
    }

    updatePdf(pdf, { direction: "rtl" });
    updatePdf(pdf, { direction: "left" as TextDirection });
    expect(pdf.direction).toBe("rtl");
    updatePdf(pdf, { direction: null });
    expect(pdf.direction).toBeUndefined();
    expect(warnings).toHaveLength(9);
    expect(warnings[0]).toContain(
      "by 0, 90, 180 or 270 degrees, and not by 45. Kradat keeps the old value",
    );
    expect(saved(pdf).mediaBox).toEqual(box);
  });

  // A title could say "NaN" or "[object Object]", and a number was a text here and nothing there
  it("are the same text everywhere", () => {
    const { pdf, page } = newPage();
    const day = new Date(0);
    const textsOf = (wrong: unknown): string[] => {
      const text = wrong as string;
      const on = (draw: (target: PdfPage) => unknown): string => {
        const target = addPage(pdf);

        draw(target);

        return extractText(target).text;
      };

      return [
        on(target => drawText(target, { text, ...AT })),
        on(target => drawText(target, { text: [{ text }], ...AT })),
        on(target => drawTable(target, { rows: [[text]], ...AT })),
        addNote(page, { ...AT, contents: text }).contents ?? "?",
        addTextBoxAnnotation(page, { ...AT, text }).contents ?? "?",
        addBookmark(pdf, text, { target: { page } }).title,
      ];
    };

    for (const [wrong, written] of [
      [5, "5"],
      [12n, "12"],
      [true, "true"],
      [day, day.toString()],
      [null, ""],
      [Number.NaN, ""],
      [Infinity, ""],
      [new Map(), ""],
      [() => "a", ""],
    ] as const) {
      expect(new Set(textsOf(wrong))).toEqual(new Set([written]));
    }
  });

  it("make pages of a4, which are not turned", () => {
    const { pdf } = newPage();
    const [a4] = pdf.pages;

    for (const size of [
      "A4",
      { width: Number.NaN, height: 5 },
      { width: Infinity, height: 5 },
      7,
    ]) {
      const { width, height } = addPage(pdf, { size: size as "a4" });

      expect([width, height]).toEqual([a4.width, a4.height]);
    }

    expect(addPage(pdf, { size: "a4", landscape: true }).width).toBe(a4.height);
    expect(addPage(pdf, { rotation: 45 as Rotation }).dict.has("Rotate")).toBe(false);
    expect(warnings).toHaveLength(5);
    expect(saved(pdf)).toBeDefined();
  });

  it("leave a button as it was, or without an action", () => {
    const { pdf, page } = newPage();
    const button = addButton(pdf, { name: "b", page, ...BOX }, { action: { type: "Print" } });
    const wrong = "https://example.com" as unknown as ButtonAction;

    updateField(button, { action: wrong });
    expect(button.dict.dict("A")?.name("N")).toBe("Print");
    updateField(button, { action: null });
    expect(button.dict.has("A")).toBe(false);
    expect(addButton(pdf, { name: "c", page, ...BOX }, { action: wrong }).dict.has("A")).toBe(
      false,
    );
    // The console hears of the same thing once
    expect(warnings).toHaveLength(1);
  });

  it("let a button do nothing without its address, or with fields that are no names", () => {
    const { pdf, page } = newPage();
    const button = addButton(pdf, { name: "b", page, ...BOX });
    const url = "https://example.com/form";

    for (const [i, action] of [
      // Such as an address from a setting that is missing. This was a TypeError
      { type: "SubmitForm", url: undefined },
      // Without names it would send all fields, or empty all of them
      { type: "SubmitForm", url, fields: "a" },
      { type: "ResetForm", fields: [button] },
    ].entries()) {
      updateField(button, { action: action as unknown as ButtonAction });
      expect(button.dict.has("A")).toBe(false);
      expect(warnings).toHaveLength(i + 1);
    }

    expect(saved(pdf)).toBeDefined();
  });

  it("leave out what is no font, such as the bytes of a file", () => {
    const { page } = newPage();
    const font = new Uint8Array(9) as unknown as "Courier";
    const { lines } = drawText(page, { text: "a", x: 0, y: 0 }, { font: [font, "Courier"] });

    expect(lines[0].fragments[0].font.name).toBe("Courier");
    expect(warnings[0]).toContain("Pass the result of loadFont()");
    expect(warnings[0]).toContain("Kradat uses the others");
  });

  it("are black for bookmarks", () => {
    const { pdf, page } = newPage();

    addBookmark(pdf, "One", { target: { page }, color: "#zz" });

    expect(getBookmarks(loadPdf(savePdf(pdf)))[0].color).toEqual({ rgb: [0, 0, 0] });
    expect(warnings).toHaveLength(1);
  });

  it("make a stamp that is empty, wherever it is drawn", () => {
    const { pdf, page } = newPage();
    const stamp = createStamp(pdf, { width: Number.NaN, height: 5 });

    drawText(stamp, { text: "a", x: 0, y: 0 });
    drawStamp(page, { stamp, x: 0, y: 0 }, { width: 5 });
    addStampAnnotation(page, { stamp, x: 0, y: 0 });
    saved(pdf);

    expect(warnings[0]).toContain("A stamp cannot be NaN × 5");
  });

  // The space for it is where the caller goes on
  it("give the space that an image would have taken", () => {
    const { page } = newPage();
    const draw = (size: { width?: number; height?: number }) =>
      drawImage(page, { image: DAMAGED, x: 1, y: 2 }, size);

    expect(draw({ width: 5, height: 6 })).toEqual({ x: 1, y: 2, width: 5, height: 6 });
    expect(draw({ width: 5 })).toEqual({ x: 1, y: 2, width: 5, height: 5 });
    expect(draw({ height: 6 })).toEqual({ x: 1, y: 2, width: 6, height: 6 });
    expect(draw({})).toEqual({ x: 1, y: 2, width: 0, height: 0 });
  });

  // Half of a picture after an upload that was interrupted looked as if it had to be so
  it("say that the file of an image ends too early", () => {
    const row = (value: number) => [0, value, value, value];
    const png = makePng({
      ...{ width: 1, height: 2, bits: 8, type: 2 },
      data: deflateSync(Uint8Array.from(row(9))),
    });
    const [cutPng, jpeg] = [png.subarray(0, -12), makeJpeg({ width: 1, height: 1, components: 3 })];
    const cutJpeg = Uint8Array.from([
      ...jpeg.subarray(0, -2),
      ...[0xff, 0xda, 0, 4, 1, 1, 7, 7, 7],
    ]);
    const cutSvg = '<svg width="9" height="9"><g><rect width="5" height="5"/>';

    process.env.NODE_ENV = "production";

    const { page } = newPage();

    drawImage(page, { image: cutPng, x: 0, y: 0 });
    drawImage(page, { image: loadImage(cutJpeg), x: 0, y: 0 });
    drawSvg(page, { svg: cutSvg, x: 0, y: 0 });

    expect(warnings).toEqual([
      "kradat: The PNG file ends too early. Kradat draws the part that is there",
      "kradat: The JPEG file has no end, so a part of the image can be missing. Kradat draws the part that is there",
      "kradat: The SVG file ends too early. Kradat draws the part that is there",
    ]);

    process.env.NODE_ENV = "test";
    warnings.length = 0;

    expect(() => drawImage(page, { image: cutPng, x: 0, y: 0 })).toThrow("ends too early");
    expect(() => drawSvg(page, { svg: cutSvg, x: 0, y: 0 })).toThrow("ends too early");
    // Some programs only forget the end, so this is no mistake
    drawImage(newPage().page, { image: cutJpeg, x: 0, y: 0 });
    expect(warnings).toHaveLength(1);
  });

  it("are the same for images that a plugin cannot read", () => {
    process.env.NODE_ENV = "production";

    const plugin = {
      name: "webp",
      imageDecoder: {
        canDecode: () => true,
        decode: () => {
          throw new RangeError("Out of bounds");
        },
      },
    };
    const page = addPage(createPdf({ plugins: [plugin] }));

    drawImage(page, { image: new Uint8Array(9), x: 0, y: 0 });

    expect(warnings).toEqual([
      "kradat: The plugin webp cannot read an image: Out of bounds. Kradat leaves the image out",
    ]);
  });

  // The rest came later, outside of the group: with another opacity, and without its layer
  it("say that what draws cannot be async", () => {
    // The linter finds it where TypeScript does not
    const wait = ((): unknown => Promise.resolve()) as () => void;
    const draws: Array<(page: PdfPage) => unknown> = [
      page => drawGroup(page, {}, wait),
      page => drawGroup(page, { x: Number.NaN }, wait),
      page => drawGroup(page, { mask: wait }, () => {}),
      page => drawRectangle(page, BOX, { fill: { pattern: wait, width: 5, height: 5 } }),
      page => drawTable(page, { rows: [[{ draw: wait }]], x: 0, y: 0 }),
    ];

    for (const draw of draws) {
      const told: string[] = [];

      draw(addPage(createPdf({ onError: ({ message }) => told.push(message) })));
      expect(told).toContain(
        "A function that draws cannot be async. Load everything first, and then draw",
      );
    }
  });

  // Drawings take the name of a tag as well, so it was "tag.dict is undefined"
  it("say that the tag of a link or a comment is none that a text can be", () => {
    const page = addPage(createPdf({ tagged: true }));
    const tag = "Link" as unknown as PdfTag;

    for (const add of [
      () => addLink(page, { area: BOX, target: { url: "https://example.com" } }, { tag }),
      () => addNote(page, { ...AT, contents: "a" }, { tag }),
    ]) {
      expect(add).toThrow('The tag has to be one that addTag() returned, and cannot be "Link"');
    }

    expect(getAnnotations(page)).toEqual([]);
  });

  it("cut nothing off a group, and not all that is outside of half a path", () => {
    const { pdf, page } = newPage();

    drawGroup(page, { clip: "M 0 0 L 5 0 L 5 5 L" }, () => drawRectangle(page, BOX));

    expect(contentOf(saved(pdf))).not.toContain("W");
  });

  // Without a frame, the gradient went over all of the page
  it("are not there for a path that is empty, which draws nothing", () => {
    const { pdf, page } = newPage();

    drawPath(page, "", { fill: RED_TO_BLUE });
    drawPath(page, " ", { stroke: "#f00" });

    expect(contentOf(saved(pdf))).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("do not hide what is in the code that draws a group", () => {
    const { pdf, page } = newPage();
    let isCalled = false;

    drawGroup(page, { x: Number.NaN }, () => {
      isCalled = true;
    });

    expect(isCalled).toBe(true);
    expect(() =>
      drawGroup(page, { x: Number.NaN }, () => {
        throw new RangeError("mine");
      }),
    ).toThrow("mine");
    drawRectangle(page, BOX);
    expect(contentOf(saved(pdf))).toContain("10 20 30 40 re");
  });

  // It was a TypeError about the code of Kradat, such as for a field that `getField()` did not find
  it("are told with the name of what is missing, if there is nothing to change or to remove", () => {
    const { pdf, page } = newPage();
    const calls: Record<string, (given: never) => void> = {
      field: given => removeField(pdf, given),
      "field ": given => flattenField(pdf, given),
      " field": given => updateField(given, { readOnly: true }),
      annotation: given => removeAnnotation(page, given),
      "annotation ": given => flattenAnnotation(page, given),
      " annotation": given => updateAnnotation(given, { contents: "a" }),
      bookmark: given => removeBookmark(pdf, given),
      " bookmark": given => updateBookmark(given, { title: "a" }),
      layer: given => updateLayer(given, { visible: false }),
      page: given => updatePage(given, { rotation: 90 }),
    };

    for (const [name, call] of Object.entries(calls)) {
      for (const [given, words] of [
        [undefined, "undefined"],
        ["a name", '"a name"'],
      ]) {
        expect(() => call(given as never)).toThrow(
          `The ${name.trim()} has to be an object, and cannot be ${words}`,
        );
      }
    }
  });

  // It went to the console, because a text does not know its document
  it("go to the caller if the area of a text is none", () => {
    const { pdf, page } = newPage();
    const heard: string[] = [];

    drawText(page, { text: "one", ...AT });

    const text = extractText(
      loadPdf(savePdf(pdf), { onWarning: ({ message }) => heard.push(message) }).pages[0],
    );

    expect(extractTextIn(text, undefined as never)).toBe("");
    expect(heard).toEqual(["This is not an area of a page"]);
    expect(warnings).toEqual([]);
  });

  it("are told if a name is empty, which nobody could find", () => {
    const { pdf, page } = newPage();
    const layer = addLayer(pdf, "Notes");
    const bookmark = addBookmark(pdf, "One");
    const told = (what: string, outcome: string) => `kradat: The ${what} cannot be ${outcome}`;

    addLayer(pdf, "");
    addBookmark(pdf, "");
    addAttachment(pdf, { name: "", data: new Uint8Array(1) });
    addFileAnnotation(page, { name: "", data: new Uint8Array(1), ...AT });
    updateLayer(layer, { name: "" });
    updateBookmark(bookmark, { title: "" });

    expect(warnings).toEqual([
      told("name of a layer", "empty. Kradat leaves it empty"),
      told("title of a bookmark", "empty. Kradat leaves it empty"),
      told("name of a file", "empty. Kradat leaves it empty"),
      told("name of a layer", '"". Kradat keeps the old value'),
      told("title of a bookmark", '"". Kradat keeps the old value'),
    ]);
    expect([layer.name, bookmark.title]).toEqual(["Notes", "One"]);

    // Files of other programs can have them, and that is not a mistake of whoever copies the pages
    warnings.length = 0;
    addPagesFrom(createPdf(), pdf, { pages: [0, 0] });
    expect(getBookmarks(mergePdfs([pdf])).map(({ title }) => title)).toEqual(["One", ""]);
    expect(warnings.filter(warning => warning.includes("empty"))).toEqual([]);
  });

  it("are told if there are no pages, because viewers cannot open the file", () => {
    process.env.NODE_ENV = "development";
    expect(() => savePdf(createPdf())).toThrow("The document has no pages. Add one with addPage()");

    process.env.NODE_ENV = "production";
    expect(loadPdf(savePdf(createPdf())).pages).toHaveLength(0);
    expect(warnings).toEqual([
      "kradat: The document has no pages. Add one with addPage(). Kradat writes the file, but most viewers cannot open it",
    ]);
  });
});
