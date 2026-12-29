/** Makes small font files, so that a test shows exactly which glyphs they have. */

const u16 = (...values: number[]): number[] =>
  values.flatMap(value => [(value >> 8) & 0xff, value & 0xff]);

const u32 = (...values: number[]): number[] =>
  values.flatMap(value => u16(Math.floor(value / 0x10000), value & 0xffff));

const text = (value: string): number[] => Array.from(value, char => char.charCodeAt(0));

export interface GlyphSource {
  /** The characters the glyph is for */
  chars?: string;
  name?: string;
  width: number;
  /** A rectangle: left, bottom, right and top */
  box?: [number, number, number, number];
  /** Numbers of other glyphs it is made of. In TrueType fonts only */
  parts?: number[];
}

/** A TrueType outline: a rectangle, or other glyphs on top of each other */
function trueTypeOutline({ box, parts }: GlyphSource): number[] {
  if (parts) {
    const references = parts.flatMap((glyph, i) => [
      // Words for the offsets, and whether more parts follow
      ...u16(0x0003 | (i < parts.length - 1 ? 0x0020 : 0), glyph),
      ...u16(i * 10, 0),
    ]);

    return [...u16(-1, 0, 0, 0, 0), ...references];
  }

  if (!box) {
    return [];
  }

  const [left, bottom, right, top] = box;

  return [
    ...u16(1, left, bottom, right, top),
    ...u16(3, 0),
    // Four points on the outline, then the steps from one to the next
    ...[1, 1, 1, 1],
    ...u16(left, 0, right - left, 0),
    ...u16(bottom, top - bottom, 0, bottom - top),
  ];
}

/** Format 12, with a group for every character */
function unicodeTable(glyphs: readonly GlyphSource[]): number[] {
  const pairs = glyphs
    .flatMap(({ chars = "" }, glyph) => Array.from(chars, char => [char.codePointAt(0)!, glyph]))
    .sort(([a], [b]) => a - b);

  return [
    ...u16(12, 0),
    ...u32(16 + pairs.length * 12, 0, pairs.length),
    ...pairs.flatMap(([code, glyph]) => u32(code, code, glyph)),
  ];
}

export function joinTables(tables: Record<string, number[]>): Uint8Array {
  const entries = Object.entries(tables);
  const header = [...u32(0x00010000), ...u16(entries.length, 0, 0, 0)];
  let data: number[] = [];

  for (const [tag, table] of entries) {
    header.push(...text(tag.padEnd(4)));
    header.push(...u32(0, 12 + entries.length * 16 + data.length, table.length));
    // Not with push(), which cannot take long tables on Node.js for Linux
    data = [...data, ...table, ...Array.from({ length: -table.length & 3 }, () => 0)];
  }

  return Uint8Array.from([...header, ...data]);
}

/** The subtables of "cmap", as platform, encoding and data */
export type CmapSource = Array<[platform: number, encoding: number, data: number[]]>;

/** The tables of a TrueType font with 1000 units per em. */
export function trueTypeTables(
  glyphs: readonly GlyphSource[],
  cmap: CmapSource = [[3, 10, unicodeTable(glyphs)]],
): Record<string, number[]> {
  const outlines = glyphs.map(glyph => {
    const outline = trueTypeOutline(glyph);

    return [...outline, ...Array.from({ length: -outline.length & 3 }, () => 0)];
  });
  const offsets = [0];

  for (const outline of outlines) {
    offsets.push(offsets.at(-1)! + outline.length);
  }

  let subtable = 4 + cmap.length * 8;

  return {
    cmap: [
      ...u16(0, cmap.length),
      ...cmap.flatMap(([platform, encoding, data]) => {
        const at = subtable;

        subtable += data.length;

        return [...u16(platform, encoding), ...u32(at)];
      }),
      ...cmap.flatMap(([, , data]) => data),
    ],
    glyf: outlines.flat(),
    head: [
      ...u32(0x00010000, 0, 0, 0x5f0f3cf5),
      ...u16(0, 1000),
      ...u32(0, 0, 0, 0),
      ...u16(-100, -200, 1100, 900, 0, 8, 2, 1, 0),
    ],
    hhea: [
      ...u32(0x00010000),
      ...u16(800, -200, 90),
      ...Array.from({ length: 24 }, () => 0),
      ...u16(glyphs.length),
    ],
    hmtx: glyphs.flatMap(({ width, box }) => u16(width, box?.[0] ?? 0)),
    loca: u32(...offsets),
    maxp: [...u32(0x00010000), ...u16(glyphs.length), ...Array.from({ length: 26 }, () => 0)],
    name: [
      ...u16(0, 1, 18),
      ...u16(3, 1, 0x409, 6, 16, 0),
      ...text("TestFont").flatMap(code => u16(code)),
    ],
    post: [
      ...u32(0x00020000, 0, 0, 0, 0, 0, 0, 0),
      ...u16(glyphs.length, ...glyphs.map((_, glyph) => 258 + glyph)),
      ...glyphs.flatMap(({ name = "" }) => [name.length, ...text(name)]),
    ],
  };
}

