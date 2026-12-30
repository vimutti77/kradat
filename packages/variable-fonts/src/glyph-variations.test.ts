import { longTable } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { Binary, u16 } from "kradat/internal";

import { componentsOf } from "./components";
import { type GlyphSource, readOutlines, type VariedGlyph, varyGlyph } from "./glyph-variations";
import { WorkLimit } from "./work-limit";

const binary = (bytes: readonly number[]) => new Binary(Uint8Array.from(bytes));
const f2dot14 = (...values: number[]) => values.flatMap(value => u16(Math.round(value * 0x4000)));

const [ON_CURVE, REPEAT, OVERLAP] = [1, 8, 0x40];

type Point = readonly [x: number, y: number, flag?: number];

/** A glyph with steps of 16 bits, in the longest form that there is */
function makeOutline(outlines: ReadonlyArray<readonly Point[]>, hints: number[] = []): number[] {
  const points = outlines.flat();
  let end = -1;
  const steps = (axis: 0 | 1) =>
    points.flatMap((point, i) => u16(point[axis] - (points[i - 1]?.[axis] ?? 0)));
  const sides = [0, 1].map(axis => points.map(point => point[axis]!));

  return [
    ...u16(outlines.length),
    ...[Math.min, Math.max].flatMap(most => sides.flatMap(side => u16(most(...side)))),
    ...outlines.flatMap(({ length }) => u16((end += length))),
    ...[...u16(hints.length), ...hints],
    ...points.map(([, , flag = ON_CURVE]) => flag),
    ...[...steps(0), ...steps(1)],
  ];
}

/** Changes at the end of the only axis, with numbers of 16 bits for all points and the four others */
const makeChanges = (x: number[], y: number[]): number[] => [
  ...[...u16(1), ...u16(10)],
  ...[...u16(1 + 2 * (1 + 2 * x.length)), ...u16(0xa000), ...u16(0x4000)],
  ...[0, ...[x, y].flatMap(steps => [0x40 | (steps.length - 1), ...steps.flatMap(u16)])],
];

/** The table for one glyph, with peaks that it can share */
const makeGvar = (changes: number[], peaks: number[] = []): number[] => [
  ...longTable(
    [...u16(1), ...u16(0), ...u16(1), ...u16(peaks.length)],
    { to: f2dot14(...peaks) },
    [...u16(2), ...u16(1)],
    { to: [] },
    // Two glyphs, and only the second one changes
    [0, 0, changes.length].flatMap(end => [...u16(0), ...u16(end)]),
  ),
  ...changes,
];

function vary(data: number[], source: Partial<GlyphSource> = {}): VariedGlyph {
  const { data: bytes, ...others } = varyGlyph({
    gvar: binary([]),
    location: [1],
    glyph: 1,
    data: Uint8Array.from(data),
    advance: 500,
    leftBearing: new Binary(Uint8Array.from(data)).i16(2),
    part: () => undefined,
    limit: new WorkLimit(),
    ...source,
  });

  return { data: bytes, ...others };
}

const boxOf = (data: Uint8Array) => [2, 4, 6, 8].map(at => new Binary(data).i16(at));

function pointsOf(data: Uint8Array): Array<Array<[number, number, number]>> {
  const file = new Binary(data);
  const { points, flags } = readOutlines(file, file.i16(0));
  let start = 0;

  return points.ends.map(end => {
    const outline = Array.from({ length: end + 1 - start }, (_, i): [number, number, number] => [
      points.x[start + i],
      points.y[start + i],
      flags[start + i] & (ON_CURVE | OVERLAP),
    ]);

    start = end + 1;

    return outline;
  });
}

