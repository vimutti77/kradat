import {
  changeOf,
  coverage,
  makeLayoutTable,
  makeStore,
  subtable,
  withOtherFeatures,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { Binary, u16 } from "kradat/internal";

import { VariationStore } from "./variations";
import { varyFeatures, varyPositions } from "./vary-layout";

const binary = (bytes: readonly number[]) => new Binary(Uint8Array.from(bytes));

/** What each row of the store changes */
const STEPS = [5, -7, 11, 300];
const store = new VariationStore(
  binary(
    makeStore(
      [[[0, 1, 1]]],
      STEPS.map(step => [step]),
    ),
  ),
  [1],
);

/** Makes a table with the usual numbers, and with those that it should have then */
const both = (
  type: number,
  make: (number: (usual: number, row: number) => number) => number[],
): Array<number[]> =>
  [false, true].map(isVaried =>
    makeLayoutTable("latn", { kern: [0] }, [
      { type, subtables: [make((usual, row) => usual + (isVaried ? STEPS[row] : 0))] },
    ]),
  );

function expectVaried([table, expected]: Array<number[]>): void {
  expect(expected).not.toEqual(table);
  expect(Array.from(varyPositions(binary(table), store))).toEqual(expected);
}

type Vary = (usual: number, row: number) => number;

/** An anchor where both numbers change, or only the second one */
const anchor = (vary: Vary, x: number, y: number, xRow?: number) =>
  subtable(
    3,
    xRow === undefined ? x : vary(x, xRow),
    vary(y, 3),
    xRow === undefined ? 0 : changeOf(xRow),
    changeOf(3),
  );

describe("The distances of a look", () => {
  it("are found for single glyphs", () => {
    expectVaried(
      both(1, vary =>
        // Where it is and how wide it is, and nothing for the other direction
        subtable(1, coverage(1), 0x55, vary(10, 0), vary(20, 1), changeOf(0), changeOf(1)),
      ),
    );
    expectVaried(
      both(1, vary =>
        subtable(
          ...[2, coverage(1, 2, 3), 0x44, 3],
          ...[vary(10, 0), changeOf(0), 20, 0, vary(-30, 1), changeOf(1)],
        ),
      ),
    );
    // A change of a number that is not there
    expectVaried(
      both(1, vary => subtable(1, coverage(1), 0x54, vary(10, 1), changeOf(0), changeOf(1))),
    );
  });

  it("are found for pairs of glyphs", () => {
    expectVaried(
      both(2, vary =>
        subtable(
          ...[1, coverage(1, 2), 0x44, 0x11, 2],
          subtable(
            ...[2, 5, vary(-60, 0), changeOf(0), vary(8, 1), changeOf(1)],
            ...[6, vary(-70, 2), changeOf(2), 9, 0],
          ),
          subtable(1, 5, -80, 0, vary(1, 3), changeOf(3)),
        ),
      ),
    );
    // Only the second glyph has changes
    expectVaried(
      both(2, vary =>
        subtable(1, coverage(1), 4, 0x44, 1, subtable(1, 5, -60, vary(8, 1), changeOf(1))),
      ),
    );
  });

  it("are found for groups of glyphs", () => {
    const groups = [...u16(1), ...u16(1), ...u16(2), ...u16(0), ...u16(1)];

    expectVaried(
      both(2, vary =>
        subtable(
          ...[2, coverage(1, 2), 0x44, 0, groups, groups, 2, 3],
          ...[0, 0, vary(1, 0), changeOf(0), vary(2, 1), changeOf(1)],
          ...[3, 0, vary(4, 2), changeOf(2), vary(5, 3), changeOf(3)],
        ),
      ),
    );
  });

  it("are found where glyphs are joined", () => {
    expectVaried(
      both(3, vary =>
        subtable(
          ...[1, coverage(1, 2), 2],
          ...[anchor(vary, 1, 2, 0), anchor(vary, 3, 4), 0, anchor(vary, 5, 6, 1)],
        ),
      ),
    );
  });

  it("are found for marks, also for those of ligatures and other marks", () => {
    const marks = (vary: Vary) => {
      const [first, second] = [anchor(vary, 10, 20, 0), anchor(vary, 30, 40, 1)];

      return [
        ...[...u16(2), ...u16(0), ...u16(10), ...u16(1), ...u16(10 + first.length)],
        ...[...first, ...second],
      ];
    };
    const anchors = (vary: Vary, x: number) =>
      subtable(2, anchor(vary, x, 1, 0), 0, subtable(1, x, 5), anchor(vary, x, 2, 2));

    for (const type of [4, 6]) {
      expectVaried(
        both(type, vary =>
          subtable(1, coverage(8, 9), coverage(1, 2), 2, marks(vary), anchors(vary, 100)),
        ),
      );
    }

    expectVaried(
      both(5, vary =>
        subtable(
          ...[1, coverage(8, 9), coverage(1, 2), 2, marks(vary)],
          subtable(2, anchors(vary, 100), anchors(vary, 200)),
        ),
      ),
    );
  });

  it("are found in tables that are further away, and changed only once", () => {
    expectVaried(
      both(9, vary => [
        ...[...u16(1), ...u16(1), 0, 0, 0, 10, 0, 0],
        ...subtable(1, coverage(1), 0x44, vary(10, 0), changeOf(0)),
      ]),
    );
    // Both glyphs have the same anchor
    expectVaried(
      both(3, vary => [
        ...[...u16(1), ...u16(0), ...u16(1), ...u16(10), ...u16(10)],
        ...anchor(vary, 1, 2, 0),
      ]),
    );
    // The last kind of change is for the pixels of screens
    const pixels = both(1, () => subtable(1, coverage(1), 0x44, 10, subtable(0, 1, 1)))[0];

    expect(Array.from(varyPositions(binary(pixels), store))).toEqual(pixels);
  });
});

/** The features of a table, with their lookups */
function featuresOf(bytes: Uint8Array): string[] {
  const table = new Binary(bytes);
  const list = table.part(table.u16(6));

  // A header of this version has no place for other looks
  expect(table.u32(0)).toBe(0x00010000);

  return Array.from({ length: list.u16(0) }, (_, i) => {
    const feature = list.part(list.u16(6 + i * 6));
    const lookups = Array.from({ length: feature.u16(2) }, (_, i) => feature.u16(4 + i * 2));

    return [list.text(2 + i * 6, 4), ...lookups].join(" ");
  });
}

describe("The features of a look", () => {
  const usual = makeLayoutTable("latn", { liga: [0], rvrn: [], salt: [1, 2] }, []);
  const table = withOtherFeatures(usual, [
    {
      ranges: [
        [0.5, 1],
        [0.25, 0.75],
      ],
      lookups: { 1: [3, 4], 2: [] },
    },
    { ranges: [[0.5, 1]], lookups: { 0: [5] } },
  ]);
  const at = (...location: number[]) => featuresOf(varyFeatures(binary(table), location));

  it("are the first ones that fit", () => {
    for (const second of [0.25, 0.5, 0.75]) {
      expect(at(0.5, second)).toEqual(["liga 0", "rvrn 3 4", "salt"]);
    }

    expect(at(1, 0.8)).toEqual(["liga 5", "rvrn", "salt 1 2"]);
    expect(at(1, 0.2)).toEqual(["liga 5", "rvrn", "salt 1 2"]);
    expect(at(0.4, 0.5)).toEqual(["liga 0", "rvrn", "salt 1 2"]);
  });

  it("keep everything else of the table", () => {
    const { bytes } = binary(usual);
    const varied = binary(Array.from(varyFeatures(binary(table), [1, 0])));
    const old = binary(usual);

    expect(varyFeatures(binary(usual), [1, 0])).toEqual(bytes);
    expect(Array.from(varied.part(varied.u16(4), 20).bytes)).toEqual(
      Array.from(old.part(old.u16(4), 20).bytes),
    );
    expect(varied.u16(varied.u16(8))).toBe(0);
  });

  it("are others if a condition is not known", () => {
    const other = table.slice();
    // Behind the longer header: the places of both parts, and those of the two conditions
    const condition = usual.length + 4 + 8 + 2 * 8 + 2 + 2 * 4;

    expect(other[condition + 1]).toBe(1);
    other[condition + 1] = 2;
    expect(featuresOf(varyFeatures(binary(other), [0.5, 0.5]))).toEqual([
      "liga 5",
      "rvrn",
      "salt 1 2",
    ]);
  });
});
