/** Makes a font file with only one of the looks of a variable font. */

import { ByteBuffer, copyOfBytes } from "../../syntax/bytes";
import { PdfError } from "../../syntax/errors";
import { needKind, optionsOf, reporterOf } from "../../syntax/options";
import { Binary, u16, u32 } from "../binary";
import { subsetCff } from "../cff-subset";
import { writeTables } from "../sfnt";
import { TrueTypeFont } from "../truetype";
import { BoundingBox } from "./box";
import { Cff2Outlines } from "./cff2";
import { type VariedGlyph, varyGlyph } from "./glyph-variations";
import { nameAt, rename } from "./name";
import { readChanges } from "./tuple-variations";
import {
  axesOf,
  type AxisValues,
  type FontAxis,
  type Location,
  locationOf,
  partAt,
  valuesFor,
  VariationStore,
} from "./variations";
import { varyFeatures, varyPositions } from "./vary-layout";
import { WorkLimit } from "./work-limit";

/** The options of all functions here that read a font file */
export interface FontFileOptions {
  /** The index of the font in a font collection (.ttc). Defaults to 0, the first one */
  face?: number;
}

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

/**
 * Extract the axes of a variable font, which are the properties that you can change. For a font
 * with only one look, the list is empty.
 *
 * @param file The bytes of the font: TTF, OTF, TTC or WOFF
 */
export const extractFontAxes = (
  file: Uint8Array | ArrayBuffer,
  options: FontFileOptions = {},
): FontAxis[] => axesOf(read(file, options));

/**
 * Extract one look of a variable font as its own font file, for `loadFont()`.
 *
 * @param file The bytes of the font: TTF, OTF, TTC or WOFF
 * @param axes The values of the axes, such as `{ wght: 700 }` for bold letters. `extractFontAxes()`
 * lists the axes. An axis that you leave out has its default value, and `{}` is the default look
 */
export function extractStaticFont(
  file: Uint8Array | ArrayBuffer,
  axes: AxisValues,
  options: FontFileOptions = {},
): Uint8Array<ArrayBuffer> {
  needKind(axes, "object", "value for each axis");

  const font = read(file, options);
  const all = axesOf(font);
  const values = valuesFor(all, axes);

  return writeTables(new Look(font, all, values).tables());
}

function read(file: Uint8Array | ArrayBuffer, options: FontFileOptions): TrueTypeFont {
  const { face } = optionsOf(options, reporterOf());
  // A copy, because numbers in it change
  const font = TrueTypeFont.read(copyOfBytes(file), face);

  if (!font.tables.has("head")) {
    throw new PdfError(
      "invalid-file",
      "This is not a font file in the format TTF, OTF, TTC or WOFF",
    );
  }

  return font;
}

class Look {
  private readonly location: Location;
  private readonly limit = new WorkLimit();
  /** All tables of the font. Those with numbers that change are put in place of the others */
  private readonly changed: Map<string, Uint8Array>;

  constructor(
    private readonly font: TrueTypeFont,
    private readonly axes: readonly FontAxis[],
    private readonly values: readonly number[],
  ) {
    this.location = locationOf(font, values);
    this.changed = new Map(Array.from(font.tables, ([tag, { bytes }]) => [tag, bytes]));
  }

  tables(): Map<string, Uint8Array> {
    const { font, axes, values, changed } = this;
    const isUsual = values.every((value, i) => value === axes[i].default);
    const name = isUsual ? font.name : nameAt(font, axes, values);

    if (!isUsual) {
      changed.set("name", rename(font.table("name"), name));
      this.varyMeasures();
      this.varyHints();
    }

    this.varyLayout();

    if (font.tables.has("CFF2")) {
      this.writeOutlines(name);
    } else if (!isUsual) {
      this.varyGlyphs();
    }

    for (const tag of VARIATION_TABLES) {
      changed.delete(tag);
    }

    return changed;
  }

  /** Put numbers into a table, if it is there and long enough. */
  private set(tag: string, at: number, bytes: readonly number[]): void {
    const table = this.changed.get(tag);

    if (table && at + bytes.length <= table.length) {
      table.set(bytes, at);
    }
  }

  /** Numbers of the whole font, such as how high its letters are */
  private varyMeasures(): void {
    const { font, axes, values, location } = this;
    const mvar = font.table("MVAR");
    const measures = new VariationStore(partAt(mvar, mvar.u16(10)), location);

    for (let i = 0; i < mvar.u16(8); i++) {
      const at = 12 + i * mvar.u16(6);

      for (const [tag, place] of MEASURES[mvar.text(at, 4)] ?? []) {
        const delta = measures.delta(mvar.u16(at + 4), mvar.u16(at + 6));

        this.set(tag, place, u16(Math.round(font.table(tag).i16(place) + delta)));
      }
    }

    for (const [i, { tag }] of axes.entries()) {
      if (tag === "wght") {
        this.set("OS/2", 4, u16(Math.round(values[i])));
      } else if (tag === "slnt") {
        this.set("post", 4, u32(Math.round(values[i] * 0x10000)));
      }
    }
  }