describe("Outlines", () => {
  it("are written with steps of all sizes", () => {
    const outlines: Point[][] = [
      [
        [0, 0, ON_CURVE | OVERLAP],
        [255, -255, ON_CURVE],
        [511, -511, 0],
        [510, -510, 0],
        [510, 3000, ON_CURVE],
      ],
      [
        [-300, 0, ON_CURVE],
        [-300, 0, ON_CURVE],
        [0, 0, 0],
      ],
    ];
    const { data, left, right } = vary(makeOutline(outlines, [1, 2, 3]), { leftBearing: -310 });

    expect(pointsOf(data)).toEqual(outlines as Array<Array<[number, number, number]>>);
    expect(boxOf(data)).toEqual([-300, -511, 511, 3000]);
    expect([left, right]).toEqual([10, 510]);
    // The hints are behind the ends of both outlines
    expect(Array.from(data.subarray(14, 19))).toEqual([0, 3, 1, 2, 3]);
    // Up to 255 a step has one byte, and none if it is 0
    expect(data).toHaveLength(19 + 8 + (0 + 1 + 2 + 1 + 0 + 2 + 0 + 2) + (0 + 1 + 2 + 1 + 2 + 2));
  });

  it("have flags only once if they are the same for many points", () => {
    for (const count of [2, 255, 256, 257, 600]) {
      const line = Array.from({ length: count }, (_, i): Point => [(i + 1) * 3, (i + 1) * 2, 1]);
      const { data } = vary(makeOutline([line]));
      const flags = Math.ceil(count / 256) * 2 - (count % 256 === 1 ? 1 : 0);

      expect(pointsOf(data)).toEqual([line] as Array<Array<[number, number, number]>>);
      expect(data).toHaveLength(14 + flags + count * 2);
      expect(data[14] & REPEAT).toBe(REPEAT);
    }
  });

  it("move with their changes, and the ends of the glyph with them", () => {
    const triangle: Point[] = [
      [100, 0],
      [200, 300],
      [300, 0],
    ];
    const gvar = binary(makeGvar(makeChanges([10, 0, -10, 20, 30, 0, 0], [0, 7, 0, 0, 0, 0, 0])));
    const { data, left, right } = vary(makeOutline([triangle]), { gvar, leftBearing: 90 });

    expect(pointsOf(data)).toEqual([
      [
        [110, 0, 1],
        [200, 307, 1],
        [290, 0, 1],
      ],
    ]);
    expect([left, right]).toEqual([30, 540]);

    // The first glyph and those behind the end have none, and so has a font with other axes
    for (const other of [{ glyph: 0 }, { glyph: 2 }, { location: [1, 1] }]) {
      expect(boxOf(vary(makeOutline([triangle]), { gvar, ...other }).data)).toEqual([
        100, 0, 300, 300,
      ]);
    }
  });

  it("can find their changes with offsets of 16 bits, and share the peaks", () => {
    // The third peak that all glyphs share. Its data has an even length
    const changes = [...u16(1), ...u16(8), ...u16(6), ...u16(2), 0x02, 5, 5, 5, 0x83, 0x86];
    const peaks = f2dot14(-1, 0.5, 1);
    const header = 20 + 3 * 2;
    const gvar = binary([
      ...[...u16(1), ...u16(0), ...u16(1), ...u16(3), 0, 0, 0, header, ...u16(2), ...u16(0)],
      ...[0, 0, 0, header + peaks.length, ...u16(0), ...u16(1), ...u16(1 + changes.length / 2)],
      ...[...peaks, 9, 9, ...changes],
    ]);
    const triangle: Point[] = [
      [0, 0],
      [0, 100],
      [100, 0],
    ];

    expect(boxOf(vary(makeOutline([triangle]), { gvar }).data)).toEqual([5, 0, 105, 100]);
    expect(boxOf(vary(makeOutline([triangle]), { gvar, location: [0.5] }).data)).toEqual([
      3, 0, 103, 100,
    ]);
  });

  it("take points along that are between two others", () => {
    const triangle: Point[] = [
      [100, 0],
      [125, 100],
      [200, 0],
    ];
    const data = [...[2, 0x01, 0, 2], ...[0x01, -20 & 0xff, 40], 0x81];
    const gvar = binary(
      makeGvar([
        ...[...u16(1), ...u16(10), ...u16(data.length), ...u16(0xa000), ...u16(0x4000)],
        ...data,
      ]),
    );
    const xOf = (outline: readonly Point[]) =>
      pointsOf(vary(makeOutline([outline]), { gvar }).data)[0].map(([x]) => x);

    // A quarter of the way, and so a quarter of the difference
    expect(xOf(triangle)).toEqual([80, 120, 240]);
    // The other way around
    expect(xOf([triangle[2], triangle[1], triangle[0]])).toEqual([180, 150, 140]);
  });

  it("take points along on each outline by itself", () => {
    const square = (at: number): Point[] => [
      [at, 0],
      [at, 100],
      [at + 100, 100],
      [at + 100, 0],
    ];
    // One point of the second outline, and two of the third one
    const changes = [
      ...[...u16(1), ...u16(10), ...u16(12), ...u16(0xa000), ...u16(0x4000)],
      ...[3, 0x02, 5, 3, 2, 0x02, 10, 20, 40, 0x02, 0, 0, 8],
    ];

    changes[5]++;

    const { data } = vary(makeOutline([square(0), square(1000), square(2000)]), {
      gvar: binary(makeGvar(changes)),
    });

    expect(pointsOf(data).map(outline => outline.map(([x, y]) => [x, y]))).toEqual([
      square(0).map(([x, y]) => [x, y]),
      [
        [1010, 0],
        [1010, 100],
        [1110, 100],
        [1110, 0],
      ],
      [
        [2020, 0],
        [2020, 108],
        [2140, 108],
        [2140, 0],
      ],
    ]);
  });

  it("can end too early", () => {
    const data = makeOutline([
      [
        [10, 20],
        [30, 40],
      ],
    ]);

    expect(pointsOf(vary(data.slice(0, -3)).data)).toEqual([
      [
        [10, 0, 1],
        [30, 0, 1],
      ],
    ]);
    // The second outline ends before the first one
    expect(
      vary([...u16(2), 0, 0, 0, 0, 0, 0, 0, 0, ...u16(3), ...u16(1), ...u16(0)]).data.length,
    ).toBeGreaterThan(10);
  });
});

