import {
  type AxisSource,
  type Cff2Source,
  joinTables,
  makeCff2,
  makeFvar,
  makeHvar,
  makeRegions,
  makeStore,
  trueTypeTables,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { createPdf } from "../../document/create";
import { loadPdf } from "../../document/load";
import { addPage } from "../../document/pages";
import { savePdf } from "../../document/save";
import { drawText } from "../../graphics/draw-text";
import type { PdfError } from "../../syntax/errors";
import { extractText } from "../../text/extract-text";
import { u16, u32 } from "../binary";
import { DictOp } from "../cff";
import { loadFont } from "../font";
import type { TrueTypeFont } from "../truetype";
import { Op } from "./cff2-outline";
import { extractStaticFont } from "./variable-font";

const WEIGHT: AxisSource = { tag: "wght", min: 0, usual: 0, max: 100 };
/** Changes that count most for the boldest letters, and some for those in the middle */
const REGIONS = [[[0, 1, 1]], [[0, 0.5, 1]]] as const;

const NAMES = new Map<number, string>(Object.entries(Op).map(([name, op]) => [op, name]));
const { HintMask, CntrMask, Escape, ShortInt } = Op;

/** An outline from numbers and operators. Numbers that are not whole have 16 bits after the point */
const program = (...items: Array<number | keyof typeof Op>): number[] =>
  items.flatMap(item => {
    if (typeof item === "string") {
      const op = Op[item];

      return op >= 0x0c00 ? [Escape, op & 0xff] : [op];
    }

    const bits = Math.round(item * 0x10000);

    return Number.isInteger(item)
      ? [ShortInt, (item >> 8) & 0xff, item & 0xff]
      : [255, (bits >> 24) & 0xff, (bits >> 16) & 0xff, (bits >> 8) & 0xff, bits & 0xff];
  });

/** An outline as text, with a line for each operator */
function linesOf(code: Uint8Array): string[] {
  const lines: string[] = [];
  let numbers: number[] = [];
  let stems = 0;

  for (let at = 0; at < code.length;) {
    const byte = code[at++];

    if (byte === ShortInt) {
      numbers.push(((code[at] << 24) | (code[at + 1] << 16)) >> 16);
      at += 2;
    } else if (byte >= 32) {
      // The largest numbers have to be in the form above
      expect(byte).toBeLessThan(255);
      numbers.push(
        byte < 247
          ? byte - 139
          : byte < 251
            ? (byte - 247) * 256 + code[at++] + 108
            : -(byte - 251) * 256 - code[at++] - 108,
      );
    } else {
      stems += /Stem/.test(NAMES.get(byte)!) ? numbers.length >> 1 : 0;

      const size = byte === HintMask || byte === CntrMask ? (stems + 7) >> 3 : 0;
      const bits = Array.from(code.subarray(at, at + size), bits => bits.toString(2));

      // The older format has room for no more
      expect(numbers.length).toBeLessThan(49);
      lines.push([...numbers, NAMES.get(byte), ...bits].join(" "));
      numbers = [];
      at += size;
    }
  }

  return lines;
}

const makeFont = (source: Cff2Source, tables: Record<string, number[]> = {}): Uint8Array => {
  const {
    glyf: _glyf,
    loca: _loca,
    ...others
  } = trueTypeTables(
    source.glyphs.map((_, i) => ({ chars: i ? String.fromCharCode(64 + i) : "", width: 500 + i })),
  );

  return joinTables({
    ...others,
    fvar: makeFvar([WEIGHT]),
    CFF2: makeCff2({ store: makeRegions(REGIONS), ...source }),
    ...tables,
  });
};

const load = (file: Uint8Array, wght?: number): TrueTypeFont =>
  loadFont(extractStaticFont(file, { wght })).file as TrueTypeFont;

/** How many numbers a line has, and one for the operator */
const countOf = (line: string): number => line.split(" ").length;

/** What an outline is in the older format */
const converted = (outline: number[], wght = 0, source: Partial<Cff2Source> = {}): string[] => {
  const font = load(makeFont({ glyphs: [[], outline], ...source }), wght);

  return linesOf(font.cff!.outline(1).data);
};

/** The same without its beginning and its end */
const drawn = (...items: Parameters<typeof program>): string[] => {
  const lines = converted(program(0, "HMoveTo", ...items));

  expect(lines[0]).toBe("501 0 HMoveTo");
  expect(lines.at(-1)).toBe("EndChar");

  return lines.slice(1, -1);
};

function errorOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return `${(error as PdfError).code}: ${(error as Error).message}`;
  }

  return "";
}

