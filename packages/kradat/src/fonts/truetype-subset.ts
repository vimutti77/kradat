/** Writes TrueType fonts that contain only some glyphs. */

import { ByteBuffer } from "../syntax/bytes";
import { Binary, u16, u32 } from "./binary";
import { writeTables } from "./sfnt";
import type { TrueTypeFont } from "./truetype";

/** Flags of the parts of a composite glyph */
const WORDS = 0x0001;
const SCALE = 0x0008;
const MORE = 0x0020;
const TWO_SCALES = 0x0040;
const MATRIX = 0x0080;

/** Tables for hints. The instructions in the outlines need them. */
const HINT_TABLES = ["cvt ", "fpgm", "prep"];

/** Places in a composite glyph where the number of another glyph stands. */
function componentsOf(glyph: Binary): number[] {
  const places: number[] = [];

  if (glyph.i16(0) >= 0) {
    return places;
  }

  for (let at = 10, more = true; more && at + 4 <= glyph.length;) {
    const flags = glyph.u16(at);

    places.push(at + 2);
    at += 4 + (flags & WORDS ? 4 : 2);
    at += flags & SCALE ? 2 : flags & TWO_SCALES ? 4 : flags & MATRIX ? 8 : 0;
    more = Boolean(flags & MORE);
  }

  return places;
}

/**
 * @param glyphs The glyphs the new font has, in their order there. The first one must be 0.
 * The same glyph can come more than once
 */
export function subsetTrueType(font: TrueTypeFont, glyphs: readonly number[]): Uint8Array {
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

    for (const place of componentsOf(data)) {
      const part = data.u16(place);
      let number = numbers.get(part);

      if (number === undefined) {
        number = all.push(part) - 1;
        numbers.set(part, number);
      }

      data.bytes.set(u16(number), place);
    }

    glyf.append(data.bytes);
    glyf.append(new Uint8Array(-data.length & 3));
    loca.push(glyf.length);
  }

  const wide = glyf.length > 0x1fffe;
  const head = font.table("head").bytes.slice();
  const hhea = font.table("hhea").bytes.slice();
  const maxp = font.table("maxp").bytes.slice();

  head.set(u16(wide ? 1 : 0), 50);
  hhea.set(u16(all.length), 34);
  maxp.set(u16(all.length), 4);

  const tables: Array<[string, Uint8Array]> = [
    ["head", head],
    ["hhea", hhea],
    ["maxp", maxp],
    [
      "hmtx",
      Uint8Array.from(
        all.flatMap(glyph => [...u16(font.advance(glyph)), ...u16(font.leftBearing(glyph))]),
      ),
    ],
    ["loca", Uint8Array.from(loca.flatMap(offset => (wide ? u32(offset) : u16(offset / 2))))],
    ["glyf", glyf.finish()],
  ];

  for (const tag of HINT_TABLES) {
    const table = font.tables.get(tag);

    if (table) {
      tables.push([tag, table.bytes]);
    }
  }

  return writeTables(tables);
}