export const makeTrueType = (glyphs: readonly GlyphSource[], cmap?: CmapSource): Uint8Array =>
  joinTables(trueTypeTables(glyphs, cmap));

/** A collection (.ttc) with a font as its second one. The first is missing. */
export function makeCollection(font: Uint8Array): Uint8Array {
  const header = [...text("ttcf"), ...u32(0x00010000, 2, 0, 20)];
  const moved = font.slice();
  const view = new DataView(moved.buffer);

  // The offsets of the tables count from the start of the collection
  for (let entry = 12; entry < 12 + view.getUint16(4) * 16; entry += 16) {
    view.setUint32(entry + 8, view.getUint32(entry + 8) + header.length);
  }

  return Uint8Array.from([...header, ...moved]);
}

/** A number in a CFF dictionary or an outline */
const cffNumber = (value: number): number[] => [28, ...u16(value)];

function cffIndex(items: ReadonlyArray<readonly number[]>): number[] {
  const offsets = [1];

  for (const item of items) {
    offsets.push(offsets.at(-1)! + item.length);
  }

  return items.length ? [...u16(items.length), 2, ...u16(...offsets), ...items.flat()] : u16(0);
}

export interface CffSource {
  glyphs: Array<GlyphSource & { outline: number[]; group?: number }>;
  /** Subroutines of the whole font */
  globalSubrs?: number[][];
  /** Subroutines of each group of glyphs, and the width that outlines add to theirs */
  groups?: Array<{ subrs: number[][]; nominalWidth?: number }>;
  /** Numbers instead of names for the glyphs */
  cids?: number[];
}

/**
 * A CFF font. Its first glyph has to be `.notdef`.
 *
 * The outlines are given as bytes, for the many ways to write the same shape.
 */
export function makeCff({
  glyphs,
  globalSubrs = [],
  groups = [{ subrs: [] }],
  cids,
}: CffSource): Uint8Array {
  const strings = cids ? ["Adobe", "Identity"] : glyphs.slice(1).map(({ name = "" }) => name);
  const charset = [0, ...u16(...(cids ?? glyphs.map((_, glyph) => 390 + glyph)).slice(1))];
  const outlines = cffIndex(glyphs.map(({ outline }) => outline));
  const select = cids ? [0, ...glyphs.map(({ group = 0 }) => group)] : [];
  const hints = groups.map(({ subrs, nominalWidth = 0 }) => {
    // Default width, nominal width, and the subroutines right behind
    const dict = [...cffNumber(500), 20, ...cffNumber(nominalWidth), 21, ...cffNumber(12), 19];

    return { size: 12, data: [...dict, ...cffIndex(subrs)] };
  });

  const start = [1, 0, 4, 2, ...cffIndex([text("TestCff")])];
  const middle = [...cffIndex(strings.map(text)), ...cffIndex(globalSubrs)];
  /** @param at Where the part behind the first dictionary starts */
  const layout = (at: number) => {
    const charsetAt = at + middle.length;
    const selectAt = charsetAt + charset.length;
    const outlinesAt = selectAt + select.length;
    const hintsAt = outlinesAt + outlines.length;
    let next = hintsAt;
    const privates = hints.map(({ size, data }) => {
      const entry = [...cffNumber(size), ...cffNumber(next), 18];

      next += data.length;

      return entry;
    });
    const top = [
      ...(cids ? [...cffNumber(391), ...cffNumber(392), ...cffNumber(0), 12, 30] : []),
      ...[0, -200, 1000, 800].flatMap(cffNumber),
      5,
      ...cffNumber(charsetAt),
      15,
      ...cffNumber(outlinesAt),
      17,
      ...(cids ? [...cffNumber(next), 12, 36, ...cffNumber(selectAt), 12, 37] : privates[0]),
    ];

    return { top: cffIndex([top]), fonts: cids ? cffIndex(privates) : [] };
  };

  // Numbers always have the same size, so the first try tells how long the dictionary is
  const { top, fonts } = layout(start.length + layout(0).top.length);

  return Uint8Array.from([
    ...start,
    ...top,
    ...middle,
    ...charset,
    ...select,
    ...outlines,
    ...hints.flatMap(({ data }) => data),
    ...fonts,
  ]);
}