describe("CFF2 fonts", () => {
  it("have the look that is asked for", () => {
    // Two numbers, two changes for each of them, and how many numbers there are
    const outline = program(...[60, 10, -20, 5, 0, 40, 2], "Blend", "RMoveTo", 100, "HLineTo");

    expect(converted(outline)).toEqual(["501 60 10 RMoveTo", "100 HLineTo", "EndChar"]);
    expect(converted(outline, 100)[0]).toBe("501 40 10 RMoveTo");
    expect(converted(outline, 50)[0]).toBe("501 55 50 RMoveTo");
  });

  it("can use other parts of the variations", () => {
    const store = makeRegions(REGIONS, [[0], [1], [0, 1]]);
    const number = (value: number) => [ShortInt, value >> 8, value & 0xff];
    const inDict = [...number(1), DictOp.VariationIndex];
    const outline = program(10, 20, 1, "Blend", "HMoveTo");
    const other = program(2, "VariationIndex", 10, 20, 40, 1, "Blend", "HMoveTo");

    expect(converted(outline, 50, { store })[0]).toBe("501 20 HMoveTo");
    expect(converted(outline, 50, { store, hints: inDict })[0]).toBe("501 30 HMoveTo");
    expect(converted(other, 50, { store, hints: inDict })[0]).toBe("501 60 HMoveTo");
  });

  it("round the points, and not the steps between them", () => {
    const steps = Array.from({ length: 10 }, () => [0.4, 1.4]).flat();

    // The end is at 4,14 and not at 0,10
    expect(drawn(...steps, "RLineTo")).toEqual([
      "1 VLineTo",
      "1 2 RLineTo",
      "1 VLineTo",
      "1 2 RLineTo",
      "1 VLineTo",
      "1 VLineTo",
      "1 2 RLineTo",
      "1 VLineTo",
      "1 2 RLineTo",
      "1 VLineTo",
    ]);
  });

  it("have numbers of all sizes", () => {
    // From -107 to 107 a number has one byte, and up to 1131 two
    const numbers = [
      ...[246, 247, 0, 250, 255, 251, 0, 254, 255, 32],
      ...[
        [ShortInt, 0x04, 0x6c],
        [ShortInt, 0xfb, 0x94],
        [ShortInt, 0x80, 0x00],
      ].flat(),
    ];
    const outline = [...program(0, "HMoveTo"), ...numbers, Op.HLineTo];
    const { data } = load(makeFont({ glyphs: [[], outline] })).cff!.outline(1);

    expect(linesOf(data)[1]).toBe("107 108 1131 -108 -1131 -107 1132 -1132 -32768 HLineTo");
    expect(Array.from(data.subarray(4, -1))).toEqual([...numbers, Op.HLineTo]);
    // 16 bits before and after the point, in the outline of the font only
    expect(drawn(-1000.5, 1.25, 300.75, "HLineTo")).toEqual(["-1000 1 300 HLineTo"]);
  });

  it("have lines and curves of all kinds", () => {
    expect(drawn(1, 2, 3, "HLineTo", 4, 5, "VLineTo")).toEqual(["1 2 3 4 5 HLineTo"]);
    expect(drawn(...[1, 2, 3, 4, 5, 6, 7, 8], "RCurveLine")).toEqual([
      "1 2 3 4 5 6 RRCurveTo",
      "7 8 RLineTo",
    ]);
    expect(drawn(...[1, 2, 3, 4, 5, 6, 7, 8], "RLineCurve")).toEqual([
      "1 2 RLineTo",
      "3 4 5 6 7 8 RRCurveTo",
    ]);
    expect(drawn(1, 2, 3, 4, 5, 6, 7, 8, "HHCurveTo")).toEqual(["1 2 3 4 5 6 7 8 HHCurveTo"]);
    expect(drawn(1, 2, 3, 4, 5, 6, 7, 8, "VVCurveTo")).toEqual(["1 2 3 4 5 6 7 8 VVCurveTo"]);
    expect(drawn(1, 2, 3, 4, 5, 6, 7, 8, "HVCurveTo")).toEqual(["1 2 3 4 5 6 7 8 HVCurveTo"]);
    expect(drawn(1, 2, 3, 4, 5, 6, 7, 8, "VHCurveTo")).toEqual(["1 2 3 4 5 6 7 8 VHCurveTo"]);
    expect(drawn(...Array.from({ length: 12 }, (_, i) => i + 1), "HVCurveTo")).toEqual([
      "1 2 3 4 5 6 7 8 9 10 11 12 HVCurveTo",
    ]);
    // With one number more, the first or the last curve is not straight at one of its ends
    expect(drawn(9, 1, 2, 3, 4, 5, 6, 7, 8, "HHCurveTo")).toEqual([
      "1 9 2 3 4 0 RRCurveTo",
      "5 6 7 8 HHCurveTo",
    ]);
    expect(drawn(9, 1, 2, 3, 4, "VVCurveTo")).toEqual(["9 1 2 3 0 4 RRCurveTo"]);
    expect(drawn(1, 2, 3, 4, 5, 6, 7, 8, 9, "HVCurveTo")).toEqual([
      "1 2 3 4 HVCurveTo",
      "0 5 6 7 8 9 RRCurveTo",
    ]);
    expect(drawn(1, 2, 3, 4, 9, "VHCurveTo")).toEqual(["0 1 2 3 4 9 RRCurveTo"]);
  });

  it("have flat curves", () => {
    expect(drawn(1, 2, 3, 4, 5, 6, 7, "HFlex")).toEqual(["1 2 3 4 5 6 -3 7 HHCurveTo"]);
    expect(drawn(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 50, "Flex")).toEqual([
      "1 2 3 4 5 6 7 8 9 10 11 12 RRCurveTo",
    ]);
    // It ends as high as it began
    expect(drawn(1, 2, 3, 4, 5, 6, 7, 8, 9, "HFlex1")).toEqual([
      "1 2 3 4 5 0 6 0 7 8 9 -14 RRCurveTo",
    ]);
    expect(drawn(10, 2, 30, 4, 5, 6, 7, 8, 9, 10, 11, "Flex1")).toEqual([
      "10 2 30 4 5 6 7 8 9 10 11 -30 RRCurveTo",
    ]);
    expect(drawn(1, 20, 3, 4, 5, 6, 7, 8, 9, 10, 11, "Flex1")).toEqual([
      "1 20 3 4 5 6 7 8 9 10 -25 11 RRCurveTo",
    ]);
    // As far to the side as up
    expect(drawn(1, 2, 3, 4, 5, 6, 7, 8, 9, 5, 11, "Flex1")).toEqual([
      "1 2 3 4 5 6 7 8 9 5 -25 11 RRCurveTo",
    ]);
  });

  it("can have more numbers for an operator than the older format", () => {
    const steps = Array.from({ length: 50 }, (_, i) => i + 1);
    const [first, second] = drawn(...steps, ...steps, "RLineTo");

    expect(first.split(" ")).toHaveLength(49);
    expect(second.split(" ")).toHaveLength(49);
    expect(first.startsWith("1 2 3 4")).toBe(true);
    expect(second.startsWith("49 50 1 2")).toBe(true);
    expect(drawn(...steps, "HLineTo").map(countOf)).toEqual([49, 3]);
    expect(drawn(...steps, ...steps.slice(0, 10), "HVCurveTo").map(countOf)).toEqual([49, 13]);
    expect(drawn(...steps, 1, 2, 3, 4, "RRCurveTo").map(countOf)).toEqual([49, 7]);
  });

  it("keep their hints", () => {
    // With the vertical one there are 32, which have four bytes in a mask
    const stems = Array.from({ length: 31 }, () => [10, 5]).flat();
    const bits = [0xff, 0x80, 0x01, 0x40];
    const outline = [
      ...program(...stems, "HStemHm", 20.4, 30.4),
      ...[HintMask, ...bits],
      ...program(5, "HMoveTo", 10, "HLineTo"),
      ...[HintMask, ...bits],
      ...program(10, "VLineTo"),
    ];
    const [first, second, vertical, mask, ...others] = converted(outline);

    // The width takes a place, and what follows starts from 0 again: 23 stems are 345 high
    expect(first).toBe(`501 ${"10 5 ".repeat(23)}HStemHm`);
    expect(second).toBe(`355 5 ${"10 5 ".repeat(7)}HStemHm`);
    expect(vertical).toBe("20 31 VStemHm");
    expect(mask).toBe("HintMask 11111111 10000000 1 1000000");
    expect(others).toEqual([
      "5 HMoveTo",
      "10 HLineTo",
      "HintMask 11111111 10000000 1 1000000",
      "10 VLineTo",
      "EndChar",
    ]);
  });

  it("have hints for the whole font, for each look", () => {
    const [BlueValues, StdHW, BlueScale] = [6, 10, 9];
    const number = (value: number) => [29, 0, 0, value >> 8, value & 0xff];
    const hints = [
      // -10 and 10 (as steps), and what changes in both regions
      ...[...[0, 10, 3, 0, 4, 0, 2].flatMap(number), DictOp.Blend, BlueValues],
      ...[...number(80), StdHW],
      // 0.0375, and 0.01 less for the boldest
      ...[...[30, 0xa0, 0x37, 0x5f], ...[30, 0xe0, 0xa0, 0x1f], ...[0, 1].flatMap(number)],
      ...[DictOp.Blend, Escape, BlueScale],
    ];
    const [group] = load(makeFont({ glyphs: [[], program(1, "HMoveTo")], hints }), 50).cff!.groups;

    // 1.5 and 13.5, where the second one is a step from the first
    expect(group.hints.get(BlueValues)?.values).toEqual([2, 12]);
    expect(group.hints.get(StdHW)?.values).toEqual([80]);
    expect(group.hints.get(0x0c00 + BlueScale)?.values[0]).toBeCloseTo(0.0325, 6);
  });

  it("get their widths from another table", () => {
    const HVAR = makeHvar(makeStore([[[0, 1, 1]]], [[0], [99]]));
    const file = makeFont({ glyphs: [[], []] }, { HVAR });

    expect(load(file, 100).advance(1)).toBe(600);
    expect(linesOf(load(file, 100).cff!.outline(1).data)).toEqual(["600 EndChar"]);
    // Without the table, all looks have the same
    expect(load(makeFont({ glyphs: [[], []] }), 100).advance(1)).toBe(501);
  });

  it("can have subroutines", () => {
    // The numbers that a subroutine leaves are for what follows
    const subrs = [program(3, "HMoveTo", 6), program(-106, "CallGlobalSubr")];
    const globalSubrs = [program(1), program(8, 9)];

    expect(converted(program(-107, "CallSubr", 7, "HLineTo"), 0, { subrs })).toEqual([
      "501 3 HMoveTo",
      "6 7 HLineTo",
      "EndChar",
    ]);
    expect(converted(program(-106, "CallSubr", "RMoveTo"), 0, { subrs, globalSubrs })).toEqual([
      "501 8 9 RMoveTo",
      "EndChar",
    ]);
  });

  it("can have groups of glyphs", () => {
    const StdHW = 10;
    const outline = program(-107, "CallSubr", "HMoveTo");
    const hints = (value: number) => [139 + value, StdHW];
    // The last group is not there, so its glyph gets the one before
    const selects = [
      // The number for each glyph, or ranges: where they start, their group, and at last the end
      [0, 0, 2, 1, 9],
      [3, ...u16(4), ...[0, 2, 1, 9].flatMap((group, glyph) => [...u16(glyph), group]), ...u16(4)],
      [
        ...[4, ...u32(4)],
        ...[0, 2, 1, 9].flatMap((group, glyph) => [...u32(glyph), ...u16(group)]),
        ...u32(4),
      ],
    ];

    for (const select of selects) {
      const file = makeFont({
        glyphs: [[], outline, outline, outline],
        ...{ subrs: [program(5)], hints: hints(50) },
        others: [
          { subrs: [program(6)], hints: hints(60) },
          { subrs: [program(7)], hints: hints(70) },
        ],
        select,
      });
      const cff = load(file).cff!;

      expect([1, 2, 3].map(glyph => linesOf(cff.outline(glyph).data)[0])).toEqual([
        "501 7 HMoveTo",
        "502 6 HMoveTo",
        "503 7 HMoveTo",
      ]);
      expect(
        [0, 1, 2, 3].map(glyph => cff.groups[cff.groupOf(glyph)].hints.get(StdHW)?.values),
      ).toEqual([[50], [70], [60], [70]]);
    }
  });

  it("can be in documents", () => {
    const file = makeFont({ glyphs: [[], program(5, 10, 0, 1, "Blend", "HMoveTo", 9, "HLineTo")] });
    const pdf = createPdf();

    drawText(
      addPage(pdf),
      { text: "A", x: 10, y: 50 },
      { font: loadFont(extractStaticFont(file, { wght: 100 })) },
    );

    const [{ text, box }] = extractText(loadPdf(savePdf(pdf)).pages[0]).lines;

    expect(text).toBe("A");
    expect(box.width).toBeCloseTo((501 * 12) / 1000);
    expect(() => loadFont(file)).toThrow("loadFont(extractStaticFont(file, ");
  });

  // Viewers can cut off what is not in the box
  it("say how far all glyphs reach", () => {
    const outlines = [
      [],
      program(-20, 5, "RMoveTo", 300, 20, 0, 1, "Blend", "HLineTo"),
      program(700.6, "VMoveTo", 10, "HLineTo"),
    ];
    const font = load(makeFont({ glyphs: outlines }), 100);
    const head = font.table("head");

    expect([36, 38, 40, 42].map(at => head.i16(at))).toEqual([-20, 5, 300, 701]);
    expect(font.cff!.metrics.bbox).toEqual([-20, 5, 300, 701]);
  });

  it("say that they are damaged", () => {
    const file = makeFont({ glyphs: [[], program(1, "HMoveTo")] });
    const isEmpty = makeFont({ glyphs: [] });
    // It calls itself twice, and each of these does so again
    const endless = program(
      -107,
      "CallSubr",
      -107,
      "CallSubr",
      ...Array.from({ length: 400 }, () => 1),
    );

    expect(errorOf(() => load(isEmpty))).toBe(
      "invalid-file: The font file is damaged: it has no outlines",
    );
    expect(errorOf(() => converted(endless, 0, { subrs: [endless] }))).toContain("too long");
    // Once is not too long, but the format has only ten levels
    expect(
      converted(program(0, "HMoveTo", -107, "CallSubr"), 0, {
        subrs: [program(1, "HLineTo", -107, "CallSubr")],
      }),
    ).toHaveLength(12);
    // Fewer numbers than it says
    expect(converted(program(1, 2, 50, "Blend", "RMoveTo"))).toEqual([
      "501 1 2 RMoveTo",
      "EndChar",
    ]);
    expect(load(file).name).toBe("TestFont");
  });
});
