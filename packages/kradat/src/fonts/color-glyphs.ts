/** Finds the glyphs that have several colors. PDF files draw text in one color, or have pictures instead. */

import type { Binary } from "./binary";
import type { Tables } from "./sfnt";

type Test = (glyph: number) => boolean;

/** The tables with colored glyphs, and what tells whether a glyph is in them */
const READERS: Record<string, (table: Binary) => Test> = {
  COLR: layeredGlyphs,
  "SVG ": drawnGlyphs,
  sbix: picturedGlyphs,
  CBLC: locatedGlyphs,
};

/** The names of the tables of a font that have colored glyphs. */
export const colorTables = (tables: Tables): string[] =>
  Object.keys(READERS).filter(tag => tables.has(tag));

/** What tells whether a glyph has colors of its own. Undefined for fonts without any. */
export function coloredGlyphs(tables: Tables): Test | undefined {
  const tests = colorTables(tables).map(tag => READERS[tag](tables.get(tag)!));

  return tests.length > 0 ? glyph => tests.some(test => test(glyph)) : undefined;
}

/** Layers of other glyphs: a list for each version of the table */
function layeredGlyphs(table: Binary): Test {
  const glyphs = new Set<number>();
  const lists = [
    { at: table.u32(4), count: table.u16(2), size: 6 },
    ...(table.u16(0) > 0 && table.u32(14) > 0
      ? [{ at: table.u32(14) + 4, count: table.u32(table.u32(14)), size: 6 }]
      : []),
  ];

  for (const { at, count, size } of lists) {
    const end = Math.min(at + count * size, table.length);

    for (let i = at; i < end; i += size) {
      glyphs.add(table.u16(i));
    }
  }

  return glyph => glyphs.has(glyph);
}

/** SVG files, each for one or more glyphs in a row */
function drawnGlyphs(table: Binary): Test {
  const list = table.u32(2);

  return inRanges(
    Array.from({ length: Math.min(table.u16(list), table.length / 12) }, (_, i) => {
      const at = list + 2 + i * 12;

      return [table.u16(at), table.u16(at + 2)];
    }),
  );
}

/** Pictures in several sizes, each with a place for every glyph */
function picturedGlyphs(table: Binary): Test {
  const strikes = Array.from({ length: Math.min(table.u32(4), 64) }, (_, i) =>
    table.u32(8 + i * 4),
  );

  return glyph =>
    strikes.some(at => table.u32(at + 4 + (glyph + 1) * 4) > table.u32(at + 4 + glyph * 4));
}

/** The places of pictures in the table CBDT, for one or more glyphs in a row */
function locatedGlyphs(table: Binary): Test {
  return inRanges(
    Array.from({ length: Math.min(table.u32(4), 64) }, (_, i) => {
      const at = 8 + i * 48;
      const list = table.u32(at);

      return Array.from({ length: Math.min(table.u32(at + 8), table.length / 8) }, (_, j) => [
        table.u16(list + j * 8),
        table.u16(list + j * 8 + 2),
      ]);
    }).flat(),
  );
}

const inRanges =
  (ranges: readonly number[][]): Test =>
  glyph =>
    ranges.some(([first, last]) => glyph >= first && glyph <= last);
