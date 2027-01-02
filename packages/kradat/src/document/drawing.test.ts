import {
  bytesOf,
  joinTables,
  makeJpeg,
  makePdf,
  makeTrueType,
  streamSource,
  textOf,
  trueTypeTables,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { addNote } from "../annotations/add-comments";
import { addLink } from "../annotations/add-link";
import { getAnnotations } from "../annotations/annotation";
import { updateAnnotation } from "../annotations/update-annotation";
import { getStandardFont, loadFont } from "../fonts/font";
import { readFont } from "../fonts/read-font";
import { addSignatureField, addTextField } from "../forms/add-field";
import type { Canvas, DrawGroupOptions } from "../graphics/canvas";
import type { Color } from "../graphics/color";
import { drawGroup } from "../graphics/draw-group";
import { drawImage, drawStamp } from "../graphics/draw-image";
import { drawEllipse, drawLine, drawPath, drawRectangle } from "../graphics/draw-shapes";
import { drawText, layoutText } from "../graphics/draw-text";
import type { Gradient } from "../graphics/gradient";
import { Matrix, type Point } from "../graphics/matrix";
import { readContent } from "../graphics/read-content";
import { createStamp, type PdfStamp } from "../graphics/stamp";
import { drawSvg } from "../svg/draw-svg";
import { decodeStream } from "../syntax/filters";
import { PdfDict, PdfName, PdfStream, PdfString, type PdfValue } from "../syntax/values";
import { extractText } from "../text/extract-text";
import { addPagesFrom } from "./add-pages-from";
import { createPdf } from "./create";
import type { PdfDocument } from "./document";
import { drawPage } from "./draw-page";
import { flattenPdf } from "./flatten";
import { addLayer, updateLayer } from "./layers";
import { loadPdf } from "./load";
import type { PdfPage } from "./page";
import { pageContent } from "./page-content";
import { addPage } from "./pages";
import { savePdf } from "./save";
import { updatePage } from "./update-page";

const IMAGE = makeJpeg({ width: 30, height: 20, components: 3 });

const newPage = (): PdfPage => addPage(createPdf(), { size: { width: 200, height: 100 } });

/** The operators that a page has, one in each line */
function contentOf(page: PdfPage): string[] {
  page.context.settle();

  return textOf(pageContent(page.dict)).split("\n").filter(Boolean);
}

/** What one drawing writes, without what puts the first corner to the top */
function drawn(draw: (canvas: Canvas) => void): string[] {
  const page = newPage();

  draw(page);

  const lines = contentOf(page);

  expect(lines.slice(0, 3)).toEqual(["q", "1 0 0 -1 0 100 cm", "q"]);
  expect(lines.slice(-2)).toEqual(["Q", "Q"]);

  return lines.slice(3, -2);
}

const resource = (page: PdfPage, kind: string, name: string): PdfDict | undefined =>
  page.dict.dict("Resources")?.dict(kind)?.dict(name);

/** The text of a page, by the fonts in it */
function textIn(page: PdfPage): string {
  let text = "";
  let font: PdfDict | undefined;

  page.context.settle();
  readContent(pageContent(page.dict), (operator, operands) => {
    if (operator === "Tf" && operands[0] instanceof PdfName) {
      font = resource(page, "Font", operands[0].text);
    }

    for (const item of operands.flat<PdfValue[]>()) {
      if (operator.startsWith("T") && item instanceof PdfString && font) {
        text += readFont(font)
          .glyphs(item.bytes)
          .map(glyph => glyph.text)
          .join("");
      }
    }
  });

  return text;
}

const AT = { x: 0, y: 0 };
const RED_TO_BLUE: Gradient = { linear: ["#f00", "#00f"] };
const FADING: Gradient = { linear: ["#f00", { color: "#f00", opacity: 0 }] };

/**
 * From where to where a gradient goes, by its pattern in the file: x and y of both ends.
 *
 * @param start What turns the units of the canvas into those that its content starts with
 */
function endsIn(resources: PdfDict | undefined, start: Matrix): number[] {
  const pattern = resources?.dict("Pattern")?.dict("P1");
  const matrix = Matrix.from(pattern?.numbers("Matrix"))?.andThen(start.inverse!);

  return [0, 1]
    .map(x => matrix!.apply({ x, y: 0 }))
    .flatMap(({ x, y }) => [x, y])
    .map(value => Math.round(value * 1000) / 1000);
}

function endsOf(draw: (canvas: Canvas) => void): number[] {
  const page = newPage();

  draw(page);

  return endsIn(page.dict.dict("Resources"), new Matrix(1, 0, 0, -1, 0, 100));
}

describe("Letters with several colors", () => {
  // They were drawn in one color, and nobody heard of it
  it("are a warning, once for each font", () => {
    const glyphs = [
      { name: ".notdef", width: 500 },
      { chars: "a", width: 500, box: [0, 0, 500, 500] as [number, number, number, number] },
      { chars: "😀", width: 900, box: [0, 0, 900, 900] as [number, number, number, number] },
    ];
    // One glyph with one layer: number 2
    const COLR = [0, 0, 0, 1, 0, 0, 0, 14, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 1];
    const font = loadFont(joinTables({ ...trueTypeTables(glyphs), COLR }));
    const told: string[] = [];
    const pdf = createPdf({ onWarning: ({ code, message }) => told.push(`${code}: ${message}`) });
    const page = addPage(pdf);

    drawText(page, { text: "a", x: 0, y: 0 }, { font });
    expect(told).toEqual([]);
    drawText(page, { text: "a 😀", x: 0, y: 20 }, { font: [font, "Helvetica"] });
    drawText(page, { text: "😀", x: 0, y: 40 }, { font });
    expect(told).toEqual([
      "unsupported: Kradat cannot draw the colors that the font TestFont has for 😀",
    ]);
  });
});

describe("Shapes", () => {
  it("are black without a color", () => {
    expect(drawn(page => drawRectangle(page, { x: 10, y: 20, width: 30, height: 40 }))).toEqual([
      "0 0 0 rg",
      "10 20 30 40 re",
      "f",
    ]);
  });

  it("are dots if lines have no length, but round or square ends", () => {
    // PDF.js showed nothing, and PDF has no square dots
    const at = { x: 20, y: 30 };
    const dot = (cap?: "round" | "square"): string[] => [
      drawn(page => drawLine(page, { from: at, to: at }, { cap, strokeWidth: 10 })).slice(-2)[0],
      drawn(page => drawPath(page, "M20 30z", { cap, stroke: "#000", strokeWidth: 10 })).slice(
        -2,
      )[0],
      drawn(page =>
        drawSvg(page, {
          svg: `<svg width="99" height="99"><path d="M20 30h0" stroke="red" stroke-width="10"
            stroke-linecap="${cap ?? "butt"}"/></svg>`,
          x: 0,
          y: 0,
        }),
      ).find((line, i, lines) => lines[i + 1] === "S") as string,
    ];

    expect(dot("round")).toEqual(Array(3).fill("20.01 30 l"));
    expect(dot("square")).toEqual(Array(3).fill("20.01 30 l"));
    expect(dot()).toEqual(["20 30 l", "h", "20 30 l"]);
  });

  it("have an area and a line", () => {
    const lines = drawn(page =>
      drawEllipse(
        page,
        { x: 50, y: 50, radius: 10 },
        {
          fill: "#f00",
          stroke: { gray: 0.5 },
          strokeWidth: 2,
          dash: [3, 1],
          dashOffset: 1,
          miterLimit: 4,
          cap: "round",
          join: "bevel",
        },
      ),
    );

    expect(lines.slice(0, 8)).toEqual([
      "1 0 0 rg",
      "0.5 G",
      "2 w",
      "1 J",
      "2 j",
      "4 M",
      "[3 1] 1 d",
      "60 50 m",
    ]);
    expect(lines.at(-1)).toBe("B");
    expect(
      drawn(page =>
        drawRectangle(page, { x: 0, y: 0, width: 1, height: 1 }, { stroke: "#000" }),
      ).at(-1),
    ).toBe("S");
  });

  it("are lines", () => {
    expect(drawn(page => drawLine(page, { from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }))).toEqual([
      "0 0 0 RG",
      "1 2 m",
      "3 4 l",
      "S",
    ]);
  });

  it("are paths at any place and size", () => {
    expect(
      drawn(page => drawPath(page, "M0 0H1V1Z", { x: 5, y: 6, scale: 2, fillRule: "evenodd" })),
    ).toEqual(["2 0 0 2 5 6 cm", "0 0 0 rg", "0 0 m", "1 0 l", "1 1 l", "h", "f*"]);
  });

  it("have gradients, in the frame of their outline", () => {
    const linear: Color[] = ["#f00", "#00f"];
    const page = newPage();

    drawRectangle(page, { x: 10, y: 20, width: 30, height: 40 }, { fill: { linear } });

    expect(contentOf(page).slice(3, -2)).toEqual([
      "q",
      "10 20 30 40 re",
      "W",
      "n",
      "0 40 -40 0 25 20 cm",
      "/Sh1 sh",
      "Q",
    ]);
    expect(resource(page, "Shading", "Sh1")?.number("ShadingType")).toBe(2);
    expect(
      drawn(canvas =>
        drawPath(canvas, "M0 0H10V10Z", { fill: { radial: linear }, fillRule: "evenodd" }),
      ).slice(4),
    ).toEqual(["h", "W*", "n", "5 0 0 5 5 5 cm", "/Sh1 sh", "Q"]);
  });

  it("have their line over the gradient, and all of it", () => {
    expect(
      drawn(page =>
        drawRectangle(
          page,
          { x: 0, y: 0, width: 10, height: 10 },
          { fill: { linear: ["#f00", "#00f"], angle: 90 }, stroke: "#000", strokeWidth: 4 },
        ),
      ).slice(5),
    ).toEqual(["/Sh1 sh", "Q", "0 0 0 RG", "4 w", "0 0 10 10 re", "S"]);
  });

  it("have gradients in groups and stamps too, which are in the file once", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const stamp = createStamp(pdf, { width: 10, height: 10 });
    const fill = { linear: ["#f00", "#00f"] } as const;
    const box = { x: 0, y: 0, width: 10, height: 10 };

    drawRectangle(stamp, box, { fill });
    drawStamp(page, { stamp, x: 0, y: 0 });
    drawGroup(page, { x: 50, y: 50, opacity: 0.5 }, group => drawRectangle(group, box, { fill }));
    drawRectangle(page, box, { fill: { ...fill, angle: 45 } });
    savePdf(pdf);

    const forms = page.dict.dict("Resources")?.dict("XObject");
    const inForms = ["X1", "X2"].map(name => forms?.stream(name)?.dict.dict("Resources"));
    const shadings = [page.dict.dict("Resources"), ...inForms].map(
      resources => resources?.dict("Shading")?.ref("Sh1")?.num,
    );

    expect(shadings[0]).toBeDefined();
    expect(shadings).toEqual([shadings[0], shadings[0], shadings[0]]);
  });

  it("can have a gradient as their line, which goes over all of it", () => {
    const box = { x: 10, y: 20, width: 30, height: 40 };
    const page = newPage();

    drawRectangle(page, box, { stroke: RED_TO_BLUE, strokeWidth: 4, fill: "#fff" });
    // Not both at once: Chrome drew the line below the area, so that only its outer half was there
    expect(contentOf(page).slice(3, -2)).toEqual([
      ...["1 1 1 rg", "10 20 30 40 re", "f"],
      ...["/Pattern CS", "/P1 SCN", "4 w", "10 20 30 40 re", "S"],
    ]);
    expect(resource(page, "Pattern", "P1")?.number("PatternType")).toBe(2);
    expect(
      endsOf(canvas => drawRectangle(canvas, box, { stroke: RED_TO_BLUE, strokeWidth: 4 })),
    ).toEqual([25, 18, 25, 62]);

    // A line is flat, but not its width
    expect(
      endsOf(canvas =>
        drawLine(
          canvas,
          { from: { x: 5, y: 9 }, to: { x: 25, y: 9 } },
          { stroke: RED_TO_BLUE, strokeWidth: 4 },
        ),
      ),
    ).toEqual([15, 7, 15, 11]);
  });

  it("can have gradients that fade, for their area and for their line", () => {
    const box = { x: 10, y: 20, width: 30, height: 40 };
    const page = newPage();

    drawRectangle(page, box, { fill: FADING, stroke: "#000", opacity: 0.5 });
    expect(contentOf(page).slice(2, -2)).toEqual([
      "q",
      "/GS1 gs",
      ...["q", "10 20 30 40 re", "W", "n", "0 40 -40 0 25 20 cm", "/GS2 gs", "/Sh1 sh", "Q"],
      ...["0 0 0 RG", "10 20 30 40 re", "S"],
    ]);

    // The opacity of the rectangle stays, and in the units of the gradient, the mask is where it is
    const state = resource(page, "ExtGState", "GS2")!;
    const group = state.dict("SMask")?.stream("G");

    expect([...state.keys()]).toEqual(["SMask"]);
    expect(textOf(decodeStream(group!).data)).toBe("/Sh1 sh\n");
    expect(group?.dict.numbers("Matrix")).toEqual([1, 0, 0, 1, 0, 0]);
    expect(
      group?.dict.dict("Resources")?.dict("Shading")?.dict("Sh1")?.dict("Function")?.array("C1"),
    ).toEqual([0]);

    // A line is drawn in the units of the page, and does not let the area fade
    expect(drawn(canvas => drawRectangle(canvas, box, { fill: "#fff", stroke: FADING }))).toEqual([
      ...["1 1 1 rg", "10 20 30 40 re", "f"],
      ...["/GS1 gs", "/Pattern CS", "/P1 SCN", "10 20 30 40 re", "S"],
    ]);
    expect(
      drawn(canvas => drawLine(canvas, { from: AT, to: { x: 9, y: 0 } }, { stroke: FADING }))[0],
    ).toBe("/GS1 gs");
  });

  it("have the gradient of their line where they are", () => {
    const box = { x: 9, y: 9, width: 2, height: 2 };
    const draw = (canvas: Canvas, place: Partial<Point> = {}, rotate = 0) =>
      drawRectangle(canvas, { ...box, ...place }, { stroke: RED_TO_BLUE, strokeWidth: 2, rotate });

    expect(endsOf(draw)).toEqual([10, 8, 10, 12]);
    // Patterns stay where the page has them, whatever moves the drawing (8.7.3.1)
    expect(endsOf(canvas => draw(canvas, { x: 10, y: 10 }, 180))).toEqual([9, 11, 9, 7]);
    expect(
      endsOf(canvas => drawGroup(canvas, { x: 20, y: 30, scale: 2 }, group => draw(group))),
    ).toEqual([40, 46, 40, 54]);
    expect(
      endsOf(canvas =>
        drawGroup(canvas, { x: 20 }, outer => drawGroup(outer, { y: 30 }, group => draw(group))),
      ),
    ).toEqual([30, 38, 30, 42]);
    expect(
      endsOf(canvas =>
        drawPath(canvas, "M9 9 h2 v2 h-2 Z", {
          x: 5,
          scale: 3,
          stroke: RED_TO_BLUE,
          strokeWidth: 2,
        }),
      ),
    ).toEqual([35, 24, 35, 36]);

    // Those that are mixed as a whole start with units of their own, and so do stamps
    const page = newPage();

    drawGroup(page, { x: 20, y: 30, opacity: 0.5 }, group =>
      drawGroup(group, { x: 1 }, inner => draw(inner)),
    );

    const form = page.dict.dict("Resources")?.dict("XObject")?.stream("X1");

    expect(endsIn(form?.dict.dict("Resources"), Matrix.identity)).toEqual([11, 8, 11, 12]);

    const pdf = createPdf();
    const stamp = createStamp(pdf, { width: 50, height: 70 });

    draw(stamp);
    drawStamp(addPage(pdf), { stamp, x: 90, y: 0 });
    expect(endsIn(stamp.dict.dict("Resources"), new Matrix(1, 0, 0, -1, 0, 70))).toEqual([
      10, 8, 10, 12,
    ]);
  });

  it("leave out what has a gradient without colors", () => {
    const errors: string[] = [];
    const pdf = createPdf({ onError: error => errors.push(error.message) });
    const page = addPage(pdf, { size: { width: 200, height: 100 } });
    const box = { x: 0, y: 0, width: 10, height: 10 };
    const none = { linear: [] };

    drawRectangle(page, box, { fill: none });
    drawRectangle(page, box, { fill: none, stroke: "#f00" });
    drawRectangle(page, box, { fill: "#f00", stroke: none });
    // These would not make sense without a color
    drawLine(page, { from: { x: 0, y: 0 }, to: { x: 9, y: 9 } }, { stroke: none });
    drawText(page, { text: "a", x: 0, y: 0 }, { color: none });

    const lines = contentOf(page);

    expect(errors).toHaveLength(5);
    expect(lines.slice(2, 4)).toEqual(["q", "Q"]);
    expect(lines.filter(line => /^([Sf]|.*(rg|RG))$/.test(line))).toEqual([
      "1 0 0 RG",
      "S",
      "1 0 0 rg",
      "f",
      "0 0 0 RG",
      "S",
      "0 0 0 rg",
    ]);
  });

  // The object of the pattern stayed in the document, and it could not be saved anymore
  it("leave no gradient behind if there is an error", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const from = { x: Number.NaN, y: 0 };

    expect(() => drawLine(page, { from, to: { x: 9, y: 9 } }, { stroke: RED_TO_BLUE })).toThrow(
      "A position or a size cannot be",
    );
    expect(() => savePdf(pdf)).not.toThrow();
  });

  it("can be full of a drawing that is repeated", () => {
    const page = newPage();
    const fill = {
      ...{ width: 4, height: 5, x: 1 },
      pattern: (dot: Canvas) => drawEllipse(dot, { x: 2, y: 2, radius: 1 }, { fill: "#f00" }),
    };

    drawRectangle(page, { x: 10, y: 20, width: 30, height: 40 }, { fill, stroke: "#00f" });
    expect(contentOf(page).slice(3, -2)).toEqual([
      ...["/Pattern cs", "/P1 scn", "0 0 1 RG", "10 20 30 40 re", "B"],
    ]);

    const pattern = page.dict.dict("Resources")?.dict("Pattern")?.stream("P1");

    expect(pattern?.dict.number("PatternType")).toBe(1);
    expect(pattern?.dict.numbers("BBox")).toEqual([0, 0, 4, 5]);
    expect([pattern?.dict.number("XStep"), pattern?.dict.number("YStep")]).toEqual([4, 5]);
    // From the corner of the rectangle, with y going down as on the page
    expect(pattern?.dict.numbers("Matrix")).toEqual([1, 0, 0, -1, 11, 80]);
    expect(textOf(pattern?.data ?? new Uint8Array(0))).toContain("1 0 0 rg\n3 2 m");
  });

  // A pattern goes by where the content starts that it is in, and not by what has moved it since (8.7.3.1)
  it("have such a drawing in the right place, wherever they are", () => {
    const fill = { width: 4, height: 5, pattern: () => {} };
    const box = { x: 1, y: 2, width: 30, height: 40 };
    const matrixOf = (dict: PdfDict | undefined): readonly number[] | undefined =>
      dict?.dict("Resources")?.dict("Pattern")?.stream("P1")?.dict.numbers("Matrix");
    const page = newPage();

    drawGroup(page, { x: 10, scale: 2 }, group => drawRectangle(group, box, { fill, rotate: 90 }));
    expect(matrixOf(page.dict)).toEqual([0, -2, -2, 0, 12, 96]);

    const moved = newPage();

    drawPath(moved, "M0 0H1V1Z", { x: 10, y: 20, scale: 3, fill });
    expect(matrixOf(moved.dict)).toEqual([3, 0, 0, -3, 10, 80]);

    const mixed = newPage();

    drawGroup(mixed, { x: 10, opacity: 0.5 }, group => drawRectangle(group, box, { fill }));
    expect(matrixOf(resource(mixed, "XObject", "X1"))).toEqual([1, 0, 0, 1, 1, 2]);

    const stamp = createStamp(createPdf(), { width: 50, height: 50 });

    drawRectangle(stamp, box, { fill });
    expect(matrixOf(stamp.dict)).toEqual([1, 0, 0, -1, 1, 48]);
  });

  it("show all of such a drawing, also if the first one is not on the page", () => {
    const page = newPage();

    drawRectangle(
      page,
      { x: -500, y: 0, width: 600, height: 10 },
      {
        fill: {
          ...{ width: 4, height: 5 },
          pattern: canvas => {
            drawGroup(canvas, { opacity: 0.5 }, () => drawText(canvas, { text: "a", x: 0, y: 0 }));
          },
        },
      },
    );

    const pattern = page.dict.dict("Resources")?.dict("Pattern")?.stream("P1");
    const group = pattern?.dict.dict("Resources")?.dict("XObject")?.stream("X1");

    expect(group?.dict.numbers("BBox")).toEqual([0, 0, 4, 5]);
  });

  it("have gradients in such a drawing that stay in it", () => {
    const page = newPage();

    drawRectangle(
      page,
      { x: 50, y: 50, width: 60, height: 10 },
      {
        fill: {
          ...{ width: 4, height: 6 },
          pattern: canvas =>
            drawRectangle(canvas, { ...AT, width: 4, height: 6 }, { stroke: RED_TO_BLUE }),
        },
      },
    );

    const pattern = page.dict.dict("Resources")?.dict("Pattern")?.stream("P1");

    expect(endsIn(pattern?.dict.dict("Resources"), Matrix.identity)).toEqual([2, -0.5, 2, 6.5]);
  });

  it("leave out a drawing that has no size, and go on", () => {
    const errors: string[] = [];
    const pdf = createPdf({ onError: error => errors.push(error.message) });
    const page = addPage(pdf);
    const box = { ...AT, width: 5, height: 5 };
    const fill = { width: 0, height: 5, pattern: () => errors.push("drawn") };

    drawRectangle(page, box, { fill });
    drawRectangle(page, box, { fill, stroke: "#f00" });

    const lines = contentOf(page);

    expect(errors).toEqual(["A pattern cannot be 0 × 5", "A pattern cannot be 0 × 5"]);
    expect(lines.filter(line => /^([BSf]|.*(scn|RG))$/.test(line))).toEqual(["1 0 0 RG", "S"]);
    expect(() => drawRectangle(newPage(), box, { fill })).toThrow("A pattern cannot be");
  });

  it("do not take links along that are in such a drawing", () => {
    const page = newPage();
    const link = { url: "https://example.com" };

    drawRectangle(
      page,
      { ...AT, width: 50, height: 50 },
      {
        fill: {
          width: 20,
          height: 20,
          pattern: canvas => drawText(canvas, { text: "a", ...AT }, { link }),
        },
      },
    );
    drawGroup(page, { mask: mask => drawText(mask, { text: "a", ...AT }, { link }) }, () => {});
    expect(page.dict.has("Annots")).toBe(false);
  });

  it("turn around their position", () => {
    const [turn] = drawn(page =>
      drawRectangle(page, { x: 10, y: 20, width: 5, height: 5 }, { rotate: 90 }),
    );

    // (10, 20) stays where it is, and what is to the right of it gets below it
    expect(turn).toBe("0 1 -1 0 30 10 cm");
  });

  it("can be seen through, and share the state for it", () => {
    const page = newPage();
    const box = { x: 0, y: 0, width: 1, height: 1 };

    drawRectangle(page, box, { opacity: 0.5 });
    drawRectangle(page, box, { opacity: 0.5 });
    drawRectangle(page, box, { blend: "ColorDodge" });

    const states = contentOf(page).filter(line => line.endsWith("gs"));

    expect(states).toEqual(["/GS1 gs", "/GS1 gs", "/GS2 gs"]);
    expect(resource(page, "ExtGState", "GS1")?.number("ca")).toBe(0.5);
    expect(resource(page, "ExtGState", "GS2")?.name("BM")).toBe("ColorDodge");
  });

  it("leave nothing behind if there is an error", () => {
    const page = newPage();

    expect(() => drawPath(page, "M0 0 L5", {})).toThrow("This is not a valid SVG path");
    expect(() => drawRectangle(page, { x: 0, y: 0, width: 1, height: 1 }, { opacity: 2 })).toThrow(
      "opacity",
    );
    // @ts-expect-error It needs both, or a radius
    expect(() => drawEllipse(page, { x: 0, y: 0, radiusX: 1 })).toThrow("radius");
    expect(() =>
      drawEllipse(page, { x: 0, y: 0, radius: 1 }, { fill: { radial: ["#f00"] } }),
    ).toThrow("two colors");
    expect(() =>
      drawPath(page, "M0 0 L5", { fill: { linear: ["#f00", "#00f"], angle: 90 } }),
    ).toThrow("This is not a valid SVG path");
    expect(() =>
      drawPath(page, "M0 0 H5 V5", { fill: { linear: ["#f00", "#00f"], angle: Number.NaN } }),
    ).toThrow("A position or a size cannot be");
    expect(() => drawPath(page, "M0 0H1V1", { stroke: "#000", miterLimit: 0 })).toThrow("miter");
    expect(() =>
      drawLine(page, { from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }, { dash: [0, 0] }),
    ).toThrow("a list of lengths");
    expect(contentOf(page)).toEqual([]);
  });

  // The page got empty content for a drawing that was left out. In a signed document, this was a change after the signature
  it("leave the page as it was if there is an error, and draw on it later", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          1: "<</Type/Catalog/Pages 2 0 R>>",
          2: "<</Type/Pages/Count 1/Kids[3 0 R]/MediaBox[0 0 100 100]/Resources<</Font<</F1 5 0 R>>>>>>",
          3: "<</Type/Page/Parent 2 0 R/Contents 4 0 R>>",
          4: streamSource("/F1 9 Tf"),
          5: "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
        },
      }),
    );
    const [page] = pdf.pages;
    const before = String(page.dict.raw("Contents"));
    const refuse = () =>
      expect(() =>
        drawRectangle(page, { x: 1, y: 1, width: Number.NaN, height: 1 }, { opacity: 0.5 }),
      ).toThrow("NaN");

    refuse();
    updatePage(page, { rotation: 90 });
    refuse();
    pdf.context.settle();
    expect(page.dict.has("Resources")).toBe(false);
    expect(String(page.dict.raw("Contents"))).toBe(before);

    refuse();
    drawRectangle(page, { x: 1, y: 1, width: 1, height: 1 });
    expect(contentOf(page)).toContain("1 1 1 1 re");
    expect(contentOf(page)).toContain("/F1 9 Tf");
    expect(resource(page, "Font", "F1")?.name("BaseFont")).toBe("Helvetica");
  });

  it("do not undo what somebody else has changed in the page", () => {
    const page = newPage();

    expect(() => drawPath(page, "M0 0 L5", {})).toThrow("This is not a valid SVG path");
    page.dict.dict("Resources")!.set("Font", new PdfDict({ Mine: new PdfDict() }));
    page.context.settle();
    expect(resource(page, "Font", "Mine")).toBeDefined();
  });
});

