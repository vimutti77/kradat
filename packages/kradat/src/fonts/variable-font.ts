/** One of the looks of a variable font, as if it was a font of its own. */

import { toConsole } from "../syntax/errors";
import { Binary, u16, u32 } from "./binary";
import { subsetCff } from "./cff-subset";
import { Cff2Font } from "./cff2";
import { type VariedGlyph, varyGlyph } from "./glyph-variations";
import type { Tables } from "./sfnt";
import { cleanName, TrueTypeFont } from "./truetype";
import { metricTables, subsetTables } from "./truetype-subset";
import { readChanges } from "./tuple-variations";
import {
  type AxisValues,
  type FontAxis,
  type Location,
  locationOf,
  partAt,
  readAxes,
  valuesFor,
  VariationStore,
} from "./variations";
import { varyFeatures, varyPositions } from "./vary-layout";

/** What the table MVAR calls numbers of the whole font, and where these are */
const MEASURES: Readonly<Record<string, ReadonlyArray<readonly [table: string, at: number]>>> = {
  hasc: [
    ["OS/2", 68],
    ["hhea", 4],
  ],
  hdsc: [
    ["OS/2", 70],
    ["hhea", 6],
  ],
  hlgp: [
    ["OS/2", 72],
    ["hhea", 8],
  ],
  hcla: [["OS/2", 74]],
  hcld: [["OS/2", 76]],
  xhgt: [["OS/2", 86]],
  cpht: [["OS/2", 88]],
};

/** What only a font has that can still change */
const VARIATION_TABLES = [
  ...["CFF2", "avar", "cvar", "fvar", "gvar", "HVAR", "MVAR", "STAT", "VVAR"],
  // A copy with a signature, and widths for screens
  ...["DSIG", "hdmx", "LTSH", "VDMX"],
];

/** How many glyphs can be inside of each other. Real fonts have two or three levels */
const MAX_DEPTH = 32;

export class VariableFont extends TrueTypeFont {
  private readonly varied = new Map<number, VariedGlyph>();
  private readonly widths: { store: VariationStore; map: Binary } | undefined;
  private readonly ownOutlines: Cff2Font | undefined;
  private depth = 0;

  private constructor(
    private readonly source: TrueTypeFont,
    private readonly location: Location,
    tables: Tables,
    private readonly ownName: string,
  ) {
    super(tables);

    const hvar = source.table("HVAR");

    this.widths = hvar.length
      ? {
          store: new VariationStore(partAt(hvar, hvar.u32(4)), location),
          map: partAt(hvar, hvar.u32(8)),
        }
      : undefined;

    const cff2 = source.tables.get("CFF2");
    const head = this.table("head");

    this.ownOutlines =
      cff2 &&
      new Cff2Font(cff2.bytes, {
        location,
        name: ownName,
        box: [36, 38, 40, 42].map(at => head.i16(at)),
        advance: glyph => this.advance(glyph),
      });
  }

  /** The look with these values. Axes without one keep that of the usual look. */
  static of(font: TrueTypeFont, wanted: AxisValues): TrueTypeFont {
    const axes = readAxes(font);
    const values = valuesFor(axes, wanted, toConsole);
    const location = locationOf(font, values);

    if (location.every(value => value === 0) && !font.tables.has("CFF2")) {
      const tables = new Map(font.tables);

      varyLayout(tables, location);

      return new TrueTypeFont(tables);
    }

    return new VariableFont(
      font,
      location,
      tablesAt(font, location, new Map(axes.map(({ tag }, i) => [tag, values[i]]))),
      nameAt(font, axes, values),
    );
  }

  override get name(): string {
    return this.ownName;
  }

  /** All tables of a font that has only this look */
  override get allTables(): Tables {
    const { outlines } = this;
    const glyphs = Array.from({ length: this.glyphCount }, (_, glyph) => glyph);
    const own = outlines
      ? [...metricTables(this, glyphs), ["CFF ", subsetCff(outlines, glyphs)] as const]
      : subsetTables(this, glyphs);

    return new Map([...this.tables, ...own.map(([tag, data]) => [tag, new Binary(data)] as const)]);
  }

  override get outlines(): Cff2Font | undefined {
    return this.ownOutlines;
  }

  override glyphData(glyph: number): Uint8Array {
    return this.vary(glyph).data;
  }

  override advance(glyph: number): number {
    const { widths } = this;

    if (widths) {
      return Math.round(this.source.advance(glyph) + widths.store.mapped(widths.map, glyph));
    }

    if (this.outlines) {
      return this.source.advance(glyph);
    }

    const { left, right } = this.vary(glyph);

    return Math.max(Math.round(right - left), 0);
  }

  override leftBearing(glyph: number): number {
    if (this.outlines) {
      return this.source.leftBearing(glyph);
    }

    const { data, left } = this.vary(glyph);

    return data.length ? new Binary(data).i16(2) - Math.round(left) : 0;
  }

