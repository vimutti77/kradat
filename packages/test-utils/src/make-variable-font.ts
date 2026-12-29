/** Makes the tables of variable fonts, for the small fonts of `make-font.ts`. */

import { coverage } from "./make-font";

const u16 = (...values: number[]): number[] =>
  values.flatMap(value => [(value >> 8) & 0xff, value & 0xff]);

const u32 = (...values: number[]): number[] =>
  values.flatMap(value => u16(Math.floor(value / 0x10000), value & 0xffff));

const text = (value: string): number[] => Array.from(value, char => char.charCodeAt(0));

/** 16 bits before and after the point */
const fixed = (...values: number[]): number[] =>
  u32(...values.map(value => Math.round(value * 0x10000)));

/** From -1 to 1, with 14 bits after the point */
const f2dot14 = (...values: number[]): number[] =>
  u16(...values.map(value => Math.round(value * 0x4000)));

/** Bytes, and parts that go behind all of them, with offsets of 32 bits in their places */
export function longTable(...items: ReadonlyArray<readonly number[] | { to: readonly number[] }>) {
  const size = items.reduce((sum, item) => sum + ("to" in item ? 4 : item.length), 0);
  const numbers: number[] = [];
  const parts: number[] = [];

  for (const item of items) {
    if ("to" in item) {
      numbers.push(...u32(size + parts.length));
      parts.push(...item.to);
    } else {
      numbers.push(...item);
    }
  }

  return [...numbers, ...parts];
}

export interface AxisSource {
  tag: string;
  min: number;
  usual: number;
  max: number;
  /** The number of its name */
  name?: number;
}

/**
 * @param looks Looks with a name: its number, and a value for each axis
 * @param names The numbers of the names that programs know these looks by
 */
export const makeFvar = (
  axes: readonly AxisSource[],
  looks: ReadonlyArray<readonly [name: number, ...values: number[]]> = [],
  names?: readonly number[],
): number[] => [
  ...u16(1, 0, 16, 2, axes.length, 20, looks.length, (names ? 6 : 4) + axes.length * 4),
  ...axes.flatMap(({ tag, min, usual, max, name = 0 }) => [
    ...text(tag),
    ...fixed(min, usual, max),
    ...u16(0, name),
  ]),
  ...looks.flatMap(([name, ...values], i) => [
    ...u16(name, 0),
    ...fixed(...values),
    ...(names ? u16(names[i]) : []),
  ]),
];

/** @param axes Pairs of a value and what it becomes, for each axis */
export const makeAvar = (
  axes: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
): number[] => [
  ...u16(1, 0, 0, axes.length),
  ...axes.flatMap(pairs => [...u16(pairs.length), ...pairs.flatMap(pair => f2dot14(...pair))]),
];

/** The table "name", with texts by their numbers */
export function makeNames(names: Readonly<Record<number, string>>): number[] {
  const entries = Object.entries(names);
  const records: number[] = [];
  const data: number[] = [];

  for (const [id, name] of entries) {
    records.push(...u16(3, 1, 0x409, Number(id), name.length * 2, data.length));
    data.push(...text(name).flatMap(code => u16(code)));
  }

  return [...u16(0, entries.length, 6 + entries.length * 12), ...records, ...data];
}

/** Changes that count most at one place of the axes */
export interface ChangeSource {
  peak: number[];
  /** Where they begin and end. By default from 0 to the peak */
  range?: [start: number[], end: number[]];
  /** The points that change. All of them if it is not there */
  points?: number[];
  x: number[];
  /** Not for hints, which have only one number each */
  y?: number[];
}