  /** The table "cvt ", which has distances that hints keep */
  private varyHints(): void {
    const { font, location, limit } = this;
    const [table, cvar] = [font.table("cvt "), font.table("cvar")];
    const size = table.length >> 1;
    const moved = new Float64Array(size);
    const changes = cvar.length
      ? readChanges({
          data: cvar,
          start: 4,
          shared: cvar.part(cvar.length),
          location,
          size,
          directions: 1,
          limit,
        })
      : [];

    for (const { weight, indices, deltas } of changes) {
      for (const [i, delta] of deltas[0].entries()) {
        moved[indices?.[i] ?? i] += delta * weight;
      }
    }

    for (const [i, delta] of moved.entries()) {
      if (delta) {
        this.set("cvt ", i * 2, u16(Math.round(table.i16(i * 2) + delta)));
      }
    }
  }

  /** The tables that replace and place glyphs */
  private varyLayout(): void {
    const { font, location, changed } = this;
    const [gdef, gsub, gpos] = ["GDEF", "GSUB", "GPOS"].map(tag => font.table(tag));

    if (gsub.length) {
      changed.set("GSUB", varyFeatures(gsub, location));
    }

    if (gpos.length) {
      const store = gdef.u32(0) >= 0x00010003 ? partAt(gdef, gdef.u32(14)) : undefined;
      const varied =
        store?.length && location.some(Boolean)
          ? new Binary(varyPositions(gpos, new VariationStore(store, location)))
          : gpos;

      changed.set("GPOS", varyFeatures(varied, location));
    }
  }

  /** How much wider the glyphs are, for fonts that say so in a table of its own */
  private widthOf(): ((glyph: number) => number) | undefined {
    const { font, location } = this;
    const hvar = font.table("HVAR");

    if (hvar.length === 0) {
      return undefined;
    }

    const store = new VariationStore(partAt(hvar, hvar.u32(4)), location);
    const map = partAt(hvar, hvar.u32(8));

    return glyph => Math.round(font.advance(glyph) + store.mapped(map, glyph));
  }

  /** Outlines in the format CFF2 */
  private writeOutlines(name: string): void {
    const { font, location, limit, changed } = this;
    const glyphs = Array.from({ length: font.glyphCount }, (_, glyph) => glyph);
    const widths = glyphs.map(this.widthOf() ?? (glyph => font.advance(glyph)));
    const outlines = new Cff2Outlines(font.table("CFF2").bytes, { location, name, widths, limit });

    changed.set("CFF ", subsetCff(outlines, glyphs));
    this.set("head", 36, outlines.box.flatMap(u16));
    this.writeWidths(glyphs.map(glyph => [widths[glyph], font.leftBearing(glyph)]));
  }

  /** Outlines in the format TrueType */
  private varyGlyphs(): void {
    const { font, changed } = this;
    const width = this.widthOf();
    const glyphs = this.glyphs();
    const glyf = new ByteBuffer(font.table("glyf").length + 1024);
    const ends = [0];
    const box = new BoundingBox();

    for (const { data } of glyphs) {
      glyf.append(data);
      glyf.append(new Uint8Array(-data.length & 3));
      ends.push(glyf.length);

      if (data.length) {
        const glyph = new Binary(data);

        box.add(glyph.i16(2), glyph.i16(4));
        box.add(glyph.i16(6), glyph.i16(8));
      }
    }

    const isLong = glyf.length > 0x1fffe;

    changed.set("glyf", glyf.finish());
    changed.set(
      "loca",
      numbers(
        isLong ? 4 : 2,
        ends.map(end => (isLong ? end : end / 2)),
      ),
    );
    this.set("head", 36, box.rounded.flatMap(u16));
    this.set("head", 50, u16(isLong ? 1 : 0));
    this.writeWidths(
      glyphs.map(({ data, left, right }, glyph) => [
        width?.(glyph) ?? Math.max(Math.round(right - left), 0),
        data.length ? new Binary(data).i16(2) - Math.round(left) : 0,
      ]),
    );
  }

  private glyphs(): VariedGlyph[] {
    const { font, location, limit } = this;
    const gvar = font.table("gvar");
    const known = new Map<number, VariedGlyph>();
    let depth = 0;
    const vary = (glyph: number): VariedGlyph => {
      let varied = known.get(glyph);

      if (!varied) {
        depth++;
        varied = varyGlyph({
          gvar,
          location,
          glyph,
          data: font.glyphData(glyph),
          advance: font.advance(glyph),
          leftBearing: font.leftBearing(glyph),
          part: part => (depth < MAX_DEPTH ? vary(part) : undefined),
          limit,
        });
        depth--;
        known.set(glyph, varied);
      }

      return varied;
    };

    return Array.from({ length: font.glyphCount }, (_, glyph) => vary(glyph));
  }

  /** @param widths How wide each glyph is, and how much of that is empty at its start */
  private writeWidths(
    widths: ReadonlyArray<readonly [advance: number, leftBearing: number]>,
  ): void {
    this.changed.set("hmtx", numbers(2, widths.flat()));
    this.set("hhea", 34, u16(widths.length));
  }
}

/** Numbers of 2 or 4 bytes */
function numbers(size: 2 | 4, values: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * size);
  const view = new DataView(bytes.buffer);

  for (const [i, value] of values.entries()) {
    if (size === 2) {
      view.setUint16(i * 2, value);
    } else {
      view.setUint32(i * 4, value);
    }
  }

  return bytes;
}
