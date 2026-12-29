import { bytesOf, makeJpeg, makePdf, makeTrueType, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { Font } from "../fonts/font";
import { readFont } from "../fonts/read-font";
import type { Canvas, RectangleOptions } from "../graphics/canvas";
import type { Color } from "../graphics/color";
import { Matrix } from "../graphics/matrix";
import { readContent } from "../graphics/read-content";
import { PdfDict, PdfName, PdfStream, PdfString, type PdfValue } from "../syntax/values";
import { PdfDocument } from "./document";
import type { PdfPage } from "./page";
import { pageContent } from "./page-content";

const IMAGE = makeJpeg({ width: 30, height: 20, components: 3 });

const newPage = (): PdfPage => PdfDocument.create().addPage({ size: { width: 200, height: 100 } });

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

describe("Shapes", () => {
  it("are black without a color", () => {
    expect(drawn(page => page.drawRectangle({ x: 10, y: 20, width: 30, height: 40 }))).toEqual([
      "0 0 0 rg",
      "10 20 30 40 re",
      "f",
    ]);
  });

  it("have an area and a line", () => {
    const lines = drawn(page =>
      page.drawEllipse({
        x: 50,
        y: 50,
        radius: 10,
        fill: "#f00",
        stroke: { gray: 0.5 },
        strokeWidth: 2,
        dash: [3, 1],
        dashOffset: 1,
        miterLimit: 4,
        cap: "round",
        join: "bevel",
      }),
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
      drawn(page => page.drawRectangle({ x: 0, y: 0, width: 1, height: 1, stroke: "#000" })).at(-1),
    ).toBe("S");
  });

  it("are lines", () => {
    expect(drawn(page => page.drawLine({ from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }))).toEqual([
      "0 0 0 RG",
      "1 2 m",
      "3 4 l",
      "S",
    ]);
  });

  it("are paths at any place and size", () => {
    expect(
      drawn(page => page.drawPath("M0 0H1V1Z", { x: 5, y: 6, scale: 2, fillRule: "evenodd" })),
    ).toEqual(["2 0 0 2 5 6 cm", "0 0 0 rg", "0 0 m", "1 0 l", "1 1 l", "h", "f*"]);
  });

  it("have gradients, in the frame of their outline", () => {
    const linear: Color[] = ["#f00", "#00f"];
    const page = newPage();

    page.drawRectangle({ x: 10, y: 20, width: 30, height: 40, fill: { linear } });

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
        canvas.drawPath("M0 0H10V10Z", { fill: { radial: linear }, fillRule: "evenodd" }),
      ).slice(4),
    ).toEqual(["h", "W*", "n", "5 0 0 5 5 5 cm", "/Sh1 sh", "Q"]);
  });

  it("have their line over the gradient, and all of it", () => {
    expect(
      drawn(page =>
        page.drawRectangle({
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          fill: { linear: ["#f00", "#00f"], angle: 90 },
          stroke: "#000",
          strokeWidth: 4,
        }),
      ).slice(5),
    ).toEqual(["/Sh1 sh", "Q", "0 0 0 RG", "4 w", "0 0 10 10 re", "S"]);
  });

  it("have gradients in groups and stamps too, which are in the file once", () => {
    const pdf = PdfDocument.create();
    const page = pdf.addPage();
    const stamp = pdf.createStamp({ width: 10, height: 10 });
    const fill = { linear: ["#f00", "#00f"] } as const;
    const box: RectangleOptions = { x: 0, y: 0, width: 10, height: 10, fill };

    stamp.drawRectangle(box);
    page.drawStamp(stamp, { x: 0, y: 0 });
    page.drawGroup({ x: 50, y: 50, opacity: 0.5 }, group => group.drawRectangle(box));
    page.drawRectangle({ ...box, fill: { ...fill, angle: 45 } });
    pdf.save();

    const forms = page.dict.dict("Resources")?.dict("XObject");
    const inForms = ["X1", "X2"].map(name => forms?.stream(name)?.dict.dict("Resources"));
    const shadings = [page.dict.dict("Resources"), ...inForms].map(
      resources => resources?.dict("Shading")?.ref("Sh1")?.num,
    );

    expect(shadings[0]).toBeDefined();
    expect(shadings).toEqual([shadings[0], shadings[0], shadings[0]]);
  });

  it("can be full of a drawing that is repeated", () => {
    const page = newPage();
    const fill = {
      ...{ width: 4, height: 5, x: 1 },
      tile: (tile: Canvas) => tile.drawEllipse({ x: 2, y: 2, radius: 1, fill: "#f00" }),
    };

    page.drawRectangle({ x: 10, y: 20, width: 30, height: 40, fill, stroke: "#00f" });
    expect(contentOf(page).slice(3, -2)).toEqual([
      ...["q", "10 20 30 40 re", "W", "n"],
      ...["/Pattern cs", "/P1 scn", "10 20 30 40 re", "f", "Q"],
      ...["0 0 1 RG", "10 20 30 40 re", "S"],
    ]);

    const pattern = page.dict.dict("Resources")?.dict("Pattern")?.stream("P1");

    expect(pattern?.dict.number("PatternType")).toBe(1);
    expect(pattern?.dict.numbers("BBox")).toEqual([0, 0, 4, 5]);
    expect([pattern?.dict.number("XStep"), pattern?.dict.number("YStep")]).toEqual([4, 5]);
    // From the corner of the rectangle, with y going down as on the page
    expect(pattern?.dict.numbers("Matrix")).toEqual([1, 0, 0, -1, 11, 80]);
    expect(textOf(pattern?.data ?? new Uint8Array(0))).toContain("1 0 0 rg\n3 2 m");
    expect(() => page.drawPath("M0 0H1V1", { fill: { ...fill, width: 0 } })).toThrow("tile");
  });

  // A pattern goes by where the content starts that it is in, and not by what has moved it since (8.7.3.1)
  it("have such a drawing in the right place, wherever they are", () => {
    const fill = { width: 4, height: 5, tile: () => {} };
    const box = { x: 1, y: 2, width: 30, height: 40, fill };
    const matrixOf = (dict: PdfDict | undefined): readonly number[] | undefined =>
      dict
        ?.dict("Resources")
        ?.dict("Pattern")
        ?.stream("P1")
        ?.dict.numbers("Matrix")
        // Without a negative zero
        ?.map(value => Math.round(value * 100) / 100 || 0);
    const page = newPage();

    page.drawGroup({ x: 10, scale: 2 }, group => group.drawRectangle({ ...box, rotate: 90 }));
    expect(matrixOf(page.dict)).toEqual([0, -2, -2, 0, 12, 96]);

    const moved = newPage();

    moved.drawPath("M0 0H1V1Z", { x: 10, y: 20, scale: 3, fill });
    expect(matrixOf(moved.dict)).toEqual([3, 0, 0, -3, 10, 80]);

    const mixed = newPage();

    mixed.drawGroup({ x: 10, opacity: 0.5 }, group => group.drawRectangle(box));
    expect(matrixOf(resource(mixed, "XObject", "X1"))).toEqual([1, 0, 0, 1, 1, 2]);

    const stamp = PdfDocument.create().createStamp({ width: 50, height: 50 });

    stamp.drawRectangle(box);
    expect(matrixOf(stamp.dict)).toEqual([1, 0, 0, -1, 1, 48]);
  });

  it("show all of such a drawing, also if the first one is not on the page", () => {
    const page = newPage();

    page.drawRectangle({
      ...{ x: -500, y: 0, width: 600, height: 10 },
      fill: {
        ...{ width: 4, height: 5 },
        tile: tile => {
          tile.drawGroup({ opacity: 0.5 }, () => tile.drawText("a", { x: 0, y: 0 }));
        },
      },
    });

    const pattern = page.dict.dict("Resources")?.dict("Pattern")?.stream("P1");
    const group = pattern?.dict.dict("Resources")?.dict("XObject")?.stream("X1");

    expect(group?.dict.numbers("BBox")).toEqual([0, 0, 4, 5]);
  });

  it("turn around their position", () => {
    const [turn] = drawn(page =>
      page.drawRectangle({ x: 10, y: 20, width: 5, height: 5, rotate: 90 }),
    );

    // (10, 20) stays where it is, and what is to the right of it gets below it
    expect(turn).toBe("0 1 -1 0 30 10 cm");
  });

  it("can be seen through, and share the state for it", () => {
    const page = newPage();
    const box = { x: 0, y: 0, width: 1, height: 1 };

    page.drawRectangle({ ...box, opacity: 0.5 });
    page.drawRectangle({ ...box, opacity: 0.5 });
    page.drawRectangle({ ...box, blend: "color-dodge" });

    const states = contentOf(page).filter(line => line.endsWith("gs"));

    expect(states).toEqual(["/GS1 gs", "/GS1 gs", "/GS2 gs"]);
    expect(resource(page, "ExtGState", "GS1")?.number("ca")).toBe(0.5);
    expect(resource(page, "ExtGState", "GS2")?.name("BM")).toBe("ColorDodge");
  });

  it("leave nothing behind if there is an error", () => {
    const page = newPage();

    expect(() => page.drawPath("M0 0 L5", {})).toThrow("Not a path");
    expect(() => page.drawRectangle({ x: 0, y: 0, width: 1, height: 1, opacity: 2 })).toThrow(
      "opacity",
    );
    expect(() => page.drawEllipse({ x: 0, y: 0, radiusX: 1 })).toThrow("radius");
    expect(() => page.drawEllipse({ x: 0, y: 0, radius: 1, fill: { radial: ["#f00"] } })).toThrow(
      "two colors",
    );
    expect(() =>
      page.drawPath("M0 0 L5", { fill: { linear: ["#f00", "#00f"], angle: 90 } }),
    ).toThrow("Not a path");
    expect(() =>
      page.drawPath("M0 0 H5 V5", { fill: { linear: ["#f00", "#00f"], angle: Number.NaN } }),
    ).toThrow("Not a position");
    expect(() => page.drawPath("M0 0H1V1", { stroke: "#000", miterLimit: 0 })).toThrow("miter");
    expect(() => page.drawLine({ from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, dash: [0, 0] })).toThrow(
      "dashes",
    );
    expect(contentOf(page)).toEqual(["q", "1 0 0 -1 0 100 cm", "Q"]);
  });
});