describe("Text on a page", () => {
  it("starts at the top, or stands on a line", () => {
    const place = (baseline: boolean) =>
      drawn(page => drawText(page, { text: "Hi", x: 10, y: 20 }, { fontSize: 10, baseline })).find(
        line => line.endsWith("Tm"),
      );

    expect(place(true)).toBe("1 0 0 -1 10 20 Tm");
    expect(Number(place(false)?.split(" ")[5])).toBeGreaterThan(25);
  });

  it("changes only what differs", () => {
    const lines = drawn(page =>
      drawText(
        page,
        {
          text: ["one ", { text: "two", color: "#f00" }, { text: "three", fontSize: 6, rise: 2 }],
          x: 0,
          y: 0,
        },
        { fontSize: 10, baseline: true },
      ),
    );

    expect(lines).toEqual([
      "BT",
      "0 0 0 rg",
      "1 0 0 -1 0 0 Tm",
      "/F1 10 Tf",
      "(one ) Tj",
      "1 0 0 rg",
      "1 0 0 -1 19.46 0 Tm",
      "(two) Tj",
      "0 0 0 rg",
      "1 0 0 -1 35.02 0 Tm",
      "/F1 6 Tf",
      "2 Ts",
      "(three) Tj",
      "ET",
    ]);
  });

  // The outline is a text object of its own, and the rise stayed for it and everything after it
  it("raises only the letters that have a rise", () => {
    const outline = { stroke: "#f00" } as const;
    const lines = drawn(page =>
      drawText(
        page,
        { text: ["a", { text: "2", rise: 4 }, { text: "b", outline }, "c"], x: 0, y: 0 },
        { fontSize: 10, baseline: true },
      ),
    );

    expect(lines.filter(line => /(Ts|Tj|BT|ET)$/.test(line))).toEqual([
      ...["BT", "(a) Tj", "4 Ts", "(2) Tj", "0 Ts", "ET"],
      ...["BT", "(b) Tj", "ET", "BT", "(c) Tj", "ET"],
    ]);
  });

  it("moves glyphs that are not where the font has them", () => {
    const lines = drawn(page =>
      drawText(page, { text: "a b c", x: 0, y: 0 }, { fontSize: 10, width: 40, letterSpacing: 1 }),
    );

    // 1 point is a tenth of the size. Numbers move to the left
    expect(lines.find(line => line.endsWith("TJ"))).toBe("[(a)-100( )-100(b)-100( )-100(c)] TJ");
  });

  it("does not let errors of rounding add up", () => {
    const plugins = [
      {
        name: "wide",
        createShaper: () => ({
          shape: (text: string) =>
            Array.from(text, char => ({ glyph: 1, text: char, advance: 500.4 })),
        }),
      },
    ];
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 500 },
        { name: "a", chars: "a", width: 500 },
      ]),
    );
    const page = addPage(createPdf({ plugins }));

    drawText(page, { text: "a".repeat(10), x: 0, y: 0 }, { font });

    // Each glyph is moved by 0.4, which makes 4 in the end
    const shown = contentOf(page).find(line => line.endsWith("TJ")) ?? "";
    const moved = [...shown.matchAll(/>(-?\d+)/g)].map(match => Number(match[1]));

    expect(moved).toEqual([-1, -1, -1, -1]);
  });

  it("says once what several glyphs stand for", () => {
    const plugins = [
      {
        name: "parts",
        createShaper: () => ({
          shape: (text: string) => [
            { glyph: 1, text, advance: 500 },
            { glyph: 1, text: "", advance: 0, x: -100, y: 200 },
          ],
        }),
      },
    ];
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 0 },
        { name: "a", chars: "a", width: 500 },
      ]),
    );
    const page = addPage(createPdf({ plugins }));

    drawText(page, { text: "aa", x: 0, y: 0 }, { font, fontSize: 10 });

    const lines = contentOf(page);

    expect(lines.slice(lines.findIndex(line => line.endsWith("Tm")) + 1, -3)).toEqual([
      "/Span <</ActualText(aa)>> BDC",
      "/F1 10 Tf",
      "<0001> Tj",
      "2 Ts",
      "[100<0002>] TJ",
      "EMC",
    ]);
  });

  // Chrome sorted the signs by their position, and gave them to the next word when copying
  it("says what a word is if its signs are moved", () => {
    const plugins = [
      {
        name: "raised",
        createShaper: () => ({
          shape: (text: string) =>
            Array.from(text, char => ({
              glyph: 1,
              text: char,
              advance: 500,
              ...(char === "b" && { y: 100 }),
            })),
        }),
      },
    ];
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 0 },
        { name: "a", chars: "ab ", width: 500 },
      ]),
    );
    const page = addPage(createPdf({ plugins }));

    drawText(page, { text: "aa ab aa", x: 0, y: 0 }, { font });

    expect(contentOf(page).filter(line => line.includes("Span"))).toEqual([
      "/Span <</ActualText(ab )>> BDC",
    ]);
  });

  // Other programs turned a text around that was already in the right order
  it("leaves it to other programs to find the order of text from right to left", () => {
    const plugins = [
      {
        name: "raised",
        createShaper: () => ({
          shape: (text: string) =>
            Array.from(text, char => ({ glyph: 1, text: char, advance: 500, y: 100 })).reverse(),
        }),
      },
    ];
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 0 },
        { name: "a", chars: "אב", width: 500 },
      ]),
    );
    const page = addPage(createPdf({ plugins }));

    drawText(page, { text: "אב", x: 0, y: 0 }, { font });
    expect(contentOf(page).filter(line => line.includes("Span"))).toEqual([]);
    expect(textIn(page)).toBe("בא");
  });

  // Behind the next letter, some programs read it in the wrong place, and others a space there
  it("puts characters without a look over both letters next to them", () => {
    const plugins = [
      {
        name: "hidden",
        createShaper: () => ({
          shape: (text: string) =>
            Array.from(text, char =>
              char === "\u200c"
                ? { glyph: 2, text: char, advance: 0 }
                : { glyph: 1, text: char, advance: 500 },
            ).reverse(),
        }),
      },
    ];
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 0 },
        { name: "a", chars: "אב", width: 500 },
        { name: "space", chars: " ", width: 200 },
      ]),
    );
    const page = addPage(createPdf({ plugins }));

    drawText(page, { text: "א\u200cב", x: 0, y: 0 }, { font });
    expect(contentOf(page).filter(line => line.endsWith("TJ"))).toEqual([
      "[<0001>100<0002>100<0003>] TJ",
    ]);
  });

  it("has lines below it and through it", () => {
    const lines = drawn(page =>
      drawText(
        page,
        { text: "Hi", x: 0, y: 0 },
        { fontSize: 10, baseline: true, underline: true, strikethrough: true },
      ),
    );

    expect(lines.filter(line => line.endsWith("re"))).toEqual([
      "0 1 9.44 0.6 re",
      "0 -2.8 9.44 0.6 re",
    ]);
  });

  it("can have a line around its letters, alone or with their color", () => {
    const outline = { stroke: "#00f", strokeWidth: 2, join: "round" } as const;
    const lines = drawn(page =>
      drawText(
        page,
        { text: ["a", { text: "b", outline }, { text: "c", outline: { hollow: true } }], ...AT },
        { fontSize: 10, color: "#f00" },
      ),
    ).filter(line => !/(?:Tf|Tm)$/.test(line));

    expect(lines).toEqual([
      ...["BT", "1 0 0 rg", "(a) Tj", "ET"],
      ...["q", "0 0 1 RG", "2 w", "1 j", "2 Tr", "BT", "1 0 0 rg", "(b) Tj", "ET", "Q"],
      ...["q", "0 0 0 RG", "1 Tr", "BT", "1 0 0 rg", "(c) Tj", "ET", "Q"],
    ]);
    expect(() =>
      drawText(newPage(), { text: "a", ...AT }, { outline: { strokeWidth: -1 } }),
    ).toThrow("strokeWidth");
  });

  it("can have a gradient as the line around its letters", () => {
    const place = { x: 10, y: 20 };
    const outline = { stroke: RED_TO_BLUE, strokeWidth: 4, hollow: true };
    const [x, top, , bottom] = endsOf(canvas =>
      drawText(canvas, { text: "a", ...place }, { fontSize: 10, outline }),
    );
    const [, first, , last] = endsOf(canvas =>
      drawText(canvas, { text: "a", ...place }, { fontSize: 10, color: RED_TO_BLUE }),
    );

    // Half of the line is around the letters
    expect(x).toBeGreaterThan(10);
    expect([first - top, bottom - last]).toEqual([2, 2]);

    // Parts that have it for themselves do not share it, as with colors
    const page = newPage();

    drawText(
      page,
      { text: [{ text: "a", outline }, "b", { text: "c", outline }], ...place },
      { fontSize: 10 },
    );
    expect(page.dict.dict("Resources")?.dict("Pattern")?.size).toBe(2);
  });

  it("can have letters that fade, which are still text", () => {
    const page = newPage();

    drawText(
      page,
      {
        text: ["ab", { text: "cd", color: FADING }, { text: "ef", underline: true }],
        x: 10,
        y: 20,
      },
      { fontSize: 10 },
    );

    const lines = contentOf(page).slice(3, -2);

    // Chrome let each of them fade twice without a group around them
    expect(lines.filter(line => !/(?:Tf|Tm|rg|re|f)$/.test(line))).toEqual([
      ...["BT", "(ab) Tj", "ET"],
      ...["q", "/GS1 gs", "/X1 Do", "Q"],
      ...["BT", "(ef) Tj", "ET"],
    ]);

    const group = page.dict.dict("Resources")?.dict("XObject")?.stream("X1");

    expect(textOf(decodeStream(group!).data)).toContain("(cd) Tj");
    expect(group?.dict.numbers("BBox")).toEqual([0, 0, 200, 100]);
    // From the top of the letters on, as high as they are, and around their middle
    expect(
      resource(page, "ExtGState", "GS1")?.dict("SMask")?.stream("G")?.dict.numbers("Matrix"),
    ).toEqual([0, 9.25, -9.25, 0, 26.4, 21.125]);
    expect(extractText(page).text).toBe("abcdef");
  });

  it("can have letters that fade in a turned group, and in a stamp", () => {
    const pdf = createPdf();
    const page = addPage(pdf, { size: { width: 100, height: 100 } });
    const stamp = createStamp(pdf, { width: 40, height: 20 });

    drawText(stamp, { text: "ab", ...AT }, { color: FADING });
    drawStamp(page, { stamp, x: 0, y: 50 });
    drawGroup(page, { x: 50, y: 10, rotate: 90 }, group =>
      drawText(group, { text: "cd", ...AT }, { color: FADING }),
    );
    savePdf(pdf);

    const boxes = [stamp.dict, page.dict].map(dict =>
      dict
        .dict("Resources")
        ?.dict("XObject")
        ?.stream(dict === page.dict ? "X2" : "X1")
        ?.dict.numbers("BBox"),
    );

    // All that can be seen: of the stamp, and of the page as the group has it
    expect(boxes).toEqual([
      [0, 0, 40, 20],
      [-10, -50, 90, 50],
    ]);
    expect(
      extractText(page)
        .lines.map(({ text }) => text)
        .sort(),
    ).toEqual(["ab", "cd"]);
  });

  // A mask would be for both, and drawing them one after the other would double the text
  it("can fade alone, without the line around its letters", () => {
    const page = newPage();
    const outline = { stroke: "#000" } as const;

    drawText(page, { text: "a", x: 10, y: 20 }, { fontSize: 10, color: FADING, outline });

    const pattern = page.dict.dict("Resources")?.dict("Pattern")?.stream("P1");

    expect(contentOf(page).filter(line => /(?:Tr|gs|CS|cs|Do)$/.test(line))).toEqual([
      "2 Tr",
      "/Pattern cs",
    ]);
    expect(pattern?.dict.numbers("BBox")).toEqual([0, 0, 200, 100]);
    expect(textOf(decodeStream(pattern!).data)).toMatch(/ cm\n\/GS1 gs\n\/Sh1 sh\n$/);

    // Alone, the line has a mask like letters without one
    expect(
      drawn(canvas =>
        drawText(canvas, { text: "a", ...AT }, { outline: { stroke: FADING, hollow: true } }),
      ),
    ).toEqual(["q", "/GS1 gs", "/X1 Do", "Q"]);
  });

  // Chrome drew the line below the letters otherwise, so that only its outer half was there
  it("has a pattern as its color if the line around it has one", () => {
    const page = newPage();

    drawText(page, { text: "a", ...AT }, { color: "#f00", outline: { stroke: RED_TO_BLUE } });
    expect(contentOf(page)).toContain("/Pattern cs");

    const colors = ["P1", "P2"].map(name =>
      resource(page, "Pattern", name)?.dict("Shading")?.dict("Function"),
    );
    const plain = colors.find(made => made?.array("C1")?.join() === "1,0,0");

    expect(plain?.array("C0")).toEqual([1, 0, 0]);
  });

  it("has no line below the space where it goes on in the next line", () => {
    const boxes = (options: object) =>
      drawn(page =>
        drawText(
          page,
          { text: "aa bb  ", x: 0, y: 0 },
          { fontSize: 10, underline: true, ...options },
        ),
      )
        .filter(line => line.endsWith("re"))
        .map(line => Number(line.split(" ")[2]));

    // Each "a" and "b" is 5.56 wide, and a space 2.78. It was below the space, and stood out
    expect(boxes({ width: 15 })).toEqual([11.12, 16.68]);
    // Spaces that somebody wants to have a line, such as in a form to print, still have one
    expect(boxes({})).toEqual([30.58]);
  });

  describe("with a gradient", () => {
    // All letters of Courier are 0.6 wide
    const at = { x: 10, y: 20 };
    const style = { font: "Courier", fontSize: 10 } as const;
    const color: Gradient = { linear: ["#f00", "#00f"], angle: 90 };

    /** From where to where each gradient of a page goes, from left to right */
    function widthsOf(draw: (page: PdfPage) => void, page = newPage()): number[][] {
      draw(page);

      const patterns = page.dict.dict("Resources")?.dict("Pattern");

      return Array.from(patterns?.keys() ?? [], name => {
        const matrix = Matrix.from(patterns?.dict(name)?.numbers("Matrix"));

        return [0, 1].map(x => Math.round((matrix?.apply({ x, y: 0 }).x ?? 0) * 1000) / 1000);
      });
    }

    it("has it over all of its lines", () => {
      expect(
        widthsOf(page => drawText(page, { text: "ab\nabcd", ...at }, { ...style, color })),
      ).toEqual([[10, 34]]);
      expect(
        widthsOf(page =>
          drawText(page, { text: "ab\nabcd", ...at }, { ...style, color, align: "right" }),
        ),
      ).toEqual([[-14, 10]]);
      // Also over parts that only look different otherwise
      expect(
        widthsOf(page =>
          drawText(
            page,
            {
              text: ["ab", { text: "cd", font: "Courier-Bold", underline: true }],
              ...at,
            },
            { ...style, color },
          ),
        ),
      ).toEqual([[10, 34]]);
    });

    it("has all of it in each part that asks for it", () => {
      const part = { text: "bb", color };

      expect(
        widthsOf(page => drawText(page, { text: ["a ", part, " ", part], ...at }, { ...style })),
      ).toEqual([
        [22, 34],
        [40, 52],
      ]);

      const link = { url: "https://example.com" };
      const links = [{ text: "ab", link }, " ", { text: "cd", link }];

      expect(
        widthsOf(page =>
          drawText(page, { text: links, ...at }, { ...style, linkStyle: { color } }),
        ),
      ).toEqual([
        [10, 22],
        [28, 40],
      ]);
    });

    it("has it over all of the text also if parts have tags of their own", () => {
      const page = addPage(createPdf({ tagged: true }));
      const link = { url: "https://example.com" };

      expect(
        widthsOf(
          () =>
            drawText(
              page,
              { text: ["ab", { text: "cd", link }, "ef"], ...at },
              { ...style, color, linkStyle: false },
            ),
          page,
        ),
      ).toEqual([[10, 46]]);
    });

    it("has it from the top of its letters to their bottom", () => {
      const page = newPage();
      const { ascent, descent } = getStandardFont("Courier").metrics;
      const layout = drawText(
        page,
        {
          text: [
            { text: "a", fontSize: 40 },
            { text: "b", color: RED_TO_BLUE, rise: 3 },
          ],
          ...at,
        },
        { ...style },
      );
      // And not from where the line starts, which is much higher
      const bottom = 20 + layout.lines[0].baseline - 3;
      const ends = endsIn(page.dict.dict("Resources"), new Matrix(1, 0, 0, -1, 0, 100));

      expect(ends[1]).toBeCloseTo(bottom - ascent / 100);
      expect(ends[3]).toBeCloseTo(bottom - descent / 100);
    });

    it("has it in its lines too, and other colors after it", () => {
      const lines = drawn(page =>
        drawText(
          page,
          { text: [{ text: "ab", color, underline: true }, "c"], ...at },
          { ...style },
        ),
      );

      expect(lines.filter(line => /(cs|scn|rg|Tj|^f)$/.test(line))).toEqual([
        "/Pattern cs",
        "/P1 scn",
        "(ab) Tj",
        "0 0 0 rg",
        "(c) Tj",
        "/Pattern cs",
        "/P1 scn",
        "f",
      ]);
    });
  });

  it("can be measured before it is drawn", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const layout = layoutText(pdf, "some text", { width: 30 });

    expect(layout.lines).toHaveLength(2);
    expect(drawText(page, { layout, x: 0, y: 0 })).toBe(layout);
    expect(textIn(page)).toBe("some text");
    // For those who only have something to draw on
    expect(layoutText(page, "some text", { width: 30 })).toEqual(layout);
  });
});

