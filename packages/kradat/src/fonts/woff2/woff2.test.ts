import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { brotliCompressSync } from "node:zlib";

import { COLLECTION, type Glyph, GLYPHS, OUTLINES } from "../../../fixtures/woff2/make-fonts";
import { createPdf } from "../../document/create";
import { addPage } from "../../document/pages";
import { drawText } from "../../graphics/draw-text";
import { PdfError } from "../../syntax/errors";
import { loadFont } from "../font";
import { decompressWoff2 } from "./woff2";

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(`packages/kradat/fixtures/woff2/${name}.woff2`));

const viewOf = ({ buffer, byteOffset, length }: Uint8Array): DataView =>
  new DataView(buffer, byteOffset, length);

type Tables = Record<string, Uint8Array>;

/** The tables of a font, which starts here in the file */
function readTables(file: Uint8Array, start = 0): Tables {
  const view = viewOf(file);
  const tables: Tables = {};

  for (let i = 0; i < view.getUint16(start + 4); i++) {
    const entry = start + 12 + i * 16;
    const place = view.getUint32(entry + 8);
    const tag = String.fromCharCode(...file.subarray(entry, entry + 4));

    expect(place % 4).toBe(0);
    tables[tag.trim()] = file.subarray(place, place + view.getUint32(entry + 12));
  }

  return tables;
}

const sumOf = (file: Uint8Array): number => {
  const view = viewOf(file);
  let sum = 0;

  for (let at = 0; at < file.length; at += 4) {
    sum = (sum + view.getUint32(at)) >>> 0;
  }

  return sum;
};

const glyphAt = ({ glyf, loca }: Tables, glyph: number): Uint8Array => {
  const places = viewOf(loca);

  return glyf.subarray(places.getUint16(glyph * 2) * 2, places.getUint16(glyph * 2 + 2) * 2);
};

/** Read a glyph with an outline of its own, in all ways that fonts have to save room. */
function readGlyph(glyph: Uint8Array): Glyph & { hasOverlap: boolean } {
  const view = viewOf(glyph);
  let at = 10 + view.getInt16(0) * 2;
  const ends = Array.from({ length: view.getInt16(0) }, (_, i) => view.getUint16(10 + i * 2));
  const count = ends[ends.length - 1] + 1;
  const length = view.getUint16(at);
  const instructions = [...glyph.subarray(at + 2, at + 2 + length)];
  const flags: number[] = [];

  at += 2 + length;

  while (flags.length < count) {
    const flag = glyph[at++];
    const times = (flag & 8) === 0 ? 1 : glyph[at++] + 1;

    flags.push(...Array.from({ length: times }, () => flag));
  }

  const [xs, ys] = [0, 1].map(axis =>
    flags.map(flag => {
      const [isShort, isSame] = [(flag & (2 << axis)) !== 0, (flag & (16 << axis)) !== 0];

      if (isShort) {
        return isSame ? glyph[at++] : -glyph[at++];
      }

      at += isSame ? 0 : 2;

      return isSame ? 0 : view.getInt16(at - 2);
    }),
  );

  return {
    contours: ends.map((end, i) =>
      flags
        .map((flag, i): [number, number, boolean] => [xs[i], ys[i], (flag & 1) !== 0])
        .slice(i === 0 ? 0 : ends[i - 1] + 1, end + 1),
    ),
    box: [2, 4, 6, 8].map(at => view.getInt16(at)),
    instructions,
    hasOverlap: (flags[0] & 0x40) !== 0,
  };
}

/** `-0` is not the same as 0 for tests */
const plain = ({ contours, box, instructions = [] }: Glyph) => ({
  ...{ box, instructions },
  contours: contours.map(points => points.map(([x, y, isOnCurve]) => [x + 0, y + 0, isOnCurve])),
});

/** Bit 11 says that the font was packed */
const withoutSum = (head: Uint8Array | number[]): number[] =>
  [...head].map((byte, i) => (i >= 8 && i < 12 ? 0 : i === 16 ? byte | 8 : byte));

function checkTables(tables: Tables, expected: Record<string, number[]>): void {
  expect(Object.keys(tables)).toEqual(Object.keys(expected).sort());

  for (const [name, data] of Object.entries(expected)) {
    if (name === "head") {
      expect(withoutSum(tables.head)).toEqual(withoutSum(data));
    } else if (name !== "glyf" && name !== "loca") {
      expect([...tables[name]]).toEqual(data);
    }
  }

  for (const [i, glyph] of GLYPHS.entries()) {
    const found = glyphAt(tables, i);

    if (glyph === undefined) {
      expect(found).toHaveLength(0);
    } else if (Array.isArray(glyph)) {
      expect([...found.subarray(0, glyph.length)]).toEqual(glyph);
    } else {
      expect(plain(readGlyph(found))).toEqual(plain(glyph));
    }
  }
}