  private vary(glyph: number): VariedGlyph {
    const { source, location, varied } = this;
    let result = varied.get(glyph);

    if (!result) {
      this.depth++;
      result = varyGlyph({
        gvar: source.table("gvar"),
        location,
        glyph,
        data: source.glyphData(glyph),
        advance: source.advance(glyph),
        leftBearing: source.leftBearing(glyph),
        part: part => (this.depth < MAX_DEPTH ? this.vary(part) : undefined),
      });
      this.depth--;
      varied.set(glyph, result);
    }

    return result;
  }
}

/**
 * The name that programs know this look by, such as "Inter-Bold"
 * (Adobe Technical Note 5902, "PostScript Name Generation for Variation Fonts").
 */
function nameAt(font: TrueTypeFont, axes: readonly FontAxis[], values: readonly number[]): string {
  if (values.every((value, i) => value === axes[i].default)) {
    return font.name;
  }

  const fvar = font.table("fvar");
  const size = fvar.u16(14);
  const start = fvar.u16(4) + fvar.u16(8) * fvar.u16(10);
  const hasNames = size >= 6 + axes.length * 4;
  const family = (font.nameEntry(25) ?? font.nameEntry(16) ?? font.nameEntry(1) ?? "Font").replace(
    /[^A-Za-z0-9]/g,
    "",
  );

  for (let i = 0; i < fvar.u16(12) && size; i++) {
    const at = start + i * size;

    if (values.every((value, axis) => Math.abs(fvar.fixed(at + 4 + axis * 4) - value) < 1e-4)) {
      const name = hasNames ? font.nameEntry(fvar.u16(at + 4 + axes.length * 4)) : undefined;
      const style = font.nameEntry(fvar.u16(at))?.replace(/[^A-Za-z0-9]/g, "");

      if (name ?? style) {
        return cleanName(name ?? `${family}-${style}`);
      }
    }
  }

  const changes = axes.map(({ tag, default: usual }, i) =>
    values[i] === usual ? "" : `_${Number(values[i].toFixed(3))}${tag.trim()}`,
  );

  return cleanName(family + changes.join(""));
}

/** Change the tables that replace and place glyphs. */
function varyLayout(tables: Tables, location: Location): void {
  const [gdef, gsub, gpos] = ["GDEF", "GSUB", "GPOS"].map(tag => tables.get(tag));

  if (gsub) {
    tables.set("GSUB", new Binary(varyFeatures(gsub, location)));
  }

  if (gpos) {
    const store = gdef && gdef.u32(0) >= 0x00010003 ? partAt(gdef, gdef.u32(14)) : undefined;
    const varied =
      store?.length && location.some(Boolean)
        ? new Binary(varyPositions(gpos, new VariationStore(store, location)))
        : gpos;

    tables.set("GPOS", new Binary(varyFeatures(varied, location)));
  }
}

/** The table "cvt ", which has distances that hints keep. */
function varyHints({ bytes }: Binary, cvar: Binary, location: Location): Uint8Array {
  const size = bytes.length >> 1;
  const table = new Binary(bytes.slice());
  const moved = new Float64Array(size);
  const changes = cvar.length
    ? readChanges({
        data: cvar,
        start: 4,
        shared: cvar.part(cvar.length),
        location,
        size,
        directions: 1,
      })
    : [];

  for (const { weight, indices, deltas } of changes) {
    for (const [i, delta] of deltas[0].entries()) {
      moved[indices?.[i] ?? i] += delta * weight;
    }
  }

  for (let i = 0; i < size; i++) {
    table.bytes.set(u16(Math.round(table.i16(i * 2) + moved[i])), i * 2);
  }

  return table.bytes;
}

/** The tables, with the numbers that they have at a location. */
function tablesAt(
  font: TrueTypeFont,
  location: Location,
  values: ReadonlyMap<string, number>,
): Tables {
  const tables = new Map(font.tables);
  const change = (tag: string, varied: (table: Binary) => Uint8Array) => {
    const table = tables.get(tag);

    if (table) {
      tables.set(tag, new Binary(varied(table)));
    }
  };
  const set = (tag: string, at: number, value: number) => {
    change(tag, ({ bytes }) => {
      const copy = bytes.slice();

      if (at + 2 <= copy.length) {
        copy.set(u16(Math.round(value)), at);
      }

      return copy;
    });
  };

  const mvar = font.table("MVAR");
  const measures = new VariationStore(partAt(mvar, mvar.u16(10)), location);

  for (let i = 0; i < mvar.u16(8); i++) {
    const at = 12 + i * mvar.u16(6);

    for (const [tag, place] of MEASURES[mvar.text(at, 4)] ?? []) {
      set(
        tag,
        place,
        font.table(tag).i16(place) + measures.delta(mvar.u16(at + 4), mvar.u16(at + 6)),
      );
    }
  }

  const weight = values.get("wght");
  const slant = values.get("slnt");

  if (weight !== undefined) {
    set("OS/2", 4, weight);
  }

  if (slant !== undefined) {
    change("post", ({ bytes }) => {
      const copy = bytes.slice();

      copy.set(u32(Math.round(slant * 0x10000)), 4);

      return copy;
    });
  }

  varyLayout(tables, location);
  change("cvt ", table => varyHints(table, font.table("cvar"), location));

  for (const tag of VARIATION_TABLES) {
    tables.delete(tag);
  }

  return tables;
}