describe("Text on a page", () => {
  it("starts at the top, or stands on a line", () => {
    const place = (baseline: boolean) =>
      drawn(page => page.drawText("Hi", { x: 10, y: 20, size: 10, baseline })).find(line =>
        line.endsWith("Tm"),
      );

    expect(place(true)).toBe("1 0 0 -1 10 20 Tm");
    expect(Number(place(false)?.split(" ")[5])).toBeGreaterThan(25);
  });

  it("changes only what differs", () => {
    const lines = drawn(page =>
      page.drawText(["one ", { text: "two", color: "#f00" }, { text: "three", size: 6, rise: 2 }], {
        x: 0,
        y: 0,
        size: 10,
        baseline: true,
      }),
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

  it("moves glyphs that are not where the font has them", () => {
    const lines = drawn(page =>
      page.drawText("a b c", { x: 0, y: 0, size: 10, width: 40, letterSpacing: 1 }),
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
    const font = Font.load(
      makeTrueType([
        { name: ".notdef", width: 500 },
        { name: "a", chars: "a", width: 500 },
      ]),
    );
    const page = PdfDocument.create({ plugins }).addPage();

    page.drawText("a".repeat(10), { x: 0, y: 0, font });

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
    const font = Font.load(
      makeTrueType([
        { name: ".notdef", width: 0 },
        { name: "a", chars: "a", width: 500 },
      ]),
    );
    const page = PdfDocument.create({ plugins }).addPage();

    page.drawText("aa", { x: 0, y: 0, font, size: 10 });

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
    const font = Font.load(
      makeTrueType([
        { name: ".notdef", width: 0 },
        { name: "a", chars: "ab ", width: 500 },
      ]),
    );
    const page = PdfDocument.create({ plugins }).addPage();

    page.drawText("aa ab aa", { x: 0, y: 0, font });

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
    const font = Font.load(
      makeTrueType([
        { name: ".notdef", width: 0 },
        { name: "a", chars: "אב", width: 500 },
      ]),
    );
    const page = PdfDocument.create({ plugins }).addPage();

    page.drawText("אב", { x: 0, y: 0, font });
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
    const font = Font.load(
      makeTrueType([
        { name: ".notdef", width: 0 },
        { name: "a", chars: "אב", width: 500 },
        { name: "space", chars: " ", width: 200 },
      ]),
    );
    const page = PdfDocument.create({ plugins }).addPage();

    page.drawText("א\u200cב", { x: 0, y: 0, font });
    expect(contentOf(page).filter(line => line.endsWith("TJ"))).toEqual([
      "[<0001>100<0002>100<0003>] TJ",
    ]);
  });

  it("has lines below it and through it", () => {
    const lines = drawn(page =>
      page.drawText("Hi", {
        x: 0,
        y: 0,
        size: 10,
        baseline: true,
        underline: true,
        strikethrough: true,
      }),
    );

    expect(lines.filter(line => line.endsWith("re"))).toEqual([
      "0 1 9.44 0.6 re",
      "0 -2.8 9.44 0.6 re",
    ]);
  });

  it("can have a line around its letters, alone or with their color", () => {
    const outline = { stroke: "#00f", strokeWidth: 2, join: "round" } as const;
    const lines = drawn(page =>
      page.drawText(["a", { text: "b", outline }, { text: "c", outline: { hollow: true } }], {
        ...{ x: 0, y: 0, size: 10, color: "#f00" },
      }),
    ).filter(line => !/(?:Tf|Tm)$/.test(line));

    expect(lines).toEqual([
      ...["BT", "1 0 0 rg", "(a) Tj", "ET"],
      ...["q", "0 0 1 RG", "2 w", "1 j", "2 Tr", "BT", "1 0 0 rg", "(b) Tj", "ET", "Q"],
      ...["q", "0 0 0 RG", "1 Tr", "BT", "1 0 0 rg", "(c) Tj", "ET", "Q"],
    ]);
    expect(() => newPage().drawText("a", { x: 0, y: 0, outline: { strokeWidth: -1 } })).toThrow(
      "wide",
    );
  });

  it("has no line below the space where it goes on in the next line", () => {
    const boxes = (options: object) =>
      drawn(page => page.drawText("aa bb  ", { x: 0, y: 0, size: 10, underline: true, ...options }))
        .filter(line => line.endsWith("re"))
        .map(line => Number(line.split(" ")[2]));

    // Each "a" and "b" is 5.56 wide, and a space 2.78. It was below the space, and stood out
    expect(boxes({ width: 15 })).toEqual([11.12, 16.68]);
    // Spaces that somebody wants to have a line, such as in a form to print, still have one
    expect(boxes({})).toEqual([30.58]);
  });

  it("can be measured before it is drawn", () => {
    const pdf = PdfDocument.create();
    const page = pdf.addPage();
    const layout = pdf.layoutText("some text", { width: 30 });

    expect(layout.lines).toHaveLength(2);
    expect(page.drawText(layout, { x: 0, y: 0 })).toBe(layout);
    expect(textIn(page)).toBe("some text");
    // For those who only have something to draw on
    expect(page.layoutText("some text", { width: 30 })).toEqual(layout);
  });
});

describe("Images on a page", () => {
  const place = (options: object): string[] =>
    drawn(page => page.drawImage(IMAGE, { x: 10, y: 20, ...options }));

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

    expect(page.drawImage(IMAGE, { x: 0, y: 0, width: 60, height: 20 })).toEqual({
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
      page.drawGroup(
        { x: 100, y: 50, scale: 2, rotate: 90, transform: Matrix.translate(1, 0) },
        () => page.drawRectangle({ x: 0, y: 0, width: 1, height: 1 }),
      ),
    );

    expect(lines[0]).toBe("0 2 -2 0 100 52 cm");
    expect(lines[1]).toBe("q");
  });

  it("cut off what is outside", () => {
    expect(
      drawn(page => page.drawGroup({ clip: { x: 1, y: 2, width: 3, height: 4 } }, () => {})),
    ).toEqual(["1 2 3 4 re", "W", "n"]);
    expect(drawn(page => page.drawGroup({ clip: "M0 0H5V5Z" }, () => {})).at(-3)).toBe("h");
    expect(
      drawn(page => page.drawGroup({ clip: "M0 0H5V5Z", clipRule: "evenodd" }, () => {})).at(-2),
    ).toBe("W*");
  });

  it("show what their mask shows", () => {
    const page = newPage();
    const box = { x: 0, y: 0, width: 20, height: 20 };

    page.drawGroup(
      {
        ...{ x: 10, opacity: 0.5 },
        mask: mask => {
          mask.drawRectangle({ ...box, fill: "#fff" });
          mask.drawText("M", { x: 0, y: 0 });
        },
      },
      group => group.drawRectangle(box),
    );
    page.drawRectangle({ ...box, opacity: 0.5 });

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

    page.drawGroup({ opacity: 0.5, x: 10 }, group => {
      group.drawRectangle({ x: 0, y: 0, width: 1, height: 1 });
      group.drawText("in here", { x: 0, y: 0 });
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

    page.drawGroup({ isolate: true }, group => {
      group.drawRectangle({ x: 0, y: 0, width: 1, height: 1, blend: "multiply" });
    });

    const form = page.dict.dict("Resources")?.dict("XObject")?.stream("X1");

    expect(contentOf(page).slice(3, 4)).toEqual(["/X1 Do"]);
    expect(form?.dict.dict("Group")?.get("I")).toBe(true);
  });

  it("belong to a layer", () => {
    const pdf = PdfDocument.create();
    const page = pdf.addPage();
    const layer = pdf.layers.add("Notes");

    page.drawGroup({ layer }, () => page.drawText("note", { x: 0, y: 0 }));

    const lines = contentOf(page);

    expect(lines[2]).toBe("/OC /L1 BDC");
    expect(lines.at(-2)).toBe("EMC");
    expect(() =>
      page.drawGroup({ layer: PdfDocument.create().layers.add("Other") }, () => {}),
    ).toThrow("another document");
  });

  it("end properly after an error", () => {
    const page = newPage();

    expect(() =>
      page.drawGroup({ x: 1 }, () => {
        throw new Error("mine");
      }),
    ).toThrow("mine");
    page.drawText("after", { x: 5, y: 5, baseline: true });

    expect(contentOf(page).slice(2, 6)).toEqual(["q", "1 0 0 1 1 0 cm", "Q", "q"]);
  });
});

describe("Stamps", () => {
  it("are in the file only once", () => {
    const pdf = PdfDocument.create();
    const stamp = pdf.createStamp({ width: 100, height: 50 });

    stamp.drawText("Paid", { x: 0, y: 0 });

    for (let i = 0; i < 3; i++) {
      pdf.addPage({ size: "a4" }).drawStamp(stamp, { x: 10, y: 20, width: 200 });
    }

    const saved = PdfDocument.load(pdf.save());
    const refs = saved.pages.map(page => page.dict.dict("Resources")?.dict("XObject")?.raw("X1"));

    expect(new Set(refs).size).toBe(1);
    // Twice as large, and with y going up inside
    expect(contentOf(saved.pages[0])[3]).toBe("2 0 0 -2 10 120 cm");
  });

  it("can be drawn on after they were used", () => {
    const pdf = PdfDocument.create();
    const stamp = pdf.createStamp({ width: 100, height: 50 });

    pdf.addPage().drawStamp(stamp, { x: 0, y: 0 });
    stamp.drawRectangle({ x: 0, y: 0, width: 9, height: 9 });
    pdf.objects.numbers();

    expect(
      textOf(stamp.ref.value instanceof PdfStream ? stamp.ref.value.data : bytesOf("")),
    ).toContain("0 0 9 9 re");
  });

  it("stay in their document", () => {
    const stamp = PdfDocument.create().createStamp({ width: 1, height: 1 });

    expect(() => newPage().drawStamp(stamp, { x: 0, y: 0 })).toThrow("another document");
  });
});

describe("Pages that have content", () => {
  const load = (content: string, more = ""): PdfPage =>
    PdfDocument.load(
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
  const mark = (canvas: Canvas) => canvas.drawRectangle({ x: 1, y: 2, width: 3, height: 4 });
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

    page.drawText("new", { x: 0, y: 0 });

    expect(page.dict.dict("Resources")?.dict("Font")?.keys()).toEqual(["F1", "F2"]);
    expect(shared?.dict("Font")?.keys()).toEqual(["F1"]);
  });

  // The new font took the name, and the old text was shown with it
  it("can use names that they do not explain", () => {
    const page = load("BT /F2 9 Tf (x) Tj ET");

    page.drawText("new", { x: 0, y: 0 });
    expect(page.dict.dict("Resources")?.dict("Font")?.keys()).toEqual(["F1", "F3"]);
  });

  it("can be turned and cropped", () => {
    const page = load("", "/Rotate 90/CropBox[10 20 110 80]");

    expect([page.width, page.height]).toEqual([60, 100]);
    mark(page);
    page.rotation = 0;
    mark(page);

    const places = contentOf(page).filter(line => line.endsWith("cm"));

    expect(places).toEqual(["0 1 1 0 10 20 cm", "1 0 0 -1 10 80 cm"]);
  });

  it("can be drawn on again after saving", () => {
    const page = newPage();
    const pdf = PdfDocument.create();
    const [copy] = pdf.addPagesFrom(PdfDocument.create()).pages;

    expect(copy).toBeUndefined();
    page.drawText("one", { x: 0, y: 0 });
    page.context.settle();
    page.drawText("two", { x: 0, y: 0 });
    expect(textIn(page)).toBe("onetwo");
  });
});

describe("Drawing pages", () => {
  it("puts a page of another document on a page", () => {
    const source = PdfDocument.create();
    const target = PdfDocument.create();
    const page = source.addPage({ size: { width: 100, height: 200 }, rotation: 90 });

    page.drawText("source", { x: 0, y: 0 });

    const sheet = target.addPage({ size: { width: 100, height: 100 } });

    // It is 200 wide as shown
    expect(sheet.drawPage(page, { x: 0, y: 0, width: 100 })).toEqual({
      x: 0,
      y: 0,
      width: 100,
      height: 50,
    });
    sheet.drawPage(page, { x: 0, y: 50, width: 100 });

    const saved = PdfDocument.load(target.save()).pages[0];
    const objects = saved.dict.dict("Resources")?.dict("XObject");

    expect(objects?.size).toBe(1);
    expect(objects?.stream("X1")?.dict.numbers("BBox")).toEqual([0, 0, 100, 200]);
    expect(objects?.stream("X1")?.dict.dict("Resources")?.dict("Font")?.size).toBe(1);
    expect(contentOf(saved)[3]).toBe("0 0.5 0.5 0 0 0 cm");
  });

  it("shows a page as it is at that time", () => {
    const pdf = PdfDocument.create();
    const [first, second] = [pdf.addPage(), pdf.addPage()];
    const draw = () => second.drawPage(first, { x: 0, y: 0 });

    first.drawText("one", { x: 0, y: 0 });
    draw();
    draw();
    first.drawText("two", { x: 0, y: 0 });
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
    const font = Font.load(
      makeTrueType([
        { name: ".notdef", width: 0 },
        { name: "a", chars: "a", width: 500 },
        { name: "b", chars: "b", width: 500 },
      ]),
    );
    const source = PdfDocument.create();
    const target = PdfDocument.create();

    source.addPage().drawText("a", { x: 0, y: 0, font });
    target.addPagesFrom(source);
    // The copy of the font had only the letters of the first page
    source.addPage().drawText("b", { x: 0, y: 0, font });
    target.addPagesFrom(source, { pages: [1] });

    expect(PdfDocument.load(target.save()).pages.map(textIn)).toEqual(["a", "b"]);
  });

  it("can be saved as an update", () => {
    const original = makePdf({
      objects: {
        1: "<</Type/Catalog/Pages 2 0 R>>",
        2: "<</Type/Pages/Kids[3 0 R]/Count 1>>",
        3: "<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]>>",
      },
    });
    const pdf = PdfDocument.load(original);

    pdf.pages[0].drawText("new", { x: 0, y: 0 });

    const saved = pdf.save({ incremental: true });

    expect(saved.subarray(0, original.length)).toEqual(original);
    expect(textIn(PdfDocument.load(saved).pages[0])).toBe("new");
  });
});
