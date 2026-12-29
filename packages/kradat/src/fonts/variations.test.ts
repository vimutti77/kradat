import {
  type AxisSource,
  joinTables,
  longTable,
  makeAvar,
  makeFvar,
  makeStore,
  trueTypeTables,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { Binary, u16, u32 } from "./binary";
import { readTables } from "./sfnt";
import { TrueTypeFont } from "./truetype";
import { locationOf, VariationStore, weightAt } from "./variations";

const binary = (bytes: readonly number[]) => new Binary(Uint8Array.from(bytes));
const NOTHING = binary([]);

/** Where a change counts on one axis, from 0 to 1. At the end it only does if its peak is there */
const regionOf = (peak: number) => [0, peak * 0x4000, 0x4000].flatMap(u16);

describe("Changes of numbers", () => {
  it("count more the nearer they are to their peak", () => {
    const weights = (start: number, peak: number, end: number) =>
      [-1, -0.5, 0, 0.25, 0.5, 0.75, 1].map(value => weightAt(value, start, peak, end));

    expect(weights(0, 1, 1)).toEqual([0, 0, 0, 0.25, 0.5, 0.75, 1]);
    expect(weights(0, 0.5, 1)).toEqual([0, 0, 0, 0.5, 1, 0.5, 0]);
    expect(weights(-1, -1, 0)).toEqual([1, 0.5, 0, 0, 0, 0, 0]);
    expect(weights(0.25, 0.75, 0.75)).toEqual([0, 0, 0, 0, 0.5, 1, 0]);
    // An axis that does not matter, and ranges that make no sense
    expect(weights(0, 0, 0)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(weights(0.6, 0.5, 1)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(weights(0, 0.5, 0.4)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(weights(-1, 0.5, 1)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  it("can depend on several axes", () => {
    const regions = [
      [
        [0, 1, 1],
        [0, 0, 0],
      ],
      [
        [0, 1, 1],
        [-1, -1, 0],
      ],
    ] as const;
    const store = new VariationStore(
      binary(
        makeStore(regions, [
          [100, 0],
          [0, 1000],
        ]),
      ),
      [0.5, -0.25],
    );

    expect([0, 1, 2].map(row => store.delta(0, row))).toEqual([50, 125, 0]);
    expect(store.weightsOf(0)).toEqual([0.5, 0.125]);
    expect(store.weightsOf(1)).toEqual([]);
  });

  it("have numbers of all sizes", () => {
    const list = [...u16(1), ...u16(3), ...[1, 0.5, 1].flatMap(regionOf)];
    // The first one of three is longer than the others
    const small = [
      ...[...u16(2), ...u16(1), ...u16(3), ...u16(0), ...u16(1), ...u16(2)],
      ...[...u16(1000), 20, 3],
      ...[...u16(-1000), -20 & 0xff, -3 & 0xff],
    ];
    const large = [
      ...[...u16(2), ...u16(0x8001), ...u16(2), ...u16(0), ...u16(2)],
      ...[...u32(100_000), ...u16(300)],
      ...[...u32(-100_000), ...u16(-300)],
    ];
    const store = new VariationStore(
      binary(longTable(u16(1), { to: list }, u16(2), { to: small }, { to: large })),
      [1],
    );

    expect([0, 1, 2].map(row => store.delta(0, row))).toEqual([1003, -1003, 0]);
    expect([0, 1, 2].map(row => store.delta(1, row))).toEqual([100_300, -100_300, 0]);
    expect(store.delta(2, 0)).toBe(0);
    // It is as long as its rows, and one of them is not complete
    expect(
      new VariationStore(
        binary(longTable(u16(1), { to: list }, u16(1), { to: small.slice(0, -1) })),
        [1],
      ).delta(0, 1),
    ).toBe(0);
  });

  it("can be somewhere else than the number says", () => {
    const rows = Array.from({ length: 20 }, (_, i) => [i + 1]);
    const store = new VariationStore(
      binary(
        longTable(
          u16(1),
          { to: [...u16(1), ...u16(1), ...regionOf(1)] },
          u16(2),
          ...[1, 100].map(factor => ({
            to: [
              ...[...u16(rows.length), ...u16(1), ...u16(1), ...u16(0)],
              ...rows.flatMap(([value]) => u16(value * factor)),
            ],
          })),
        ),
      ),
      [1],
    );
    const at = (map: number[], ...glyphs: number[]) =>
      glyphs.map(glyph => store.mapped(binary(map), glyph));

    expect([0, 19, 20].map(glyph => store.mapped(NOTHING, glyph))).toEqual([1, 20, 0]);
    // Four bits for the row in one byte. The last entry is for all others
    expect(at([0, 0x03, ...u16(3), 0x12, 0x0f, 0x01], 0, 1, 2, 3, 99)).toEqual([300, 16, 2, 2, 2]);
    // Two bytes, with nine bits for the row
    expect(at([0, 0x18, ...u16(2), 0x02, 0x04, 0x00, 0x13], 0, 1)).toEqual([500, 20]);
    // Three bytes, and more than 65,535 entries would have room
    expect(at([1, 0x2f, ...u32(2), 1, 0, 7, 0, 0, 7], 0, 1, 2)).toEqual([800, 8, 8]);
    expect(at([0, 0x03, ...u16(0)], 0)).toEqual([0]);
  });
});

describe("Places between the looks of a font", () => {
  const AXES: AxisSource[] = [
    { tag: "wght", min: 100, usual: 400, max: 900 },
    { tag: "wdth", min: 50, usual: 100, max: 100 },
  ];
  const at = (values: number[], avar?: number[], axes = AXES) =>
    locationOf(
      new TrueTypeFont(
        readTables(
          joinTables({
            ...trueTypeTables([{ width: 500 }]),
            fvar: makeFvar(axes),
            ...(avar && { avar }),
          }),
        ),
      ),
      values,
    );

  it("are from -1 to 1, with the usual look at 0", () => {
    expect(at([100, 50])).toEqual([-1, -1]);
    expect(at([250, 75])).toEqual([-0.5, -0.5]);
    expect(at([400, 100])).toEqual([0, 0]);
    expect(at([900, 100])).toEqual([1, 0]);
  });

  it("can follow a line with bends", () => {
    const avar = makeAvar([
      [
        [-1, -1],
        [-0.5, -0.25],
        [0, 0],
        [0.5, 0.75],
        [1, 1],
      ],
      [
        [-1, -0.5],
        [0, 0],
        [1, 1],
      ],
    ]);

    expect(at([100, 50], avar)).toEqual([-1, -0.5]);
    expect(at([250, 75], avar)).toEqual([-0.25, -0.25]);
    expect(at([325, 100], avar)).toEqual([-0.125, 0]);
    expect(at([650, 100], avar)).toEqual([0.75, 0]);
    expect(at([775, 100], avar)).toEqual([0.875, 0]);
    // A list for an axis that the font does not have, and none for one that it has
    expect(at([250], avar, AXES.slice(0, 1))).toEqual([-0.25]);
    expect(at([250, 75], makeAvar([[]]))).toEqual([-0.5, -0.5]);
  });

  it("can change each other", () => {
    const steps = (value: number) => Math.round(value * 0x4000);
    // The second axis moves with the first one. The first one goes too far
    const store = makeStore(
      [
        [
          [0, 1, 1],
          [0, 0, 0],
        ],
      ],
      [[steps(0.5)], [steps(-0.75)]],
    );
    const pairs = makeAvar([
      [
        [-1, -1],
        [0, 0],
        [1, 1],
      ],
      [],
    ]);
    const make = (map: number[]) => {
      const size = pairs.length + 8;

      return [
        ...[...u16(2), ...pairs.slice(2)],
        ...[...u32(map.length ? size : 0), ...u32(size + map.length)],
        ...[...map, ...store],
      ];
    };

    expect(at([400, 100], make([]))).toEqual([0, 0]);
    expect(at([525, 100], make([]))).toEqual([0.375, -0.1875]);
    expect(at([900, 50], make([]))).toEqual([1, -1]);
    // The other way around
    expect(at([525, 100], make([0, 0x03, ...u16(2), 1, 0]))).toEqual([0.0625, 0.125]);
  });
});