const u16 = (...values: number[]): number[] => values.flatMap(value => [value >> 8, value & 0xff]);
const u32 = (...values: number[]): number[] =>
  values.flatMap(value => u16(value >>> 16, value & 0xffff));
const long = (value: number): number[] =>
  value < 128 ? [value] : [...long(value >> 7).map(byte => byte | 0x80), value & 0x7f];

interface Entry {
  tag: string;
  data: readonly number[];
  /** Which change was made. 0 is none, but not for outlines */
  change?: number;
  /** Instead of the right one */
  size?: number;
}

/** Pack tables as they are. */
function pack(
  entries: readonly Entry[],
  more: { version?: number; fonts?: number[] } = {},
): Uint8Array {
  const { version = 0x00010000, fonts = [] } = more;
  const data = brotliCompressSync(Uint8Array.from(entries.flatMap(entry => entry.data)));
  const directory = entries.flatMap(({ tag, data, change = 0, size = data.length }) => {
    const isOutline = tag === "glyf" || tag === "loca";
    const isChanged = change !== (isOutline ? 3 : 0);

    return [
      ...[63 | (change << 6), ...Buffer.from(tag.padEnd(4)), ...long(size)],
      ...(isChanged ? long(size) : []),
    ];
  });

  return Uint8Array.from([
    ...[...Buffer.from("wOF2"), ...u32(version, 0), ...u16(entries.length, 0)],
    ...[...u32(0, data.length), ...u16(1, 0), ...u32(0, 0, 0, 0, 0)],
    ...[...directory, ...fonts, ...data],
  ]);
}

const problem = (file: Uint8Array): string => {
  try {
    decompressWoff2(file);
  } catch (error) {
    return error instanceof PdfError ? `${error.code}: ${error.message}` : String(error);
  }

  return "";
};

/** Outlines as WOFF2 has them, with lists of these bytes */
const changedOutlines = (
  count: number,
  lists: ReadonlyArray<readonly number[]>,
  { options = 0, isLong = false } = {},
): number[] => [
  ...u16(0, options, count, isLong ? 1 : 0),
  ...u32(...lists.map(({ length }) => length)),
  ...lists.flat(),
];