describe("Images on a page", () => {
  const place = (options: object): string[] =>
    drawn(page => drawImage(page, { image: IMAGE, x: 10, y: 20 }, options));

  it("have a point for each pixel without a size", () => {
    expect(place({})).toEqual(["30 0 0 -20 10 40 cm", "/X1 Do"]);
  });

  it("keep their proportions", () => {
    expect(place({ width: 60 })[0]).toBe("60 0 0 -40 10 60 cm");
    expect(place({ height: 10 })[0]).toBe("15 0 0 -10 10 30 cm");
    // In the middle of the space
    expect(place({ width: 30, height: 40 })[0]).toBe("30 0 0 -20 10 50 cm");
    expect(place({ width: 60, height: 20 })[0]).toBe("30 0 0 -20 25 40 cm");
  });

  it("can fill all the space", () => {
    expect(place({ width: 30, height: 40, fit: "stretch" })[0]).toBe("30 0 0 -40 10 60 cm");
    expect(place({ width: 30, height: 40, fit: "cover" })).toEqual([
      "10 20 30 40 re",
      "W",
      "n",
      "60 0 0 -40 -5 60 cm",
      "/X1 Do",
    ]);
  });

  it("tell where they are", () => {
    const page = newPage();

    expect(drawImage(page, { image: IMAGE, x: 0, y: 0 }, { width: 60, height: 20 })).toEqual({
      x: 15,
      y: 0,
      width: 30,
      height: 20,
    });
  });
});