/** Changes as "gvar" and "cvar" have them, with all numbers in 16 bits */
function changeList(changes: readonly ChangeSource[], start = 0): number[] {
  const runs = (values: readonly number[]) =>
    values.length ? [0x40 | (values.length - 1), ...u16(...values)] : [];
  const parts = changes.map(({ points, x, y = [] }) => [
    ...(points
      ? [
          points.length,
          0x80 | (points.length - 1),
          ...u16(...points.map((point, i) => point - (points[i - 1] ?? 0))),
        ]
      : [0]),
    ...runs(x),
    ...runs(y),
  ]);
  const headers = changes.flatMap(({ peak, range }, i) => [
    // The place of the peak is here, and so are the numbers of the points
    ...u16(parts[i].length, 0xa000 | (range ? 0x4000 : 0)),
    ...f2dot14(...peak, ...(range?.flat() ?? [])),
  ]);

  return [...u16(changes.length, start + 4 + headers.length), ...headers, ...parts.flat()];
}

/** @param glyphs What changes in each glyph. Behind its points are four others: its start, its end, … */
export function makeGvar(
  axisCount: number,
  glyphs: ReadonlyArray<readonly ChangeSource[]>,
): number[] {
  const parts = glyphs.map(changes => (changes.length ? changeList(changes) : []));
  const offsets = [0];

  for (const part of parts) {
    offsets.push(offsets.at(-1)! + part.length);
  }

  const start = 20 + offsets.length * 4;

  return [
    ...u16(1, 0, axisCount, 0),
    ...u32(start),
    ...u16(glyphs.length, 1),
    ...u32(start, ...offsets),
    ...parts.flat(),
  ];
}

export const makeCvar = (changes: readonly ChangeSource[]): number[] => [
  ...u16(1, 0),
  ...changeList(changes, 4),
];

/** Where changes count: start, peak and end on each axis */
export type RegionSource = ReadonlyArray<readonly [start: number, peak: number, end: number]>;

/** @param rows For each number that changes, by how much in each region */
export const makeStore = (regions: readonly RegionSource[], rows: readonly number[][]): number[] =>
  storeOf(regions, [{ used: [...regions.keys()], rows }]);

/** For CFF2, which has the changes in the outlines. @param parts The regions that each part uses */
export const makeRegions = (
  regions: readonly RegionSource[],
  parts: readonly number[][] = [[...regions.keys()]],
): number[] =>
  storeOf(
    regions,
    parts.map(used => ({ used, rows: [] })),
  );

function storeOf(
  regions: readonly RegionSource[],
  parts: ReadonlyArray<{ used: number[]; rows: readonly number[][] }>,
): number[] {
  return longTable(
    u16(1),
    {
      to: [
        ...u16(regions[0].length, regions.length),
        ...regions.flat().flatMap(range => f2dot14(...range)),
      ],
    },
    u16(parts.length),
    ...parts.map(({ used, rows }) => ({
      to: [
        ...u16(rows.length, used.length, used.length, ...used),
        ...rows.flatMap(row => u16(...row)),
      ],
    })),
  );
}

/** Changes of the widths, with a row for each glyph. @param map Which row it is, if it is another one */
export const makeHvar = (store: readonly number[], map: readonly number[] = []): number[] => [
  ...u16(1, 0),
  ...u32(20, map.length ? 20 + store.length : 0, 0, 0),
  ...store,
  ...map,
];

/** Changes of measures of the whole font. The rows of the store are in the same order */
export const makeMvar = (tags: readonly string[], store: readonly number[]): number[] => [
  ...u16(1, 0, 0, 8, tags.length, 12 + tags.length * 8),
  ...tags.flatMap((tag, row) => [...text(tag), ...u16(0, row)]),
  ...store,
];

/** The table GDEF, only with changes for GPOS */
export const makeGdef = (store: readonly number[]): number[] => [
  ...u16(1, 3, 0, 0, 0, 0, 0),
  ...u32(18),
  ...store,
];

/** Says in GPOS which row of the store in GDEF changes a number */
export const changeOf = (row: number): number[] => u16(0, row, 0x8000);

/** Features that have other lookups in a part of the axes */
export interface OtherFeatures {
  /** From where to where, on each axis */
  ranges: ReadonlyArray<readonly [from: number, to: number]>;
  /** The lookups, by the number of the feature */
  lookups: Readonly<Record<number, readonly number[]>>;
}