/** Encrypt a part of a Type 1 font ("Adobe Type 1 Font Format", 7.1). */
function encrypt(data: readonly number[], key: number): number[] {
  let state = key;

  return [0, 0, 0, 0, ...data].map(byte => {
    const encrypted = byte ^ (state >> 8);

    state = ((encrypted + state) * 52845 + 22719) & 0xffff;

    return encrypted;
  });
}

/** A Type 1 font with an encoding of its own, from 65 on. */
export function makeType1(glyphs: ReadonlyArray<{ name: string; width: number }>): Uint8Array {
  const clear = [
    "%!PS-AdobeFont-1.0: TestType1",
    "/FontName /TestType1 def",
    "/FontMatrix [0.001 0 0 0.001 0 0] readonly def",
    "/FontBBox {-10 -200 1000 800} readonly def",
    "/Encoding 256 array 0 1 255 {1 index exch /.notdef put} for",
    ...glyphs.slice(1).map(({ name }, i) => `dup ${65 + i} /${name} put`),
    "readonly def",
    "currentfile eexec\n",
  ].join("\n");
  const secret = [
    ...text("dup /Private 8 dict dup begin /lenIV 4 def 2 index /CharStrings 9 dict dup begin\n"),
    ...glyphs.flatMap(({ name, width }) => {
      // 0 width hsbw endchar
      const outline = encrypt([139, 255, ...u32(width), 13, 14], 4330);

      return [...text(`/${name} ${outline.length} RD `), ...outline, ...text(" ND\n")];
    }),
    ...text("end end"),
  ];

  return Uint8Array.from([...text(clear), ...encrypt(secret, 55665)]);
}

export interface LookupSource {
  type: number;
  flags?: number;
  subtables: number[][];
}

/** A list of glyphs for the tables GSUB, GPOS and GDEF. They have to be in order */
export const coverage = (...glyphs: number[]): number[] => u16(1, glyphs.length, ...glyphs);

/**
 * A subtable: numbers of 16 bits, and between them parts that go behind all numbers, with
 * their offsets in their places.
 */
export function subtable(...items: Array<number | number[]>): number[] {
  const numbers: number[] = [];
  const parts: number[] = [];

  for (const item of items) {
    if (typeof item === "number") {
      numbers.push(...u16(item));
    } else {
      numbers.push(...u16(items.length * 2 + parts.length));
      parts.push(...item);
    }
  }

  return [...numbers, ...parts];
}

/** GSUB or GPOS, with one writing system, and the lookups that each feature starts. */
export function makeLayoutTable(
  script: string,
  features: Record<string, number[]>,
  lookups: readonly LookupSource[],
): number[] {
  const names = Object.keys(features);
  const text = (value: string) => Array.from(value, char => char.charCodeAt(0));
  const list = (parts: number[][]) => subtable(parts.length, ...parts);
  // Records with a name in front of the offset
  const named = (tags: string[], parts: number[][]) => {
    const size = 2 + tags.length * 6;
    let at = size;

    return [
      ...u16(tags.length),
      ...tags.flatMap((tag, i) => {
        const record = [...text(tag), ...u16(at)];

        at += parts[i].length;

        return record;
      }),
      ...parts.flat(),
    ];
  };
  const language = u16(0, 0xffff, names.length, ...names.keys());

  return subtable(
    1,
    0,
    named([script], [subtable(language, 0)]),
    named(
      names,
      names.map(name => u16(0, features[name].length, ...features[name])),
    ),
    list(
      lookups.map(({ type, flags = 0, subtables }) =>
        subtable(type, flags, subtables.length, ...subtables),
      ),
    ),
  );
}