describe("Groups", () => {
  it("move, turn and scale what is in them", () => {
    const lines = drawn(page =>
      drawGroup(
        page,
        { x: 100, y: 50, scale: 2, rotate: 90, transform: Matrix.translate(1, 0) },
        () => drawRectangle(page, { x: 0, y: 0, width: 1, height: 1 }),
      ),
    );

    expect(lines[0]).toBe("0 2 -2 0 100 52 cm");
    expect(lines[1]).toBe("q");
  });

  it("cut off what is outside", () => {
    expect(
      drawn(page => drawGroup(page, { clip: { x: 1, y: 2, width: 3, height: 4 } }, () => {})),
    ).toEqual(["1 2 3 4 re", "W", "n"]);
    expect(drawn(page => drawGroup(page, { clip: "M0 0H5V5Z" }, () => {})).at(-3)).toBe("h");
    expect(
      drawn(page => drawGroup(page, { clip: "M0 0H5V5Z", clipRule: "evenodd" }, () => {})).at(-2),
    ).toBe("W*");
  });

  it("show what their mask shows", () => {
    const page = newPage();
    const box = { ...AT, width: 20, height: 20 };

    drawGroup(
      page,
      {
        ...{ x: 10, opacity: 0.5 },
        mask: mask => {
          drawRectangle(mask, box, { fill: "#fff" });
          drawText(mask, { text: "M", ...AT });
        },
      },
      group => drawRectangle(group, box),
    );
    drawRectangle(page, box, { opacity: 0.5 });

    const resources = page.dict.dict("Resources");
    const state = resources?.dict("ExtGState")?.dict("GS1");
    const mask = state?.dict("SMask")?.stream("G");

    expect(contentOf(page).slice(3, 6)).toEqual(["1 0 0 1 10 0 cm", "/GS1 gs", "/X1 Do"]);
    expect(state?.number("ca")).toBe(0.5);
    expect(state?.dict("SMask")?.name("S")).toBe("Luminosity");
    expect(textOf(mask?.data ?? new Uint8Array(0))).toContain("1 1 1 rg\n0 0 20 20 re\nf");
    expect(mask?.dict.dict("Group")?.name("CS")).toBe("DeviceRGB");
    expect(mask?.dict.numbers("BBox")).toEqual([-10, 0, 190, 100]);
    expect(mask?.dict.dict("Resources")?.dict("Font")?.size).toBe(1);
    // The next one has the same opacity, but not the mask
    expect(resources?.dict("ExtGState")?.dict("GS2")?.has("SMask")).toBe(false);
  });

  it("are mixed as a whole", () => {
    const page = newPage();

    drawGroup(page, { opacity: 0.5, x: 10 }, group => {
      drawRectangle(group, { x: 0, y: 0, width: 1, height: 1 });
      drawText(group, { text: "in here", x: 0, y: 0 });
    });

    const form = page.dict.dict("Resources")?.dict("XObject")?.stream("X1");

    expect(contentOf(page).slice(3, 6)).toEqual(["1 0 0 1 10 0 cm", "/GS1 gs", "/X1 Do"]);
    expect(form?.dict.dict("Group")?.name("S")).toBe("Transparency");
    // All of the page, seen from the group
    expect(form?.dict.numbers("BBox")).toEqual([-10, 0, 190, 100]);
    expect(form?.dict.dict("Resources")?.dict("Font")?.size).toBe(1);
    expect(form?.dict.dict("Group")?.has("I")).toBe(false);
  });

  it("can be mixed without what is behind them", () => {
    const page = newPage();

    drawGroup(page, { isolate: true }, group => {
      drawRectangle(group, { ...AT, width: 1, height: 1 }, { blend: "Multiply" });
    });

    const form = page.dict.dict("Resources")?.dict("XObject")?.stream("X1");

    expect(contentOf(page).slice(3, 4)).toEqual(["/X1 Do"]);
    expect(form?.dict.dict("Group")?.get("I")).toBe(true);
  });

  it("belong to a layer", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const layer = addLayer(pdf, "Notes");

    drawGroup(page, { layer }, () => drawText(page, { text: "note", x: 0, y: 0 }));

    const lines = contentOf(page);

    expect(lines[2]).toBe("/OC /L1 BDC");
    expect(lines.at(-2)).toBe("EMC");
    expect(() => drawGroup(page, { layer: addLayer(createPdf(), "Other") }, () => {})).toThrow(
      "another document",
    );
  });

  it("leave nothing on the page after an error, and what comes next is as without them", () => {
    /** The page with a text, after a group that fails */
    const pageAfter = (pdf: PdfDocument, fail?: DrawGroupOptions): PdfPage => {
      const page = addPage(pdf);

      if (fail) {
        expect(() =>
          drawGroup(page, fail, () => {
            drawText(page, {
              text: ["before ", { text: "link", link: { url: "https://a.b" } }],
              x: 5,
              y: 5,
            });
            throw new Error("mine");
          }),
        ).toThrow("mine");
      }

      drawText(page, { text: "after", x: 5, y: 5 });

      return page;
    };
    const withoutNumbers = (page: PdfPage) =>
      contentOf(page).map(line => line.replace(/MCID \d+/, "MCID"));

    // What came before the error stayed, with its tags, and with the link on the page
    for (const fail of [{ x: 1 }, { x: 1, opacity: 0.5 }]) {
      const pdf = createPdf({ tagged: true });
      const page = pageAfter(pdf, fail);

      expect(withoutNumbers(page)).toEqual(withoutNumbers(pageAfter(createPdf({ tagged: true }))));
      expect(getAnnotations(page)).toEqual([]);
      expect(textOf(savePdf(pdf, { objectStreams: false }))).not.toMatch(/a\.b|MCID 0/);
    }
  });
});

