import { describe, expect, it } from "bun:test";

import { Binary, u16 } from "../binary";
import { readChanges, type TupleSource } from "./tuple-variations";
import { WorkLimit } from "./work-limit";

const binary = (bytes: readonly number[]) => new Binary(Uint8Array.from(bytes));
const f2dot14 = (...values: number[]) => values.flatMap(value => u16(Math.round(value * 0x4000)));

const [SHARED_POINTS, HAS_PEAK, HAS_RANGE, HAS_POINTS] = [0x8000, 0x8000, 0x4000, 0x2000];

/** Changes with their headers, as a list has them */
function makeList(
  changes: ReadonlyArray<{ flags: number; header?: number[]; data: number[] }>,
  sharedPoints?: number[],
): number[] {
  const headers = changes.flatMap(({ flags, header = [], data }) => [
    ...[...u16(data.length), ...u16(flags)],
    ...header,
  ]);

  return [
    ...u16(changes.length | (sharedPoints ? SHARED_POINTS : 0)),
    ...u16(4 + headers.length),
    ...headers,
    ...(sharedPoints ?? []),
    ...changes.flatMap(({ data }) => data),
  ];
}

const read = (list: number[], source: Partial<TupleSource> = {}) =>
  Array.from(
    readChanges({
      data: binary(list),
      start: 0,
      shared: binary([]),
      location: [1],
      size: 4,
      directions: 1,
      limit: new WorkLimit(),
      ...source,
    }),
    ({ weight, indices, deltas }) => ({
      weight,
      indices,
      deltas: deltas.map(values => Array.from(values)),
    }),
  );

describe("Lists of changes", () => {
  it("can have numbers in one byte, in two, and none for 0", () => {
    const data = [
      // Two of one byte, three of nothing, two of two bytes
      ...[0x01, 5, 0xfb, 0x82, 0x41, ...u16(300), ...u16(-300)],
      // And the same for the other direction, where the last ones are missing
      ...[0x00, 7, 0x40, ...u16(-1000)],
    ];

    expect(
      read(makeList([{ flags: HAS_PEAK, header: f2dot14(1), data }]), { size: 7, directions: 2 }),
    ).toEqual([
      {
        weight: 1,
        indices: undefined,
        deltas: [
          [5, -5, 0, 0, 0, 300, -300],
          [7, -1000, 0, 0, 0, 0, 0],
        ],
      },
    ]);
  });

  it("do not end with the outline if they have too many numbers", () => {
    const data = [0x03, 1, 2, 3, 4, 0x43, ...[5, 6, 7, 8].flatMap(u16)];

    expect(
      read(makeList([{ flags: HAS_PEAK, header: f2dot14(1), data }]), { size: 6 })[0].deltas,
    ).toEqual([[1, 2, 3, 4, 5, 6]]);
  });

  it("can share their points and their peaks", () => {
    const shared = binary(f2dot14(...[0, 1], ...[1, 0], ...[1, 1]));
    const list = makeList(
      [
        { flags: 1, data: [0x01, 10, 20] },
        // Points of its own, and all points
        { flags: 2 | HAS_POINTS, data: [1, 0x00, 3, 0x00, 30] },
        { flags: 1 | HAS_POINTS, data: [0, 0x03, 1, 2, 3, 4] },
        { flags: 0, data: [0x01, 40, 50] },
      ],
      [2, 0x01, 1, 1],
    );

    expect(read(list, { shared, location: [1, 0.5] })).toEqual([
      { weight: 1, indices: [1, 2], deltas: [[10, 20]] },
      { weight: 0.5, indices: [3], deltas: [[30]] },
      { weight: 1, indices: undefined, deltas: [[1, 2, 3, 4]] },
      { weight: 0.5, indices: [1, 2], deltas: [[40, 50]] },
    ]);
    // Those that do not count are left out, but the data of the next one is where it was
    expect(read(list, { shared, location: [0, 0.5] })).toEqual([
      { weight: 0.5, indices: [1, 2], deltas: [[40, 50]] },
    ]);
  });

  it("can count only in a part of the axes", () => {
    const list = makeList([
      {
        flags: HAS_PEAK | HAS_RANGE,
        header: f2dot14(...[0.5, -0.5], ...[0.25, -1], ...[1, -0.25]),
        data: [0x00, 9],
      },
      { flags: HAS_PEAK, header: f2dot14(-1, 0), data: [0x00, 8] },
    ]);
    const weights = (...location: number[]) =>
      read(list, { location, size: 1 }).map(({ weight, deltas }) => [weight, deltas[0][0]]);

    expect(weights(0.5, -0.5)).toEqual([[1, 9]]);
    expect(weights(0.375, -0.75)).toEqual([[0.25, 9]]);
    expect(weights(0.75, -0.375)).toEqual([[0.25, 9]]);
    expect(weights(0.25, -0.5)).toEqual([]);
    expect(weights(0.5, -0.25)).toEqual([]);
    expect(weights(-0.75, 0)).toEqual([[0.75, 8]]);
  });

  it("can be about hundreds of points", () => {
    // 300 of them, in steps of 2, with one long step
    const points = [
      ...[0x81, 0x2c, 0x7f, ...Array.from({ length: 128 }, (_, i) => (i ? 2 : 0))],
      ...[0x80, ...u16(500)],
      ...[0x7f, ...Array.from({ length: 128 }, () => 2)],
      ...[0x2a, ...Array.from({ length: 43 }, () => 2)],
    ];
    const deltas = Array.from({ length: 5 }, (_, i) => [
      i < 4 ? 0x3f : 0x2b,
      ...Array.from({ length: i < 4 ? 64 : 44 }, () => i + 1),
    ]).flat();
    const [change] = read(
      makeList([
        { flags: HAS_PEAK | HAS_POINTS, header: f2dot14(1), data: [...points, ...deltas] },
      ]),
      { size: 1000 },
    );

    expect(change.indices).toHaveLength(300);
    expect([0, 1, 127, 128, 129, 256, 299].map(i => change.indices![i])).toEqual(
      [0, 2, 254, 754, 756, 1010, 1096].map(point => Math.min(point, 1000)),
    );
    expect([0, 63, 64, 255, 256, 299].map(i => change.deltas[0][i])).toEqual([1, 1, 2, 4, 5, 5]);
  });

  it("can start behind other numbers", () => {
    const list = makeList([{ flags: HAS_PEAK, header: f2dot14(1), data: [0x00, 6] }]);

    // Where the data is still counts from the beginning
    list[3] += 4;
    expect(read([1, 2, 3, 4, ...list], { start: 4, size: 1 })[0].deltas).toEqual([[6]]);
  });

  it("can be damaged", () => {
    const list = makeList([
      { flags: HAS_PEAK, header: f2dot14(1), data: [0x00, 6] },
      { flags: HAS_PEAK, header: f2dot14(1), data: [0x00, 7] },
    ]);

    // More of them than there are
    expect(read([0x00, 0x09, ...list.slice(2)], { size: 1 }).length).toBeLessThan(10);
    expect(read(list.slice(0, 10), { size: 1 })[0].deltas).toEqual([[0]]);
    expect(read([], { size: 1 })).toEqual([]);
    expect(() => read([0x0f, 0xff, 0, 4], { size: 1 << 20 })).toThrow(
      "more data than a font can have",
    );
  });
});
