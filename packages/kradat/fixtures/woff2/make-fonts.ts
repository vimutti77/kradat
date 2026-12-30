/**
 * Makes the fonts for the tests. As WOFF2, they are packed with Google's program, which was the first one, so that the
 * tests do not only find out if Kradat understands itself:
 *
 *     bun packages/kradat/fixtures/woff2/make-fonts.ts
 *     woff2_compress packages/kradat/fixtures/woff2/outlines.ttf
 *
 * The same for "collection.ttc". https://github.com/google/woff2 has the program. The fonts that it was given
 * are not kept, because the tests make them again.
 */

import { joinTables, trueTypeTables } from "@kradat/test-utils";
import { join } from "node:path";

import { type FontTables, writeCollection } from "../../src/fonts/woff2/font-file";

/** A step from the last point, and whether the line goes through this one */
type Point = [x: number, y: number, isOnCurve: boolean];

export interface Glyph {
  /** The points of each line around it */
  contours: Point[][];
  box: number[];
  instructions?: number[];
}

const u16 = (...values: number[]): number[] =>
  values.flatMap(value => [(value >> 8) & 0xff, value & 0xff]);

/** Without anything that saves room. Every step takes two bytes, and every point has its flags */
function outlineOf({ contours, box, instructions = [] }: Glyph): number[] {
  const points = contours.flat();
  let last = -1;

  return [
    ...u16(contours.length, ...box),
    ...contours.flatMap(({ length }) => u16((last += length))),
    ...u16(instructions.length),
    ...instructions,
    ...points.map(([, , isOnCurve]) => (isOnCurve ? 1 : 0)),
    ...points.flatMap(([x]) => u16(x)),
    ...points.flatMap(([, y]) => u16(y)),
  ];
}

/** What is around the points */
function boxOf(contours: Point[][]): number[] {
  let [x, y] = [0, 0];
  const places = contours.flat().map(([right, up]) => [(x += right), (y += up)]);
  const [xs, ys] = [0, 1].map(i => places.map(place => place[i]));

  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** WOFF2 has 128 ways to write a step. These are the ends of what each of them can write */
function manySteps(): Point[] {
  const ends = (...sizes: number[][]): number[][] =>
    sizes.flatMap(([first, last]) => [first, last]).map(size => [size]);
  const long = ends([0, 255], [256, 511], [512, 767], [768, 1023], [1024, 1279]);
  const small = ends([1, 16], [17, 32], [33, 48], [49, 64]).flat();
  const medium = ends([1, 256], [257, 512], [513, 768]).flat();
  const steps = [
    ...long.map(([size]) => [0, size]),
    ...long.map(([size]) => [size, 0]),
    ...[small, medium].flatMap(sizes => sizes.flatMap(x => sizes.map(y => [x, y]))),
    ...[
      [769, 1],
      [1, 769],
      [4095, 4095],
      [4096, 1],
      [1, 4096],
      [0, 1280],
      [9000, 0],
    ],
  ];

  // In all four directions, so that they end where they have started
  return steps.flatMap(([x, y], i): Point[] => [
    [x, y, i % 2 === 0],
    [-x, -y, true],
    [x, -y, false],
    [-x, y, i % 3 === 0],
  ]);
}

const RECTANGLE: Point[] = [
  [50, 0, true],
  [0, 700, true],
  [400, 0, true],
  [0, -700, true],
];
/** Its points are the same again and again, which fonts write only once */
const LONG_LINE = Array.from({ length: 600 }, (_, i): Point => [i === 0 ? 20 : 1, 1, true]);

export const GLYPHS: Array<Glyph | number[] | undefined> = [
  { contours: [RECTANGLE], box: boxOf([RECTANGLE]) },
  // Nothing to see, such as a space
  undefined,
  { contours: [manySteps()], box: boxOf([manySteps()]), instructions: [1, 2, 3] },
  { contours: [LONG_LINE, RECTANGLE], box: boxOf([LONG_LINE, RECTANGLE])  },
  // Larger than its points are
  { contours: [RECTANGLE], box: [50, -10, 460, 720] },
  // Made of others: moved by bytes and by words, in one size, in two sizes, and turned, with instructions
  [
    ...u16(-1, 50, 0, 900, 700),
    ...[...u16(0x0022, 0), 10, 20],
    ...[...u16(0x002b, 0, 300, -300), ...u16(0x2000)],
    ...[...u16(0x0062, 3), 1, 2, ...u16(0x2000, 0x4000)],
    ...[...u16(0x0182, 4), 0, 0, ...u16(0x4000, 0, 0, 0x4000), ...u16(2, 0x0908)],
  ],
];

const NAME = "This font is only for tests. It has the information and the license of the project.";

/** @param widthCount How many glyphs have a width. The next ones have the last of these */
function tablesOf(widthCount: number, lefts: readonly number[]): Record<string, number[]> {
  const outlines = GLYPHS.map(glyph => {
    const outline = glyph && !Array.isArray(glyph) ? outlineOf(glyph) : (glyph ?? []);

    return [...outline, ...Array.from({ length: -outline.length & 3 }, () => 0)];
  });
  const places = outlines.reduce<number[]>(
    (all, { length }) => [...all, all[all.length - 1] + length],
    [0],
  );
  const tables = trueTypeTables(
    GLYPHS.map((_, i) => ({ width: 0, chars: i === 0 ? undefined : String.fromCharCode(64 + i) })),
  );

  return {
    ...tables,
    glyf: outlines.flat(),
    // Half of each place, which is what the smallest fonts have
    head: tables.head.with(-3, 0),
    hhea: [...tables.hhea.slice(0, -2), ...u16(widthCount)],
    hmtx: lefts.flatMap((left, i) => (i < widthCount ? u16(500 + i, left) : u16(left))),
    loca: places.flatMap(place => u16(place / 2)),
    name: [...u16(0, 1, 18, 1, 0, 0, 4, NAME.length, 0), ...Buffer.from(NAME)],
  };
}

/** Where the boxes start, which is where the widths of most fonts say that the letters start */
const LEFTS = GLYPHS.map(glyph =>
  Array.isArray(glyph) ? (glyph[2] << 8) | glyph[3] : (glyph?.box[0] ?? 0),
);

export const OUTLINES = tablesOf(4, LEFTS);
/** The same outlines for two fonts, and the second one starts its letters somewhere else */
export const COLLECTION = [tablesOf(6, LEFTS), tablesOf(4, LEFTS.with(4, 7))];

if (import.meta.main) {
  const shared = ["cmap", "glyf", "loca", "maxp", "name", "post"];
  const [first, second] = COLLECTION.map(tables =>
    Object.entries(tables).map(([name, data]) => ({
      tag: name.padEnd(4),
      data: Uint8Array.from(data),
    })),
  );
  const fonts: FontTables[] = [
    { version: 0x00010000, tables: first },
    {
      version: 0x00010000,
      tables: second.map(table => first.find(({ tag }) => tag === table.tag && shared.includes(tag)) ?? table),
    },
  ];

  await Bun.write(join(import.meta.dir, "outlines.ttf"), joinTables(OUTLINES));
  await Bun.write(join(import.meta.dir, "collection.ttc"), writeCollection(fonts));
}