describe("Stamps", () => {
  it("are in the file only once", () => {
    const pdf = createPdf();
    const stamp = createStamp(pdf, { width: 100, height: 50 });

    drawText(stamp, { text: "Paid", x: 0, y: 0 });

    for (let i = 0; i < 3; i++) {
      drawStamp(addPage(pdf, { size: "a4" }), { stamp, x: 10, y: 20 }, { width: 200 });
    }

    const saved = loadPdf(savePdf(pdf));
    const refs = saved.pages.map(page => page.dict.dict("Resources")?.dict("XObject")?.raw("X1"));

    expect(new Set(refs).size).toBe(1);
    // Twice as large, and with y going up inside
    expect(contentOf(saved.pages[0])[3]).toBe("2 0 0 -2 10 120 cm");
  });

  // No viewer could show it, and flattening or redacting it had no end
  it("cannot contain themselves", () => {
    const told: string[] = [];
    const pdf = createPdf({ onError: ({ message }) => told.push(message) });
    const [a, b] = [0, 1].map(() => createStamp(pdf, { width: 100, height: 50 }));
    const drawIn = (canvas: PdfStamp, stamp: PdfStamp) => drawStamp(canvas, { stamp, x: 0, y: 0 });

    drawIn(b, a);
    expect(told).toEqual([]);
    drawIn(a, a);
    drawIn(a, b);
    expect(told).toEqual([...Array.from({ length: 2 }, () => "A stamp cannot contain itself")]);
    expect(a.ref.value instanceof PdfStream && textOf(a.ref.value.data)).not.toContain("Do");
  });

  it("can be drawn on after they were used", () => {
    const pdf = createPdf();
    const stamp = createStamp(pdf, { width: 100, height: 50 });

    drawStamp(addPage(pdf), { stamp, x: 0, y: 0 });
    drawRectangle(stamp, { x: 0, y: 0, width: 9, height: 9 });
    pdf.objects.numbers();

    expect(
      textOf(stamp.ref.value instanceof PdfStream ? stamp.ref.value.data : bytesOf("")),
    ).toContain("0 0 9 9 re");
  });

  it("can be drawn on after the document was saved, which packs them", () => {
    const pdf = createPdf();
    const page = addPage(pdf);
    const stamp = createStamp(pdf, { width: 100, height: 50 });

    drawStamp(page, { stamp, x: 0, y: 0 });
    drawText(
      stamp,
      { text: "The same words, the same words, the same words", x: 0, y: 0 },
      { fontSize: 4 },
    );
    savePdf(pdf);
    drawText(stamp, { text: "and more", x: 0, y: 20 }, { fontSize: 4 });

    expect(extractText(loadPdf(savePdf(pdf)).pages[0]).text).toBe(
      "The same words, the same words, the same words\nand more",
    );
  });

  it("stay in their document", () => {
    const stamp = createStamp(createPdf(), { width: 1, height: 1 });

    expect(() => drawStamp(newPage(), { stamp, x: 0, y: 0 })).toThrow("another document");
  });
});