describe("Glyphs that are made of others", () => {
  const [WORDS, IS_OFFSET, SCALE, MORE] = [1, 2, 8, 0x20];
  const [TWO_SCALES, MATRIX, HAS_HINTS, HAS_METRICS] = [0x40, 0x80, 0x100, 0x200];
  const box: Point[] = [
    [10, 0],
    [10, 100],
    [60, 100],
    [60, 0],
  ];
  const part = (glyph: number) => ({
    data: Uint8Array.from(glyph === 9 ? [] : makeOutline([box])),
    left: glyph,
    right: 1000 + glyph,
  });
  const make = (...parts: number[][]) => [...u16(-1), 0, 7, 0, 8, 0, 9, 0, 10, ...parts.flat()];

  it("keep how large and how slanted their parts are", () => {
    const data = make(
      [...u16(IS_OFFSET | MORE), ...u16(5), 10, -20 & 0xff],
      [
        ...u16(WORDS | IS_OFFSET | SCALE | MORE),
        ...u16(6),
        ...u16(300),
        ...u16(0),
        ...f2dot14(0.5),
      ],
      [...[...u16(IS_OFFSET | TWO_SCALES | MORE), ...u16(6), 0, 0], ...f2dot14(-1, 1.5)],
      [
        ...[...u16(WORDS | IS_OFFSET | MATRIX | HAS_HINTS), ...u16(7), ...u16(0), ...u16(-500)],
        ...f2dot14(0, 1, -1.5, 0.25),
      ],
      // Hints
      [...u16(2), 0xaa, 0xbb],
    );
    const steps = [1, 2, 3, 4, 0, 0, 0, 0];
    const varied = vary(data, { part, gvar: binary(makeGvar(makeChanges(steps, steps))) });
    const parts = componentsOf(new Binary(varied.data));

    expect(parts.map(({ glyph, x, y, matrix }) => [glyph, x, y, ...matrix])).toEqual([
      [5, 11, -19, 1, 0, 0, 1],
      [6, 302, 2, 0.5, 0, 0, 0.5],
      [6, 3, 3, -1, 0, 0, 1.5],
      [7, 4, -496, 0, 1, -1.5, 0.25],
    ]);
    // 100 high is 150 to the left, and 60 wide is 60 up
    expect(boxOf(varied.data)).toEqual([-146, -486, 332, 153]);
    expect(Array.from(varied.data.subarray(-4))).toEqual([0, 2, 0xaa, 0xbb]);
    expect([varied.left, varied.right]).toEqual([0, 500]);
  });

  it("can have the width of one of them", () => {
    const parts = [
      [...u16(IS_OFFSET | HAS_METRICS | MORE), ...u16(5), 0, 0],
      [...u16(IS_OFFSET | HAS_METRICS | MORE), ...u16(6), 0, 0],
      [...u16(IS_OFFSET), ...u16(7), 0, 0],
    ];
    const { left, right } = vary(make(...parts), { part });

    expect([left, right]).toEqual([6, 1006]);
  });

  it("stay as they are where a point of one meets a point of another", () => {
    const data = make(
      [...u16(IS_OFFSET | MORE), ...u16(5), 10, 0],
      [...u16(SCALE | MORE), ...u16(6), 3, 4, ...f2dot14(0.5)],
      [...u16(IS_OFFSET), ...u16(7), 20, 0],
    );
    const { data: varied } = vary(data, { part });

    // Nobody knows the box without drawing it
    expect(boxOf(varied)).toEqual([7, 8, 9, 10]);
    expect(Array.from(varied.subarray(18, 26))).toEqual(data.slice(16, 24));
    expect(componentsOf(new Binary(varied)).map(({ x }) => x)).toEqual([10, 3, 20]);
  });

  it("can have nothing to see", () => {
    const { data } = vary(make([...u16(IS_OFFSET), ...u16(9), 50, 50]), { part });

    expect(boxOf(data)).toEqual([0, 0, 0, 0]);
    // Too many of them are inside of each other
    expect(boxOf(vary(make([...u16(IS_OFFSET), ...u16(5), 0, 0])).data)).toEqual([0, 0, 0, 0]);
  });
});
