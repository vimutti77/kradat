import {
  type GlyphSource,
  joinTables,
  makeCollection,
  makeTrueType,
  trueTypeTables,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { deflate } from "../syntax/flate";
import { Binary, u16, u32 } from "./binary";
import { readTables, writeTables } from "./sfnt";
import { TrueTypeFont } from "./truetype";
import { subsetTrueType } from "./truetype-subset";

const GLYPHS: GlyphSource[] = [
  { name: ".notdef", width: 500, box: [50, 0, 450, 700] },
  { name: "space", chars: " \u00a0", width: 250 },
  { name: "A", chars: "A", width: 600, box: [10, 0, 590, 700] },
  { name: "acute", chars: "´", width: 300, box: [100, 750, 200, 850] },
  { name: "Aacute", chars: "Á", width: 600, parts: [2, 3] },
  { name: "H", chars: "H", width: 700, box: [60, 0, 640, 720] },
  { name: "smile", chars: "😀", width: 1000, box: [0, 0, 1000, 800] },
  { name: "x", chars: "x", width: 480, box: [20, 0, 460, 510] },
];

const outlineOf = (font: TrueTypeFont, glyph: number): number[] => [...font.glyphData(glyph)];

const words = (...values: number[]): number[] => values.flatMap(value => [...u16(value)]);
const longs = (...values: number[]): number[] => values.flatMap(value => [...u32(value)]);

/** A subtable of format 4 with these segments */
const format4 = (segments: Array<[start: number, end: number, delta: number]>): number[] => [
  ...[4, 0, 0, segments.length * 2, 0, 0, 0].flatMap(u16),
  ...segments.flatMap(([, end]) => u16(end)),
  ...u16(0),
  ...segments.flatMap(([start]) => u16(start)),
  ...segments.flatMap(([, , delta]) => u16(delta)),
  ...segments.flatMap(() => u16(0)),
];

describe("TrueType fonts", () => {
  const font = TrueTypeFont.read(makeTrueType(GLYPHS));

  it("tell the glyphs of characters and names", () => {
    expect(font.glyphCount).toBe(8);
    expect(font.name).toBe("TestFont");
    expect(font.glyphOf(0x41)).toBe(2);
    expect(font.glyphOf(0x1f600)).toBe(6);
    expect(font.glyphOf(0x42)).toBe(0);
    expect(font.glyphNamed("Aacute")).toBe(4);
    expect(font.glyphNamed("nothing")).toBe(0);
  });

  it("tell the text of glyphs", () => {
    expect(font.textOf(2)).toBe("A");
    expect(font.textOf(1)).toBe(" ");
    expect(font.textOf(0)).toBeUndefined();
  });

  it("have measures in thousandths", () => {
    expect(font.width(2)).toBe(600);
    expect(font.metrics).toEqual({
      ascent: 800,
      descent: -200,
      lineGap: 90,
      capHeight: 720,
      xHeight: 510,
      bbox: [-100, -200, 1100, 900],
      italicAngle: 0,
      stemV: 88,
      fixedPitch: false,
    });
  });

  it("share the last width in fonts of fixed pitch", () => {
    const tables = trueTypeTables(GLYPHS);

    tables.hhea.splice(34, 2, ...u16(1));

    expect(TrueTypeFont.read(joinTables(tables)).width(5)).toBe(500);
  });

  it("find characters in every format of the table for them", () => {
    const cases: Array<[number[], number, number]> = [
      // Up to U+FFFF, in ranges
      [
        format4([
          [0x41, 0x42, (2 - 0x41) & 0xffff],
          [0xffff, 0xffff, 1],
        ]),
        0x42,
        3,
      ],
      // One byte for each character
      [
        [
          ...u16(0),
          ...u16(262),
          ...u16(0),
          ...Array.from({ length: 256 }, (_, i) => (i === 65 ? 2 : 0)),
        ],
        65,
        2,
      ],
      // One range
      [[6, 0, 0, 0x41, 2, 5, 6].flatMap(u16), 0x42, 6],
      [
        [...u16(10), ...u16(0), ...u32(0), ...u32(0), ...u32(0x1f600), ...u32(1), ...u16(6)],
        0x1f600,
        6,
      ],
      // The same glyph for all
      [
        [
          ...u16(13),
          ...u16(0),
          ...u32(0),
          ...u32(0),
          ...u32(1),
          ...u32(0x41),
          ...u32(0x5a),
          ...u32(7),
        ],
        0x5a,
        7,
      ],
    ];

    for (const [data, code, glyph] of cases) {
      const other = TrueTypeFont.read(makeTrueType(GLYPHS, [[3, 1, data]]));

      expect(other.glyphOf(code)).toBe(glyph);
    }
  });

  it("have no character U+FFFF", () => {
    const cmap = format4([[0xffff, 0xffff, 1]]);

    expect(TrueTypeFont.read(makeTrueType(GLYPHS, [[3, 1, cmap]])).cmap.unicode).toBeUndefined();
  });

  it("have symbols from U+F000 on", () => {
    const cmap = format4([[0xf041, 0xf041, (2 - 0xf041) & 0xffff]]);

    expect(TrueTypeFont.read(makeTrueType(GLYPHS, [[3, 0, cmap]])).glyphOf(0x41)).toBe(2);
  });

  it("can be in a collection", () => {
    const collection = makeCollection(makeTrueType(GLYPHS));

    expect(TrueTypeFont.read(collection, 1).glyphOf(0x41)).toBe(2);
    expect(() => TrueTypeFont.read(collection, 2)).toThrow("The font collection has 2 fonts");
  });

  it("are written as what their outlines are", () => {
    const start = (tag: string) => new Binary(writeTables([[tag, new Uint8Array(4)]])).u32(0);

    expect(start("glyf")).toBe(0x00010000);
    expect(start("CFF ")).toBe(0x4f54544f);
  });

  it("can be compressed as WOFF", () => {
    const tables = Object.entries(trueTypeTables(GLYPHS)).map(([tag, data]) => {
      const packed = deflate(Uint8Array.from(data));

      return { tag, size: data.length, data: packed.length < data.length ? [...packed] : data };
    });
    const header = [...u32(0x774f4646), ...u32(0), ...u32(0), ...u16(tables.length)];
    let at = 44 + tables.length * 20;

    header.push(...Array.from({ length: 30 }, () => 0));

    for (const { tag, size, data } of tables) {
      header.push(...Array.from(tag.padEnd(4), char => char.charCodeAt(0)));
      header.push(...u32(at), ...u32(data.length), ...u32(size), ...u32(0));
      at += data.length;
    }

    const woff = TrueTypeFont.read(
      Uint8Array.from([...header, ...tables.flatMap(({ data }) => data)]),
    );

    expect(woff.glyphOf(0x41)).toBe(2);
    expect(outlineOf(woff, 2)).toEqual(outlineOf(font, 2));
  });

  // Emoji with only a colored picture were empty in the file, and nobody heard of it
  it("do not have letters that are only colored pictures", () => {
    const smile = 6;
    const range = words(smile, smile);
    const zeros = (count: number): number[] => Array.from({ length: count }, () => 0);
    const tables: Record<string, number[]> = {
      // Version 0, and version 1 with a list of its own
      COLR: [...words(0, 1), ...longs(14, 0), ...words(0), ...words(smile, 0, 1)],
      COLR1: [
        ...words(1, 0),
        ...longs(0, 0),
        ...words(0),
        ...longs(18),
        ...longs(1),
        ...words(smile),
        ...longs(9),
      ],
      "SVG ": [...words(0), ...longs(10, 0), ...words(1), ...range, ...longs(14, 0)],
      sbix: [
        ...words(1, 1),
        ...longs(1, 12),
        ...words(20, 72),
        ...GLYPHS.flatMap((_, glyph) => longs(glyph <= smile ? 100 : 200)),
        ...longs(200),
      ],
      CBLC: [...longs(0x30000, 1), ...longs(56, 0, 1), ...zeros(36), ...range, ...longs(0)],
    };
    const outlines = trueTypeTables(GLYPHS);
    const pictures = trueTypeTables(
      GLYPHS.map(({ box, ...glyph }, i) => (i === smile ? glyph : { ...glyph, box })),
    );

    for (const [name, table] of Object.entries(tables)) {
      const read = (others: Record<string, number[]>): TrueTypeFont =>
        TrueTypeFont.read(joinTables({ ...others, [name.slice(0, 4)]: table }));
      const [drawn, colored] = [read(outlines), read(pictures)];

      expect([name, drawn.isColored(smile), drawn.isColored(2)]).toEqual([name, true, false]);
      expect([name, drawn.glyphOf(0x1f600), drawn.glyphOf(0x41)]).toEqual([name, smile, 2]);
      expect([name, colored.glyphOf(0x1f600), colored.glyphOf(0x41)]).toEqual([name, 0, 2]);
      // The space has no outline either, but no picture
      expect(colored.glyphOf(0x20)).toBe(1);
    }

    const { glyf: _, loca: __, ...others } = outlines;

    expect(() => TrueTypeFont.read(joinTables({ ...others, CBLC: tables.CBLC })).check()).toThrow(
      "only has colored pictures for its letters",
    );
  });

  it("say what is wrong with a file", () => {
    expect(() => TrueTypeFont.read(Uint8Array.from(u32(0x774f4632)))).toThrow(
      "loadFont(decompressWoff2(file))",
    );

    const { glyf: _, ...tables } = trueTypeTables(GLYPHS);
    const checkWith = (changed: object) => (): void =>
      TrueTypeFont.read(joinTables({ ...tables, ...changed })).check();

    expect(checkWith({ CFF2: [2, 0] })).toThrow("loadFont(extractStaticFont(file, ");

    expect(checkWith({})).toThrow("missing or too short: glyf");
    // Writing the document failed only at the end, because the numbers to change were not there
    expect(checkWith({ glyf: [0], head: tables.head.slice(0, 40) })).toThrow("too short: head");
  });
});

describe("subsets of TrueType fonts", () => {
  const font = TrueTypeFont.read(makeTrueType(GLYPHS));

  it("have the glyphs in the given order", () => {
    const subset = TrueTypeFont.read(subsetTrueType(font, [0, 7, 2, 7]));

    expect(subset.glyphCount).toBe(4);
    expect([0, 1, 2, 3].map(glyph => subset.width(glyph))).toEqual([500, 480, 600, 480]);
    expect(outlineOf(subset, 1)).toEqual(outlineOf(font, 7));
    expect(outlineOf(subset, 2)).toEqual(outlineOf(font, 2));
    expect(outlineOf(subset, 3)).toEqual(outlineOf(font, 7));
    expect(subset.leftBearing(1)).toBe(20);
  });

  it("have the parts of composite glyphs", () => {
    const subset = TrueTypeFont.read(subsetTrueType(font, [0, 4]));
    const composite = new Binary(subset.glyphData(1));

    expect(subset.glyphCount).toBe(4);
    // The numbers of the parts, which are now at the end
    expect([composite.u16(12), composite.u16(20)]).toEqual([2, 3]);
    expect(outlineOf(subset, 2)).toEqual(outlineOf(font, 2));
    expect(outlineOf(subset, 3)).toEqual(outlineOf(font, 3));
  });

  it("do not change the font they are made of", () => {
    const before = outlineOf(font, 4);

    subsetTrueType(font, [0, 4]);

    expect(outlineOf(font, 4)).toEqual(before);
  });

  it("have checksums that add up", () => {
    const file = subsetTrueType(font, [0, 2]);
    const words = new Binary(file);
    let sum = 0;

    for (let at = 0; at < file.length; at += 4) {
      sum = (sum + words.u32(at)) >>> 0;
    }

    expect(sum).toBe(0xb1b0afba);
  });

  it("have long offsets if they need them", () => {
    const big = new Uint8Array(140_000);

    big.set(u16(1));

    const tables = readTables(makeTrueType(GLYPHS));

    tables.set("glyf", new Binary(big));
    tables.set("loca", new Binary(Uint8Array.from([0, 70_000, 140_000].flatMap(u32))));

    const subset = TrueTypeFont.read(subsetTrueType(new TrueTypeFont(tables), [0, 1]));

    expect(subset.table("head").u16(50)).toBe(1);
    expect(subset.glyphData(1).length).toBe(70_000);
  });
});

describe("font tables", () => {
  it("are sorted and padded", () => {
    const file = writeTables([
      ["prep", Uint8Array.of(1, 2, 3)],
      ["cvt ", Uint8Array.of(4)],
    ]);
    const tables = readTables(file);

    expect([...tables.keys()]).toEqual(["cvt ", "prep"]);
    expect([...tables.get("prep")!.bytes]).toEqual([1, 2, 3]);
    expect(file.length % 4).toBe(0);
  });
});