describe("Pages that have content", () => {
  const load = (content: string, more = ""): PdfPage =>
    loadPdf(
      makePdf({
        objects: {
          1: "<</Type/Catalog/Pages 2 0 R>>",
          2: "<</Type/Pages/Kids[3 0 R 5 0 R]/Count 2/Resources 6 0 R/MediaBox[0 0 200 100]>>",
          3: `<</Type/Page/Parent 2 0 R/Contents 4 0 R${more}>>`,
          4: streamSource(content),
          5: "<</Type/Page/Parent 2 0 R/Contents 4 0 R>>",
          6: "<</Font 7 0 R>>",
          7: "<</F1<</Type/Font/Subtype/Type1/BaseFont/Courier>>>>",
        },
      }),
    ).pages[0];
  const mark = (canvas: Canvas) => drawRectangle(canvas, { x: 1, y: 2, width: 3, height: 4 });
  const MARK = ["q", "1 0 0 -1 0 100 cm", "q", "0 0 0 rg", "1 2 3 4 re", "f", "Q", "Q"];

  // Content often leaves other coordinates behind
  it("keep it to themselves", () => {
    const page = load("2 0 0 2 0 0 cm");

    mark(page);
    expect(contentOf(page)).toEqual(["q", "2 0 0 2 0 0 cm", "Q", ...MARK]);
  });

  it("can be drawn on from behind", () => {
    const page = load("(old) Tj");

    mark(page.background);
    expect(contentOf(page)).toEqual([...MARK, "q", "(old) Tj", "Q"]);
  });

  it("do not have to close what they open", () => {
    const page = load("/OC /X BDC q BT 1 0 0 1 0 0 cm");

    mark(page);
    expect(contentOf(page).slice(2)).toEqual(["ET", "Q", "EMC", "Q", ...MARK]);
  });

  it("can close more than they open", () => {
    const page = load("Q Q 0 g");

    mark(page);
    expect(contentOf(page).slice(0, 5)).toEqual(["q", "q", "q", "Q Q 0 g", "Q"]);
  });

  it("do not change what other pages share", () => {
    const page = load("BT /F1 9 Tf (x) Tj ET");
    const shared = page.entry.inherited.dict("Resources");

    drawText(page, { text: "new", x: 0, y: 0 });

    expect(page.dict.dict("Resources")?.dict("Font")?.keys()).toEqual(["F1", "F2"]);
    expect(shared?.dict("Font")?.keys()).toEqual(["F1"]);
  });

  // The new font took the name, and the old text was shown with it
  it("can use names that they do not explain", () => {
    const page = load("BT /F2 9 Tf (x) Tj ET");

    drawText(page, { text: "new", x: 0, y: 0 });
    expect(page.dict.dict("Resources")?.dict("Font")?.keys()).toEqual(["F1", "F3"]);
  });

  it("can be turned and cropped", () => {
    const page = load("", "/Rotate 90/CropBox[10 20 110 80]");

    expect([page.width, page.height]).toEqual([60, 100]);
    mark(page);
    updatePage(page, { rotation: 0 });
    mark(page);

    const places = contentOf(page).filter(line => line.endsWith("cm"));

    expect(places).toEqual(["0 1 1 0 10 20 cm", "1 0 0 -1 10 80 cm"]);
  });

  it("can be drawn on again after saving", () => {
    const page = newPage();
    const pdf = createPdf();
    const [copy] = addPagesFrom(pdf, createPdf()).pages;

    expect(copy).toBeUndefined();
    drawText(page, { text: "one", x: 0, y: 0 });
    page.context.settle();
    drawText(page, { text: "two", x: 0, y: 0 });
    expect(textIn(page)).toBe("onetwo");
  });
});