/** GSUB or GPOS where features have other lookups in some parts of the axes. The first part counts */
export function withOtherFeatures(
  table: readonly number[],
  others: readonly OtherFeatures[],
): number[] {
  const [scripts, features, list] = [4, 6, 8].map(at => table[at] * 256 + table[at + 1] + 4);
  const variations = others.flatMap(({ ranges, lookups }) => [
    {
      to: longTable(
        u16(ranges.length),
        ...ranges.map((range, axis) => ({ to: [...u16(1, axis), ...f2dot14(...range)] })),
      ),
    },
    {
      to: longTable(
        u16(1, 0, Object.keys(lookups).length),
        ...Object.entries(lookups).flatMap(([feature, numbers]) => [
          u16(Number(feature)),
          { to: u16(0, numbers.length, ...numbers) },
        ]),
      ),
    },
  ]);

  return [
    // The header is longer, so everything else goes further back
    ...u16(1, 1, scripts, features, list),
    ...u32(table.length + 4),
    ...table.slice(10),
    ...longTable(u16(1, 0), u32(others.length), ...variations),
  ];
}

/** A lookup that puts another glyph in place of one */
export const replacing = (
  glyph: number,
  other: number,
): { type: number; subtables: number[][] } => ({
  type: 1,
  subtables: [[...u16(2, 8, 1, other), ...coverage(glyph)]],
});

/** What a group of glyphs has in common */
export interface Cff2Group {
  /** Bytes of the dictionary with the hints */
  hints?: number[];
  subrs?: number[][];
}

export interface Cff2Source extends Cff2Group {
  /** The outlines, without a width and an end */
  glyphs: number[][];
  /** Subroutines for all groups */
  globalSubrs?: number[][];
  /** Groups besides the first one, and which of them each glyph belongs to */
  others?: Cff2Group[];
  groups?: number[];
  store?: number[];
}

/** The table CFF2 */
export function makeCff2(source: Cff2Source): number[] {
  const { glyphs, globalSubrs = [], others = [], groups, store } = source;
  const number = (value: number) => [29, ...u32(value)];
  const index = (items: readonly number[][]) => {
    const offsets = [1];

    for (const item of items) {
      offsets.push(offsets.at(-1)! + item.length);
    }

    return items.length ? [...u32(items.length), 4, ...u32(...offsets), ...items.flat()] : u32(0);
  };
  const outlines = index(glyphs);
  const variations = store ? [...u16(store.length), ...store] : [];
  const parts = [source, ...others].map(({ hints = [], subrs = [] }) => {
    // The entry for the subroutines has six bytes: they are right behind it
    const dict = [...hints, ...(subrs.length ? [...number(hints.length + 6), 19] : [])];

    return { size: dict.length, bytes: [...dict, ...(subrs.length ? index(subrs) : [])] };
  });
  const globals = index(globalSubrs);
  const topSize = store ? 26 : 20;
  const outlinesAt = 5 + topSize + globals.length;
  const storeAt = outlinesAt + outlines.length;
  const selectAt = storeAt + variations.length;
  const select = groups ? [0, ...groups] : [];
  const fontsAt = selectAt + select.length;
  const fonts = (start: number) => {
    let at = start;

    return index(
      parts.map(({ size, bytes }) => {
        at += bytes.length;

        return [...number(size), ...number(at - bytes.length), 18];
      }),
    );
  };
  const top = [
    ...[...number(outlinesAt), 17],
    ...[...number(fontsAt), 12, 36],
    ...[...number(selectAt), 12, 37],
    ...(store ? [...number(storeAt), 24] : []),
  ];

  return [
    ...[2, 0, 5, ...u16(top.length)],
    ...top,
    ...globals,
    ...outlines,
    ...variations,
    ...select,
    ...fonts(fontsAt + fonts(0).length),
    ...parts.flatMap(({ bytes }) => bytes),
  ];
}
