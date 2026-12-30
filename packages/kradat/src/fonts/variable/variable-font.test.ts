import {
  type AxisSource,
  changeOf,
  type ChangeSource,
  coverage,
  type GlyphSource,
  joinTables,
  makeAvar,
  makeCollection,
  makeCvar,
  makeFvar,
  makeGdef,
  makeGvar,
  makeHvar,
  makeLayoutTable,
  makeMvar,
  makeNames,
  makeStore,
  replacing,
  subtable,
  trueTypeTables,
  withOtherFeatures,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { createPdf } from "../../document/create";
import { loadPdf } from "../../document/load";
import { addPage } from "../../document/pages";
import { savePdf } from "../../document/save";
import { drawText } from "../../graphics/draw-text";
import type { PdfError } from "../../syntax/errors";
import { extractText } from "../../text/extract-text";
import { Binary, u16, u32 } from "../binary";
import { type Font, loadFont } from "../font";
import { TrueTypeFont } from "../truetype";
import { componentsOf } from "./components";
import { readOutlines } from "./glyph-variations";
import { extractFontAxes, extractStaticFont } from "./variable-font";
import type { AxisValues } from "./variations";

const WEIGHT: AxisSource = { tag: "wght", min: 100, usual: 400, max: 900, name: 256 };
const WIDTH: AxisSource = { tag: "wdth", min: 75, usual: 100, max: 100, name: 257 };

const GLYPHS: GlyphSource[] = [
  { name: ".notdef", width: 500 },
  { name: "space", chars: " ", width: 250 },
  { name: "H", chars: "H", width: 700, box: [60, 0, 640, 720] },
  { name: "acute", chars: "\u0301", width: 0, box: [100, 750, 200, 850] },
  { name: "Hacute", chars: "Ĥ", width: 700, parts: [2, 3] },
];

/** The sides of the box go apart, and the glyph gets wider */
const BOLD: ChangeSource = {
  peak: [1],
  x: [-20, -20, 20, 20, 0, 40, 0, 0],
  y: [0, 10, 10, 0, 0, 0, 0, 0],
};

interface VariableSource {
  axes?: AxisSource[];
  glyphs?: GlyphSource[];
  changes?: ChangeSource[][];
  tables?: Record<string, number[]>;
}

const makeVariable = ({
  axes = [WEIGHT],
  glyphs = GLYPHS,
  changes = [[], [], [BOLD], [], []],
  tables = {},
}: VariableSource = {}): Uint8Array =>
  joinTables({
    ...trueTypeTables(glyphs),
    fvar: makeFvar(axes),
    gvar: makeGvar(axes.length, changes),
    ...tables,
  });

/** The first distance for hints is 10 more for bold letters */
const HINTS = makeCvar([{ peak: [1], x: [10] }]);

const load = (file: Uint8Array | ArrayBuffer, axes: AxisValues = {}) =>
  loadFont(extractStaticFont(file, axes));

/** The file of a font, which has the numbers that end up in a document */
const fileOf = (font: Font): TrueTypeFont => {
  expect(font.file).toBeInstanceOf(TrueTypeFont);

  return font.file as TrueTypeFont;
};

/** The points of a glyph, and its box */
function outlineOf(font: Font, glyph: number): { points: string; box: number[] } {
  const data = new Binary(fileOf(font).glyphData(glyph));
  const { points, flags } = readOutlines(data, data.i16(0));

  return {
    points: Array.from(flags, (_, i) => `${points.x[i]},${points.y[i]}`).join(" "),
    box: [2, 4, 6, 8].map(at => data.i16(at)),
  };
}

const partsOf = (font: Font, glyph: number) =>
  componentsOf(new Binary(fileOf(font).glyphData(glyph))).map(({ glyph, x, y }) => [glyph, x, y]);

function errorOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return `${(error as PdfError).code}: ${(error as Error).message}`;
  }

  return "";
}