describe("Drawing pages", () => {
  it("puts a page of another document on a page", () => {
    const source = createPdf();
    const target = createPdf();
    const page = addPage(source, { size: { width: 100, height: 200 }, rotation: 90 });

    drawText(page, { text: "source", x: 0, y: 0 });

    const sheet = addPage(target, { size: { width: 100, height: 100 } });

    // It is 200 wide as shown
    expect(drawPage(sheet, { page, x: 0, y: 0 }, { width: 100 })).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 50,
    });
    drawPage(sheet, { page, x: 0, y: 50 }, { width: 100 });

    const saved = loadPdf(savePdf(target)).pages[0];
    const objects = saved.dict.dict("Resources")?.dict("XObject");

    expect(objects?.size).toBe(1);
    expect(objects?.stream("X1")?.dict.numbers("BBox")).toEqual([0, 0, 100, 200]);
    expect(objects?.stream("X1")?.dict.dict("Resources")?.dict("Font")?.size).toBe(1);
    expect(contentOf(saved)[3]).toBe("0 0.5 0.5 0 0 0 cm");
  });

  // Nobody heard that a form was drawn without what people had filled in
  it("tells once that form fields and comments do not come along", () => {
    const told: string[] = [];
    const source = createPdf();
    const page = addPage(source);
    const pdf = createPdf({ onWarning: ({ message }) => told.push(message) });
    const sheet = addPage(pdf);
    const AT = { x: 10, y: 10, width: 50, height: 20 };
    const draw = () => drawPage(sheet, { page, x: 0, y: 0 });

    addLink(page, { area: AT, target: { url: "https://example.com" } });
    addSignatureField(source, { name: "nobody sees it", page });
    updateAnnotation(addNote(page, { x: 0, y: 0, contents: "Hidden" }), { visible: false });
    draw();
    draw();
    // Its area is there, and nobody would find out why a click does nothing
    expect(told.splice(0)).toEqual([
      "drawPage() draws a page without its links, so nothing happens when somebody clicks on them. To add them again, use addLink()",
    ]);

    const again = addPage(source);

    addTextField(source, { name: "city", page: again, ...AT }, { value: "Rome" });
    drawPage(sheet, { page: again, x: 0, y: 0 });
    drawPage(sheet, { page: again, x: 0, y: 0 });
    expect(told).toEqual([
      "drawPage() draws a page without its form fields and comments. To draw them too, call flattenPdf() first. It turns them into page content, except for attached files",
    ]);

    flattenPdf(source);
    drawPage(sheet, { page: again, x: 0, y: 0 });
    expect(told).toHaveLength(1);
    expect(extractText(loadPdf(savePdf(pdf)).pages[0]).text).toBe("Rome");
  });

  // The first drawing was used again, so the second one showed what had been cropped since then
  it("shows what is left of a page if it was cropped since the last time", () => {
    for (const isOther of [false, true]) {
      const source = createPdf();
      const page = addPage(source, { size: { width: 200, height: 100 } });
      const pdf = isOther ? createPdf() : source;
      const boxOf = (): number[] | undefined => {
        const sheet = addPage(pdf);

        drawPage(sheet, { page, x: 0, y: 0 });
        sheet.context.settle();

        const [name] = sheet.dict.dict("Resources")!.dict("XObject")!.keys();

        return sheet.dict.dict("Resources")?.dict("XObject")?.stream(name)?.dict.numbers("BBox");
      };

      drawText(page, { text: "secret", x: 100, y: 0 });
      expect(boxOf()).toEqual([0, 0, 200, 100]);
      updatePage(page, { cropBox: { x: 0, y: 0, width: 50, height: 100 } });
      expect(boxOf()).toEqual([0, 0, 50, 100]);
      updatePage(page, { cropBox: null });
      expect(boxOf()).toEqual([0, 0, 200, 100]);
    }
  });

  // It only looked for them the first time
  it("tells of links that were added since the last time", () => {
    const told: string[] = [];
    const pdf = createPdf({ onWarning: ({ message }) => told.push(message) });
    const [page, sheet] = [addPage(pdf), addPage(pdf)];
    const draw = () => drawPage(sheet, { page, x: 0, y: 0 });

    draw();
    expect(told).toEqual([]);
    addLink(page, {
      area: { x: 10, y: 10, width: 50, height: 20 },
      target: { url: "https://example.com" },
    });
    draw();
    draw();
    expect(told).toEqual([
      "drawPage() draws a page without its links, so nothing happens when somebody clicks on them. To add them again, use addLink()",
    ]);
  });

  it("shows a page as it is at that time", () => {
    const pdf = createPdf();
    const [first, second] = [addPage(pdf), addPage(pdf)];
    const draw = () => drawPage(second, { page: first, x: 0, y: 0 });

    drawText(first, { text: "one", x: 0, y: 0 });
    draw();
    draw();
    drawText(first, { text: "two", x: 0, y: 0 });
    draw();

    expect(contentOf(second).filter(line => line.endsWith("Do"))).toEqual([
      "/X1 Do",
      "/X1 Do",
      "/X2 Do",
    ]);
  });
});