describe("decompressWoff2", () => {
  it("reads what Google's program has packed", () => {
    const file = decompressWoff2(fixture("outlines"));

    checkTables(readTables(file), OUTLINES);
    expect(sumOf(file)).toBe(0xb1b0afba);
  });

  it("reads several fonts in a file", () => {
    const file = decompressWoff2(fixture("collection").buffer as ArrayBuffer);
    const view = viewOf(file);
    const [first, second] = [12, 16].map(at => readTables(file, view.getUint32(at)));

    expect(view.getUint32(0)).toBe(0x74746366);
    expect(view.getUint32(8)).toBe(2);
    checkTables(first, COLLECTION[0]);
    checkTables(second, COLLECTION[1]);
    // The outlines are there only once
    expect(first.glyf.byteOffset).toBe(second.glyf.byteOffset);
  });

  it("makes fonts for documents", () => {
    const page = addPage(createPdf());
    const widthOf = (text: string, name: string, face?: number): number =>
      drawText(
        page,
        { text, x: 0, y: 0 },
        { fontSize: 1000, font: loadFont(decompressWoff2(fixture(name)), { face }) },
      ).width;

    expect(widthOf("A", "outlines")).toBe(501);
    expect(widthOf("E", "collection", 1)).toBe(503);
  });

  it("reads tables that were not changed", () => {
    const entries = Object.entries(OUTLINES).map(([tag, data]) => ({
      ...{ tag, data },
      change: tag === "glyf" || tag === "loca" ? 3 : 0,
    }));
    const tables = readTables(decompressWoff2(pack(entries)));

    for (const [name, data] of Object.entries(OUTLINES)) {
      if (name !== "head") {
        expect([...tables[name]]).toEqual(data);
      }
    }
  });

  it("says what is wrong", () => {
    const file = fixture("outlines");
    const table = { tag: "test", data: [1, 2, 3] };

    expect(problem(new Uint8Array(0))).toContain("invalid-file: This is not a font file");
    expect(problem(new Uint8Array(100))).toContain("invalid-file: This is not a font file");
    expect(problem(file.subarray(0, 60))).toBe("invalid-file: The WOFF2 font ends too early");
    expect(problem(file.subarray(0, 300))).toBe("invalid-file: The WOFF2 font ends too early");
    expect(problem(file.with(200, file[200] ^ 0xff))).toContain("invalid-file: The WOFF2 font");
    expect(problem(pack([table]))).toBe("");
    expect(problem(pack([{ ...table, change: 1 }]))).toContain("unsupported: ");
    expect(problem(pack([{ ...table, tag: "glyf", change: 1 }]))).toContain("unsupported: ");
    expect(problem(pack([{ ...table, size: 4 }]))).toContain("has less data than it says");
    expect(problem(pack([{ ...table, size: 2 }]))).toContain("invalid-file: ");
    expect(problem(pack([{ ...table, size: 2 ** 29 }]))).toContain("too-large: ");
  });

  it("needs outlines and their places together", () => {
    const glyf = { tag: "glyf", data: changedOutlines(0, [[], [], [], [], [], [], []]) };
    const loca = { tag: "loca", data: [] };
    const isDamaged = "invalid-file: The WOFF2 font is damaged";
    const version = 0x74746366;
    const fonts = (...lists: number[][]) => [
      ...[...u32(0x00010000), lists.length],
      ...lists.flatMap(list => [list.length, ...u32(0x00010000), ...list]),
    ];

    expect(problem(pack([glyf, loca]))).toBe("");
    expect(problem(pack([glyf]))).toBe(isDamaged);
    expect(problem(pack([loca]))).toBe(isDamaged);
    expect(problem(pack([{ ...glyf, change: 3 }, loca]))).toBe(isDamaged);

    const pairs = [glyf, loca, glyf, loca];

    expect(problem(pack(pairs, { version, fonts: fonts([0, 1], [2, 3], [0, 1]) }))).toBe("");
    expect(problem(pack(pairs, { version, fonts: fonts([0, 1], [2, 1]) }))).toBe(isDamaged);
    expect(problem(pack(pairs, { version, fonts: fonts([0, 1], [2, 3], [0, 3]) }))).toBe(isDamaged);
    expect(problem(pack(pairs, { version, fonts: fonts([0, 4]) }))).toBe(isDamaged);
  });

  // Google's program did not keep that in the past
  it("keeps that the lines of a glyph lie on each other", () => {
    const lists = [u16(1, 1), [2, 2], [0, 0, 0, 0], [...[0, 0, 0, 0], 0, ...[0, 0, 0, 0], 0]];
    const data = [...changedOutlines(2, [...lists, [], [0, 0, 0, 0], []], { options: 1 }), 0x40];
    const tables = readTables(
      decompressWoff2(
        pack([
          { tag: "glyf", data },
          { tag: "loca", data: [] },
        ]),
      ),
    );

    expect([0, 1].map(glyph => readGlyph(glyphAt(tables, glyph)).hasOverlap)).toEqual([
      false,
      true,
    ]);
  });

  it("writes places in the way that the font has them", () => {
    const lists = [u16(1, 1), [1, 1], [0, 0], [0, 0, 0, 0], [], [0, 0, 0, 0], []];
    const [short, long] = [false, true].map(isLong =>
      readTables(
        decompressWoff2(
          pack([
            { tag: "glyf", data: changedOutlines(2, lists, { isLong }) },
            { tag: "loca", data: [] },
          ]),
        ),
      ),
    );

    // A box, the end of the line, no instructions, and a point where the last one was
    expect([...short.glyf]).toEqual([...long.glyf.subarray(0, 15), 0, ...long.glyf.subarray(16)]);
    expect([...short.loca]).toEqual(u16(0, 8, 16));
    expect([...long.loca]).toEqual(u32(0, 16, 32));
  });

  it("reads numbers of one to three bytes", () => {
    const sizes: [number, number[]][] = [
      [252, [252]],
      ...(
        [
          [253, [255, 0]],
          [508, [255, 255]],
          [506, [254, 0]],
          [761, [254, 255]],
        ] as const
      ).map(([size, bytes]): [number, number[]] => [size, [...bytes]]),
      [762, [253, 2, 250]],
    ];

    for (const [size, bytes] of sizes) {
      const instructions = Array.from({ length: size }, (_, i) => i & 0xff);
      const lists = [u16(1), [1], [0], [0, ...bytes], [], [0, 0, 0, 0], instructions];
      const tables = readTables(
        decompressWoff2(
          pack([
            { tag: "glyf", data: changedOutlines(1, lists) },
            { tag: "loca", data: [] },
          ]),
        ),
      );

      expect(readGlyph(glyphAt(tables, 0)).instructions).toEqual(instructions);
    }
  });

  it("finds out where letters start", () => {
    const count = GLYPHS.length;
    const widthCount = 4;
    const { hmtx, loca, ...others } = OUTLINES;
    const widths = hmtx.slice(0, widthCount * 4).filter((_, i) => i % 4 < 2);
    const lefts = hmtx.slice(0, widthCount * 4).filter((_, i) => i % 4 > 1);
    const rest = hmtx.slice(widthCount * 4);
    const longPlaces = Array.from({ length: count + 1 }, (_, i) =>
      u32(((loca[i * 2] << 8) | loca[i * 2 + 1]) * 2),
    ).flat();
    const read = (data: number[], places = loca, head = others.head) =>
      pack([
        ...Object.entries({ ...others, head }).map(([tag, data]) => ({
          ...{ tag, data },
          change: tag === "glyf" ? 3 : 0,
        })),
        ...[
          { tag: "loca", data: places, change: 3 },
          { tag: "hmtx", data, change: 1 },
        ],
      ]);
    const widthsOf = (file: Uint8Array) => [...readTables(decompressWoff2(file)).hmtx];

    // Without the first ones, without those that have no width of their own, and without both
    expect(widthsOf(read([1, ...widths, ...rest]))).toEqual(hmtx);
    expect(widthsOf(read([2, ...widths, ...lefts]))).toEqual(hmtx);
    expect(widthsOf(read([3, ...widths]))).toEqual(hmtx);
    expect(widthsOf(read([3, ...widths], longPlaces, others.head.with(-3, 1)))).toEqual(hmtx);
    expect(widthsOf(read([0, ...widths, ...lefts, ...rest]))).toEqual(hmtx);
    // Those that are there count, also if they are not where the outline starts
    expect(widthsOf(read([1, ...widths, ...rest.map(byte => byte ^ 1)]))).toEqual(
      hmtx.map((byte, i) => (i < widthCount * 4 ? byte : byte ^ 1)),
    );

    expect(problem(read([3, ...widths.slice(1)]))).toContain("ends too early");
    expect(problem(read([3, ...widths], loca.slice(0, -2)))).toContain("ends too early");
    // As many glyphs as widths, and one less
    others.maxp = others.maxp.with(5, widthCount);
    expect(widthsOf(read([3, ...widths]))).toEqual(hmtx.slice(0, widthCount * 4));
    others.maxp = others.maxp.with(5, widthCount - 1);
    expect(problem(read([3, ...widths]))).toContain("is damaged");
  });

  it("does not read outlines that cannot be", () => {
    const read = (count: number, ...lists: number[][]) =>
      problem(
        pack([
          { tag: "glyf", data: changedOutlines(count, lists) },
          { tag: "loca", data: [] },
        ]),
      );
    const noBox = [0, 0, 0, 0];
    const box = [0x80, 0, 0, 0, ...u16(0, 0, 1, 1)];
    const part = [...u16(0, 0), 0, 0];

    // A point on the first line, and a glyph that is made of another one
    expect(read(1, u16(1), [1], [0], [0, 0], [], noBox, [])).toBe("");
    expect(read(1, u16(-1), [], [], [], part, box, [])).toBe("");
    expect(read(1, u16(-1), [], [], [], part, noBox, [])).toContain("is damaged");
    expect(read(1, u16(-2), [], [], [], part, box, [])).toContain("is damaged");
    // More points than bytes, and more than a font can count
    expect(read(1, u16(1), [2], [0], [0, 0], [], noBox, [])).toContain("ends too early");
    expect(read(1, u16(2), [253, 255, 255, 253, 255, 255], [], [], [], noBox, [])).toContain(
      "is damaged",
    );
    expect(read(1, [], [], [], [], [], noBox, [])).toContain("ends too early");
  });

  it("does not fill the memory with widths that take no room", () => {
    // Each of them is a table of 262 KB in the font, and a few bytes in the file
    const count = 2500;
    const entries = [
      { tag: "head", data: OUTLINES.head },
      { tag: "maxp", data: u16(0, 1, 0xffff) },
      { tag: "hhea", data: [...OUTLINES.hhea.slice(0, -2), 0, 0] },
      { tag: "glyf", data: [], change: 3 },
      { tag: "loca", data: Array.from({ length: 0x20000 }, () => 0), change: 3 },
      ...Array.from({ length: count }, () => ({ tag: "hmtx", data: [3], change: 1 })),
    ];
    const fonts = Array.from({ length: count }, (_, i) => [
      ...[6, ...u32(0x00010000), 0, 1, 2, 3, 4],
      ...[253, ...u16(i + 5)],
    ]);
    const version = 0x74746366;
    const list = [...u32(0x00010000), 253, ...u16(count), ...fonts.flat()];

    expect(problem(pack(entries, { version, fonts: list }))).toContain("too-large: ");
    // Up to there, 250 MB are written
  }, 30_000);
});