describe("Variable fonts", () => {
  it("tell what can be changed", () => {
    const tables = { name: makeNames({ 6: "Test-Regular", 256: "Weight" }) };

    expect(extractFontAxes(makeVariable({ axes: [WEIGHT, WIDTH], tables, changes: [] }))).toEqual([
      { tag: "wght", name: "Weight", min: 100, max: 900, default: 400 },
      // Not all of them have a name for people
      { tag: "wdth", name: "wdth", min: 75, max: 100, default: 100 },
    ]);
    expect(extractFontAxes(joinTables(trueTypeTables(GLYPHS)))).toEqual([]);
  });

  it("have the usual look if nobody asks for another one", () => {
    const file = makeVariable();

    for (const font of [load(file), load(file, {}), load(file, { wght: 400 })]) {
      expect(outlineOf(font, 2)).toEqual({
        points: "60,0 60,720 640,720 640,0",
        box: [60, 0, 640, 720],
      });
      expect(fileOf(font).advance(2)).toBe(700);
    }
  });

  it("have every look between", () => {
    const file = makeVariable();
    const [bold, half] = [load(file, { wght: 900 }), load(file, { wght: 650 })];

    expect(outlineOf(bold, 2)).toEqual({
      points: "40,0 40,730 660,730 660,0",
      box: [40, 0, 660, 730],
    });
    expect(fileOf(bold).advance(2)).toBe(740);
    expect(fileOf(bold).leftBearing(2)).toBe(40);
    expect(outlineOf(half, 2).points).toBe("50,0 50,725 650,725 650,0");
    expect(fileOf(half).advance(2)).toBe(720);
    // This change is only for bolder letters
    expect(outlineOf(load(file, { wght: 100 }), 2).box).toEqual([60, 0, 640, 720]);
  });

  it("move points that no change is for along with those next to them", () => {
    const only = (points: number[], x: number[], y: number[]): string =>
      outlineOf(
        load(makeVariable({ changes: [[], [], [{ peak: [1], points, x, y }]] }), { wght: 900 }),
        2,
      ).points;

    // One point takes the whole outline along
    expect(only([1], [30], [5])).toBe("90,5 90,725 670,725 670,5");
    // The other ones are at the place of one of the two
    expect(only([0, 2], [-10, 10], [0, 40])).toBe("50,0 50,760 650,760 650,0");
    // Where two at the same place move apart, nobody knows where one between them goes
    expect(only([0, 1], [-10, 10], [0, 0])).toBe("50,0 70,720 640,720 640,0");
    expect(only([], [], [])).toBe("60,0 60,720 640,720 640,0");
  });

  it("put points between two others where they were before", () => {
    const glyph: GlyphSource = { chars: "o", width: 100, box: [0, 0, 100, 100] };
    const file = joinTables({
      ...trueTypeTables([glyph]),
      // A line from 0 to 100 with a point at 25
      glyf: [...u16(1), ...[0, 0, 100, 100].flatMap(u16), ...[2, 0].flatMap(u16)].concat(
        [1, 1, 1],
        [0, 25, 75].flatMap(u16),
        [0, 100, 0].flatMap(u16),
        [0],
      ),
      loca: [0, 0, 0, 0, 0, 0, 0, 28],
      fvar: makeFvar([WEIGHT]),
      gvar: makeGvar(1, [[{ peak: [1], points: [0, 2], x: [0, 40], y: [0, 0] }]]),
    });

    expect(outlineOf(load(file, { wght: 900 }), 0).points).toBe("0,0 35,100 140,100");
  });

  it("can have changes in the middle of an axis, and for two axes at once", () => {
    const change = (peak: number[], step: number, range?: ChangeSource["range"]): ChangeSource => ({
      peak,
      range,
      points: [0, 1, 2, 3],
      x: [step, step, step, step],
      y: [0, 0, 0, 0],
    });
    const middle = makeVariable({ changes: [[], [], [change([0.5], 100, [[0.2], [1]])]] });
    const left = (file: Uint8Array, axes: AxisValues) => outlineOf(load(file, axes), 2).box[0];

    expect([450, 500, 650, 775, 900].map(wght => left(middle, { wght }))).toEqual([
      60, 60, 160, 110, 60,
    ]);

    const both = makeVariable({
      axes: [WEIGHT, WIDTH],
      changes: [[], [], [change([1, 0], 10), change([0, -1], 100), change([1, -1], 1000)]],
    });

    expect(left(both, { wght: 900 })).toBe(70);
    expect(left(both, { wdth: 75 })).toBe(160);
    expect(left(both, { wght: 900, wdth: 75 })).toBe(1170);
    expect(left(both, { wght: 650, wdth: 87.5 })).toBe(60 + 5 + 50 + 250);
  });

  // Offsets of 16 bits lead to half of 128 KB
  it("can have long outlines", () => {
    const hints = Array.from({ length: 50_000 }, (_, i) => i & 0xff);
    // One point, which moves
    const glyph = (x: number) => [
      ...[1, x, 0, x, 0, 0, hints.length].flatMap(u16),
      ...[...hints, 1, ...u16(x), ...u16(0), 0],
    ];
    const outlines = [100, 200, 300].map(glyph);
    const file = joinTables({
      ...trueTypeTables(GLYPHS.slice(0, 3)),
      glyf: outlines.flat(),
      loca: [0, 1, 2, 3].flatMap(count => u32(count * outlines[0].length)),
      head: trueTypeTables(GLYPHS).head.with(51, 1),
      fvar: makeFvar([WEIGHT]),
      gvar: makeGvar(
        1,
        outlines.map(() => [{ peak: [1], x: [7, 0, 0, 0, 0], y: [0, 0, 0, 0, 0] }]),
      ),
    });
    const font = load(file, { wght: 900 });

    expect([0, 1, 2].map(glyph => outlineOf(font, glyph).points)).toEqual([
      "107,0",
      "207,0",
      "307,0",
    ]);
  });

  it("move the parts of glyphs that are made of others", () => {
    const file = makeVariable({
      changes: [
        ...[[], [], [BOLD], []],
        // The accent goes up and to the right, and the glyph gets as wide as the letter
        [{ peak: [1], x: [0, 25, 0, 40, 0, 0], y: [0, 30, 0, 0, 0, 0] }],
      ],
    });
    const font = load(file, { wght: 900 });

    expect(partsOf(load(file), 4)).toEqual([
      [2, 0, 0],
      [3, 10, 0],
    ]);
    expect(partsOf(font, 4)).toEqual([
      [2, 0, 0],
      [3, 35, 30],
    ]);
    expect(fileOf(font).advance(4)).toBe(740);

    // Viewers can cut off what is not in the box
    const data = new Binary(fileOf(font).glyphData(4));

    expect([2, 4, 6, 8].map(at => data.i16(at))).toEqual([40, 0, 660, 880]);
  });

  it("have widths of their own, also for spaces", () => {
    const wider = { peak: [1], points: [1], x: [70], y: [0] };
    const tables = {
      HVAR: makeHvar(makeStore([[[0, 1, 1]]], [[0], [50], [40], [0], [40]])),
    };

    expect(fileOf(load(makeVariable({ changes: [[], [wider]] }), { wght: 900 })).advance(1)).toBe(
      320,
    );
    // This table is made for it, so that nobody has to look at the outlines
    expect(fileOf(load(makeVariable({ tables }), { wght: 900 })).advance(1)).toBe(300);
    expect(fileOf(load(makeVariable({ tables }), { wght: 650 })).advance(1)).toBe(275);

    // Each glyph has the row that a list says, and the last entry is for all others
    const mapped = {
      HVAR: makeHvar(makeStore([[[0, 1, 1]]], [[10], [90]]), [0, 0, ...u16(2), 1, 0]),
    };
    const font = fileOf(load(makeVariable({ tables: mapped }), { wght: 900 }));

    expect([0, 1, 2].map(glyph => font.advance(glyph))).toEqual([590, 260, 710]);
  });

  it("can change slowly at first", () => {
    const tables = {
      avar: makeAvar([
        [
          [-1, -1],
          [0, 0],
          [0.5, 0.1],
          [1, 1],
        ],
      ]),
    };
    const lefts = [650, 775, 900].map(
      wght => outlineOf(load(makeVariable({ tables }), { wght }), 2).box[0],
    );

    expect(lefts).toEqual([58, 49, 40]);
  });

  it("say what is wrong with a value", () => {
    const file = makeVariable({ axes: [WEIGHT, WIDTH], changes: [] });

    expect(errorOf(() => load(file, { wgth: 700 }))).toBe(
      "invalid-use: The font has no axis wgth, only wght from 100 to 900, wdth from 75 to 100",
    );
    expect(errorOf(() => load(file, { wght: 1000 }))).toBe(
      "invalid-use: In this font, wght goes from 100 to 900, so it cannot be 1000",
    );
    expect(errorOf(() => load(file, { wght: Number.NaN }))).toContain("cannot be NaN");
    expect(errorOf(() => load(joinTables(trueTypeTables(GLYPHS)), { wght: 700 }))).toBe(
      "invalid-use: This is not a variable font, so wght cannot be 700",
    );
    // An option that is not there
    expect(load(file, { wght: undefined }).name).toBe("TestFont");
  });

  // Such a value can come from data, and then production has to go on
  it("have the nearest value in production", () => {
    const { warn } = console;
    const { NODE_ENV } = process.env;
    const warnings: string[] = [];
    const file = makeVariable({ axes: [WEIGHT, WIDTH], changes: [] });
    const nameWith = (axes: AxisValues) => load(file, axes).name;

    process.env.NODE_ENV = "production";
    console.warn = (text: string) => warnings.push(text);

    try {
      expect(nameWith({ wght: 1000 })).toBe(nameWith({ wght: 900 }));
      expect(nameWith({ wght: 1 })).toBe(nameWith({ wght: 100 }));
      expect(nameWith({ wght: Number.NaN })).toBe("TestFont");
      expect(nameWith({ wgth: 700, wght: 700 })).toBe(nameWith({ wght: 700 }));
      expect(load(joinTables(trueTypeTables(GLYPHS)), { wght: 700 }).name).toBe("TestFont");
    } finally {
      process.env.NODE_ENV = NODE_ENV;
      console.warn = warn;
    }

    expect(warnings).toHaveLength(5);
    expect(warnings[0]).toBe(
      "kradat: In this font, wght goes from 100 to 900, so it cannot be 1000. Kradat uses 900 instead",
    );
    expect(warnings[3]).toContain("The font has no axis wgth");
    expect(warnings[3]).toContain(". Kradat ignores it");
  });

  it("have a name for each look", () => {
    const names = {
      ...{ 1: "Test Sans", 6: "TestSans-Regular", 256: "Weight", 257: "Width" },
      ...{ 258: "Bold", 259: "Thin Narrow" },
    };
    const file = makeVariable({
      axes: [WEIGHT, WIDTH],
      changes: [],
      tables: {
        name: makeNames(names),
        fvar: makeFvar(
          [WEIGHT, WIDTH],
          [
            [258, 700, 100],
            [259, 100, 75],
          ],
        ),
      },
    });

    expect(load(file).name).toBe("TestSans-Regular");
    expect(load(file, { wght: 700 }).name).toBe("TestSans-Bold");
    expect(load(file, { wght: 100, wdth: 75 }).name).toBe("TestSans-ThinNarrow");
    expect(load(file, { wght: 432.5 }).name).toBe("TestSans_432.5wght");
    expect(load(file, { wght: 700, wdth: 80 }).name).toBe("TestSans_700wght_80wdth");

    // The family of all looks, which other programs show, and one that is only for such names.
    // Looks can also have complete names
    const others = (more: Record<number, string>) =>
      makeVariable({
        axes: [WEIGHT, WIDTH],
        changes: [],
        tables: {
          name: makeNames({ ...names, 16: "Test Family", ...more }),
          fvar: makeFvar([WEIGHT, WIDTH], [[258, 700, 100]], [260]),
        },
      });

    expect(load(others({}), { wght: 700 }).name).toBe("TestFamily-Bold");
    expect(load(others({ 25: "TestVF" }), { wght: 700 }).name).toBe("TestVF-Bold");
    expect(load(others({ 260: "Own-Heavy" }), { wght: 700 }).name).toBe("Own-Heavy");

    const nameless = makeVariable({ tables: { fvar: makeFvar([WEIGHT], [[258, 700]]) } });

    expect(load(nameless, { wght: 700 }).name).toBe("TestFont_700wght");
  });

  it("have measures of their own", () => {
    const tables = {
      ...trueTypeTables(GLYPHS),
      "OS/2": [...u16(4), ...u16(0), ...u16(400), ...Array.from({ length: 90 }, () => 0)],
      MVAR: makeMvar(
        ["hasc", "hdsc", "hlgp", "xhgt", "cpht", "zzzz"],
        makeStore([[[0, 1, 1]]], [[100], [-50], [7], [20], [30], [1000]]),
      ),
    };
    const slanted = makeVariable({
      axes: [WEIGHT, { tag: "slnt", min: -10, usual: 0, max: 0 }],
      changes: [],
      tables,
    });
    const { metrics } = load(slanted, { wght: 900, slnt: -7.5 }).file;

    expect(load(slanted).metrics.ascent).toBe(800);
    expect(metrics.ascent).toBe(900);
    expect(metrics.descent).toBe(-250);
    expect(metrics.lineGap).toBe(97);
    expect(metrics.xHeight).toBe(20);
    expect(metrics.capHeight).toBe(30);
    expect(metrics.italicAngle).toBe(-7.5);
    expect(metrics.stemV).toBeGreaterThan(load(slanted).file.metrics.stemV);
  });

  it("have other forms of letters in a part of the axes", () => {
    const glyphs = [...GLYPHS, { name: "H.alt", width: 710 }];
    const features = makeLayoutTable("latn", { rvrn: [], liga: [] }, [replacing(2, 5)]);
    const shaped = (range: [number, number], wght?: number) => {
      const tables = {
        GSUB: withOtherFeatures(features, [{ ranges: [range], lookups: { 0: [0] } }]),
      };
      const font = load(makeVariable({ glyphs, tables, changes: [] }), { wght });

      return font.shape("H", {})[0].glyph;
    };

    expect(shaped([0.5, 1], 900)).toBe(5);
    expect(shaped([0.5, 1], 500)).toBe(2);
    expect(shaped([0.5, 1])).toBe(2);
    // The usual look is only one of them, and can be in that part too
    expect(shaped([-1, 0.5])).toBe(5);
    expect(shaped([-1, 0.5], 900)).toBe(2);
  });

  it("have distances of their own between letters, and to their marks", () => {
    const GDEF = makeGdef(makeStore([[[0, 1, 1]]], [[-30], [50], [8]]));
    // An anchor in format 3: its place, and what changes each of its two numbers
    const anchor = (x: number, y: number, ...rows: Array<number | undefined>) =>
      subtable(3, x, y, ...rows.map(row => (row === undefined ? 0 : changeOf(row))));
    const pairs = subtable(1, coverage(2), 0x44, 0, 1, subtable(1, 2, -60, changeOf(0)));

    const marks = subtable(
      ...[1, coverage(3), coverage(2), 1],
      [...u16(1), ...u16(0), ...u16(6), ...anchor(150, 740)],
      subtable(1, anchor(350, 720, 2, 1)),
    );
    const GPOS = makeLayoutTable("latn", { kern: [0], mark: [1] }, [
      { type: 2, subtables: [pairs] },
      { type: 4, subtables: [marks] },
    ]);
    const file = makeVariable({ changes: [], tables: { GDEF, GPOS } });
    const shape = (text: string, wght: number) =>
      load(file, { wght })
        .shape(text, {})
        .map(({ advance, x = 0, y = 0 }) => [advance, x, y]);

    expect(shape("HH", 400)[0][0]).toBe(640);
    expect(shape("HH", 900)[0][0]).toBe(610);
    expect(shape("H\u0301", 400)[1]).toEqual([0, 350 - 150 - 700, -20]);
    expect(shape("H\u0301", 900)[1]).toEqual([0, 350 + 8 - 150 - 700, 30]);
  });

  it("have hints for each look", () => {
    const tables = {
      "cvt ": [100, 200, 300].flatMap(u16),
      cvar: makeCvar([
        { peak: [1], x: [10, 20, 30] },
        { peak: [1], points: [2], x: [500] },
      ]),
    };
    const hints = (wght: number) => {
      const table = fileOf(load(makeVariable({ tables }), { wght })).table("cvt ");

      return [0, 2, 4].map(at => table.i16(at));
    };

    expect(hints(400)).toEqual([100, 200, 300]);
    expect(hints(900)).toEqual([110, 220, 830]);
    expect(hints(650)).toEqual([105, 210, 565]);
  });

  it("have only this look, also in documents", () => {
    const file = extractStaticFont(makeVariable(), { wght: 900 });
    const font = loadFont(file);

    expect(extractFontAxes(file)).toEqual([]);

    const pdf = createPdf();

    drawText(addPage(pdf), { text: "H H", x: 10, y: 50 }, { font });

    const [page] = loadPdf(savePdf(pdf)).pages;
    const [{ text, box }] = extractText(page).lines;

    expect(text).toBe("H H");
    // Two letters and a space, in 12 points
    expect(box.width).toBeCloseTo(((740 * 2 + 250) * 12) / 1000);
  });

  // Viewers can cut off what is not in the box
  it("say how far all glyphs reach", () => {
    const boxOf = (font: Font) => [36, 38, 40, 42].map(at => fileOf(font).table("head").i16(at));

    expect(boxOf(load(makeVariable(), { wght: 900 }))).toEqual([40, 0, 660, 850]);
    expect(boxOf(load(makeVariable(), { wght: 650 }))).toEqual([50, 0, 650, 850]);
  });

  it("can be in a collection", () => {
    const collection = makeCollection(makeVariable());

    expect(extractFontAxes(collection, { face: 1 })).toHaveLength(1);
    expect(loadFont(extractStaticFont(collection, { wght: 900 }, { face: 1 })).name).toBe(
      "TestFont_900wght",
    );
    expect(() => extractStaticFont(collection, {}, { face: 2 })).toThrow("2 fonts");
  });

  // `slice()` of a `Buffer` gives no copy
  it("leave the file as it is", () => {
    const file = Buffer.from(makeVariable({ tables: { "cvt ": u16(100), cvar: HINTS } }));
    const before = file.toString("hex");

    expect(load(file, { wght: 900 }).name).toBe("TestFont_900wght");
    expect(file.toString("hex")).toBe(before);
    expect(load(file.buffer.slice(file.byteOffset, file.byteOffset + file.length)).name).toBe(
      "TestFont",
    );
  });

  // An `ArrayBuffer` was taken as it is, so the numbers changed in the file of the caller
  it("leave the file as it is, also in an ArrayBuffer", () => {
    const file = new Uint8Array(makeVariable({ tables: { cvar: HINTS } })).buffer;
    const before = file.slice(0);

    load(file, { wght: 900 });

    expect(new Uint8Array(file)).toEqual(new Uint8Array(before));
  });

  it("have to be font files", () => {
    const text = new TextEncoder().encode("This is a text, and not a font");

    for (const read of [extractFontAxes, (file: Uint8Array) => extractStaticFont(file, {})]) {
      expect(errorOf(() => read(text))).toBe(
        "invalid-file: This is not a font file in the format TTF, OTF, TTC or WOFF",
      );
      expect(errorOf(() => read(new Uint8Array(0)))).toContain("This is not a font file");
    }
  });

  it("do not take forever if they are damaged", () => {
    const ring = GLYPHS.map((glyph, i) =>
      i < 2 ? glyph : { ...glyph, box: undefined, parts: [2, 3, 4] },
    );
    const nested = load(makeVariable({ glyphs: ring, changes: [] }), { wght: 900 });

    expect(partsOf(nested, 2)).toHaveLength(3);

    // Thousands of changes for a glyph with thousands of points
    const gvar = makeGvar(1, [[], [], [BOLD]]);
    const glyf = [...u16(1), ...Array.from({ length: 8 }, () => 0), 0xff, 0xf0, 0, 0];

    glyf.push(...Array.from({ length: 256 }, () => [0x39, 0xff]).flat());

    const long = makeVariable({
      tables: {
        glyf,
        loca: [0, 0, 0, glyf.length].flatMap(at => [0, 0, ...u16(at)]),
        gvar: gvar.map((byte, i) => (i === 36 ? 0x0f : i === 37 ? 0xff : byte)),
      },
    });

    expect(errorOf(() => load(long, { wght: 900 }))).toContain("more data than a font can have");
  });
});
