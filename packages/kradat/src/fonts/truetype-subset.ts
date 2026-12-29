/** Writes TrueType fonts that contain only some glyphs. */

import { ByteBuffer } from "../syntax/bytes";
import { Binary, u16, u32 } from "./binary";
import { writeTables } from "./sfnt";
import type { TrueTypeFont } from "./truetype";

/** Flags of the parts of a composite glyph */
export const HAS_WORDS = 0x0001;
/** Whether the numbers are how far the part is moved. Otherwise, they are points that meet */
export const IS_OFFSET = 0x0002;
const SCALE = 0x0008;
const MORE = 0x0020;
const TWO_SCALES = 0x0040;
const MATRIX = 0x0080;
/** Whether the whole glyph is as wide as this part */
export const HAS_METRICS = 0x0200;

/** Tables for hints. The instructions in the outlines need them. */
const HINT_TABLES = ["cvt ", "fpgm", "prep"];

/** Another glyph that is a part of a composite one */
export interface Component {
  flags: number;
  glyph: number;
  /** Where the number of the glyph stands */
  glyphAt: number;
  x: number;
  y: number;
  /** How much larger it is, and how it is turned: to the right and up, for its two directions */
  matrix: readonly [number, number, number, number];
  matrixAt: number;
  end: number;
}

export function componentsOf(data: Binary): Component[] {
  const parts: Component[] = [];

  if (data.i16(0) >= 0) {
    return parts;
  }

  for (let at = 10, more = true; more && at + 4 <= data.length;) {
    const flags = data.u16(at);
    const words = flags & HAS_WORDS;
    const matrixAt = at + 4 + (words ? 4 : 2);
    const scale = (index: number) => data.i16(matrixAt + index * 2) / 0x4000;
    const matrix: Component["matrix"] =
      flags & SCALE
        ? [scale(0), 0, 0, scale(0)]
        : flags & TWO_SCALES
          ? [scale(0), 0, 0, scale(1)]
          : flags & MATRIX
            ? [scale(0), scale(1), scale(2), scale(3)]
            : [1, 0, 0, 1];
    const end = matrixAt + (flags & SCALE ? 2 : flags & TWO_SCALES ? 4 : flags & MATRIX ? 8 : 0);

    parts.push({
      flags,
      glyph: data.u16(at + 2),
      glyphAt: at + 2,
      x: words ? data.i16(at + 4) : data.i8(at + 4),
      y: words ? data.i16(at + 6) : data.i8(at + 5),
      matrix,
      matrixAt,
      end,
    });
    at = end;
    more = Boolean(flags & MORE);
  }

  return parts;
}

/**
 * @param glyphs The glyphs the new font has, in their order there. The first one must be 0.
 * The same glyph can come more than once
 */
export const subsetTrueType = (font: TrueTypeFont, glyphs: readonly number[]): Uint8Array =>
  writeTables(subsetTables(font, glyphs));

/** The tables with the widths of glyphs. */
export function metricTables(
  font: TrueTypeFont,
  glyphs: readonly number[],
): Array<[tag: string, data: Uint8Array]> {
  const hhea = font.table("hhea").bytes.slice();

  hhea.set(u16(glyphs.length), 34);

  return [
    ["hhea", hhea],
    [
      "hmtx",
      Uint8Array.from(
        glyphs.flatMap(glyph => [...u16(font.advance(glyph)), ...u16(font.leftBearing(glyph))]),
      ),
    ],
  ];
}

/** The tables of such a font: those that PDF files need. */
export function subsetTables(
  font: TrueTypeFont,
  glyphs: readonly number[],
): Array<[tag: string, data: Uint8Array]> {
  const all = [...glyphs];
  const numbers = new Map<number, number>();
  const glyf = new ByteBuffer(64 * 1024);
  const loca: number[] = [0];

  for (const [index, glyph] of glyphs.entries()) {
    if (!numbers.has(glyph)) {
      numbers.set(glyph, index);
    }
  }

  // Composite glyphs add their parts at the end
  for (let index = 0; index < all.length; index++) {
    const data = new Binary(font.glyphData(all[index]).slice());

    for (const { glyph, glyphAt } of componentsOf(data)) {
      let number = numbers.get(glyph);

      if (number === undefined) {
        number = all.push(glyph) - 1;
        numbers.set(glyph, number);
      }

      data.bytes.set(u16(number), glyphAt);
    }

    glyf.append(data.bytes);
    glyf.append(new Uint8Array(-data.length & 3));
    loca.push(glyf.length);
  }

  const wide = glyf.length > 0x1fffe;
  const head = font.table("head").bytes.slice();
  const maxp = font.table("maxp").bytes.slice();

  head.set(u16(wide ? 1 : 0), 50);
  maxp.set(u16(all.length), 4);

  const tables: Array<[string, Uint8Array]> = [
    ["head", head],
    ...metricTables(font, all),
    ["maxp", maxp],
    ["loca", Uint8Array.from(loca.flatMap(offset => (wide ? u32(offset) : u16(offset / 2))))],
    ["glyf", glyf.finish()],
  ];

  for (const tag of HINT_TABLES) {
    const table = font.tables.get(tag);

    if (table) {
      tables.push([tag, table.bytes]);
    }
  }

  return tables;
}