describe("Documents with drawings", () => {
  it("can be copied", () => {
    const font = loadFont(
      makeTrueType([
        { name: ".notdef", width: 0 },
        { name: "a", chars: "a", width: 500 },
        { name: "b", chars: "b", width: 500 },
      ]),
    );
    const source = createPdf();
    const target = createPdf();

    drawText(addPage(source), { text: "a", x: 0, y: 0 }, { font });
    addPagesFrom(target, source);
    // The copy of the font had only the letters of the first page
    drawText(addPage(source), { text: "b", x: 0, y: 0 }, { font });
    addPagesFrom(target, source, { pages: [1] });

    expect(loadPdf(savePdf(target)).pages.map(textIn)).toEqual(["a", "b"]);
  });

  it("can be saved as an update", () => {
    const original = makePdf({
      objects: {
        1: "<</Type/Catalog/Pages 2 0 R>>",
        2: "<</Type/Pages/Kids[3 0 R]/Count 1>>",
        3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]>>",
      },
    });
    const pdf = loadPdf(original);

    drawText(pdf.pages[0], { text: "new", x: 0, y: 0 });

    const saved = savePdf(pdf, { incremental: true });

    expect(saved.subarray(0, original.length)).toEqual(original);
    expect(textIn(loadPdf(saved).pages[0])).toBe("new");
  });
});
