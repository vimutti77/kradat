/**
 * The "cmap" table: which glyph a font has for a character.
 * https://learn.microsoft.com/typography/opentype/spec/cmap
 */

import type { Binary } from "./binary";

/** Glyphs by character code. Codes of glyph 0, the box for missing characters, are left out. */
export type GlyphMap = ReadonlyMap<number, number>;

interface Subtable {
  platform: number;
  encoding: number;
  data: Binary;
}

/** Tables for Unicode, best first: the ones with characters beyond U+FFFF, then the others */
const UNICODE = [
  [3, 10],
  [0, 6],
  [0, 4],
  [3, 1],
  [0, 3],
  [0, 2],
  [0, 1],
  [0, 0],
];

export class CmapTable {
  private readonly subtables: Subtable[] = [];
  private readonly maps = new Map<Subtable, GlyphMap>();
  /** Only looked for once, because every letter of a text asks for it */
  private best?: { map: GlyphMap | undefined };

  constructor(table: Binary | undefined) {
    const count = table?.u16(2) ?? 0;

    for (let i = 0; table && i < count; i++) {
      const at = 4 + i * 8;

      this.subtables.push({
        platform: table.u16(at),
        encoding: table.u16(at + 2),
        data: table.part(table.u32(at + 4)),
      });
    }
  }

  get isEmpty(): boolean {
    return this.subtables.length === 0;
  }

  /** The subtable for a platform and an encoding, such as 3 and 1 for Unicode on Windows. */
  get(platform: number, encoding: number): GlyphMap | undefined {
    const subtable = this.subtables.find(
      item => item.platform === platform && item.encoding === encoding,
    );

    if (!subtable) {
      return undefined;
    }

    let map = this.maps.get(subtable);

    if (!map) {
      map = readSubtable(subtable.data);
      this.maps.set(subtable, map);
    }

    return map;
  }

  /** The best subtable for Unicode. */
  get unicode(): GlyphMap | undefined {
    this.best ??= { map: this.findUnicode() };

    return this.best.map;
  }

  private findUnicode(): GlyphMap | undefined {
    for (const [platform, encoding] of UNICODE) {
      const map = this.get(platform, encoding);

      if (map?.size) {
        return map;
      }
    }

    return undefined;
  }
}

function readSubtable(data: Binary): GlyphMap {
  const map = new Map<number, number>();
  const set = (code: number, glyph: number) => {
    if (glyph && !map.has(code)) {
      map.set(code, glyph);
    }
  };

  switch (data.u16(0)) {
    case 0:
      for (let code = 0; code < 256; code++) {
        set(code, data.u8(6 + code));
      }
      break;
    case 2:
      readFormat2(data, set);
      break;
    case 4:
      readFormat4(data, set);
      break;
    case 6: {
      const first = data.u16(6);
      const count = data.u16(8);

      for (let i = 0; i < count; i++) {
        set(first + i, data.u16(10 + i * 2));
      }
      break;
    }
    case 10: {
      const first = data.u32(12);
      const count = Math.min(data.u32(16), 0x10000);

      for (let i = 0; i < count; i++) {
        set(first + i, data.u16(20 + i * 2));
      }
      break;
    }
    case 12:
    case 13:
      readGroups(data, set);
      break;
  }

  return map;
}

type SetGlyph = (code: number, glyph: number) => void;

/** One or two bytes for each character, for the old encodings of Chinese, Japanese and Korean */
function readFormat2(data: Binary, set: SetGlyph): void {
  for (let high = 0; high < 256; high++) {
    const key = data.u16(6 + high * 2);
    const header = 518 + key;
    const first = data.u16(header);
    const count = data.u16(header + 2);
    const delta = data.u16(header + 4);
    const glyphs = header + 6 + data.u16(header + 6);

    if (key === 0) {
      const glyph =
        high >= first && high < first + count ? data.u16(glyphs + (high - first) * 2) : 0;

      set(high, glyph && (glyph + delta) & 0xffff);
      continue;
    }

    for (let i = 0; i < count; i++) {
      const glyph = data.u16(glyphs + i * 2);

      set((high << 8) | (first + i), glyph && (glyph + delta) & 0xffff);
    }
  }
}

function readFormat4(data: Binary, set: SetGlyph): void {
  const size = data.u16(6);
  const ends = 14;
  const starts = ends + size + 2;
  const deltas = starts + size;
  const offsets = deltas + size;

  for (let i = 0; i < size; i += 2) {
    const start = data.u16(starts + i);
    // The last segment is for U+FFFF, which is no character
    const end = Math.min(data.u16(ends + i), 0xfffe);
    const delta = data.u16(deltas + i);
    const offset = data.u16(offsets + i);

    for (let code = start; code <= end; code++) {
      if (offset === 0 || offset === 0xffff) {
        set(code, (code + delta) & 0xffff);
      } else {
        const glyph = data.u16(offsets + i + offset + (code - start) * 2);

        set(code, glyph && (glyph + delta) & 0xffff);
      }
    }
  }
}

function readGroups(data: Binary, set: SetGlyph): void {
  const count = Math.min(data.u32(12), Math.floor((data.length - 16) / 12));
  // Format 13 has the same glyph for a whole group
  const step = data.u16(0) === 13 ? 0 : 1;

  for (let i = 0; i < count; i++) {
    const at = 16 + i * 12;
    const first = data.u32(at);
    const last = Math.min(data.u32(at + 4), 0x10ffff);
    const glyph = data.u32(at + 8);

    for (let code = first; code <= last; code++) {
      const found = glyph + (code - first) * step;

      if (found > 0xffff) {
        break;
      }

      set(code, found);
    }
  }
}
