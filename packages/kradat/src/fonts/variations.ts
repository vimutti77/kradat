/**
 * Variable fonts: one file with all looks from light to bold, from narrow to wide, and others. It has
 * the usual look, and how every number of it changes along some axes.
 * https://learn.microsoft.com/typography/opentype/spec/otvaroverview
 */

import { type Reporter, reportValue } from "../syntax/errors";
import { Binary } from "./binary";
import type { TrueTypeFont } from "./truetype";

/** Something that can be changed in a variable font */
export interface FontAxis {
  /** Its four letters, such as "wght" for the weight, and "wdth" for the width */
  tag: string;
  /** What people call it, such as "Weight" */
  name: string;
  /** The smallest value that it can have */
  min: number;
  /** The largest value that it can have */
  max: number;
  /** The value of the usual look */
  default: number;
}

/** Values for some of the axes of a font, such as `{ wght: 700 }` */
export type AxisValues = Readonly<Record<string, number | undefined>>;

/** A value from -1 to 1 for each axis. 0 is the usual look */
export type Location = readonly number[];

/** Real fonts have at most 20 or so */
const MAX_AXES = 64;
/** How many regions one number can depend on. Real fonts have some dozens */
const MAX_REGIONS = 4096;

const EMPTY = new Binary(new Uint8Array(0));

/** 2 bits before the point, and 14 after it */
export const f2dot14 = (table: Binary, at: number): number => table.i16(at) / 0x4000;

/** The table "fvar". Fonts that have only one look have no axes. */
export function readAxes(font: TrueTypeFont): FontAxis[] {
  const fvar = font.table("fvar");
  const start = fvar.u16(4);
  const size = fvar.u16(10);
  const count = size < 20 ? 0 : Math.min(fvar.u16(8), MAX_AXES);

  return Array.from({ length: count }, (_, i) => {
    const at = start + i * size;
    const tag = fvar.text(at, 4);
    const usual = fvar.fixed(at + 8);

    return {
      tag,
      name: font.nameEntry(fvar.u16(at + 18)) ?? tag,
      min: Math.min(fvar.fixed(at + 4), usual),
      max: Math.max(fvar.fixed(at + 12), usual),
      default: usual,
    };
  });
}

/** A value for each axis of a font, in their order. The nearest one, if the font does not have it. */
export function valuesFor(
  axes: readonly FontAxis[],
  wanted: AxisValues,
  reporter: Reporter,
): number[] {
  const values = new Map<string, number>();

  for (const [tag, value] of Object.entries(wanted)) {
    if (value === undefined) {
      continue;
    }

    const axis = axes.find(axis => axis.tag === tag);

    if (!axis) {
      const known = axes.map(({ tag, min, max }) => `${tag} from ${min} to ${max}`).join(", ");

      reportValue(
        reporter,
        axes.length
          ? `The font has no axis ${tag}, only ${known}`
          : `The font has only one look, so ${tag} cannot be ${value}. Load a variable font`,
        ". It looks as without it",
      );
      continue;
    }

    const nearest = Math.min(Math.max(value, axis.min), axis.max);
    const used = Number.isNaN(nearest) ? axis.default : nearest;

    if (used !== value) {
      reportValue(
        reporter,
        `In this font, ${tag} goes from ${axis.min} to ${axis.max}, so it cannot be ${value}`,
        `. It is ${used} instead`,
      );
    }

    values.set(tag, used);
  }

  return axes.map(axis => values.get(axis.tag) ?? axis.default);
}

/** Where values are between the least and the most of the font, also with its table "avar". */
export function locationOf(font: TrueTypeFont, values: readonly number[]): number[] {
  const location = readAxes(font).map(({ min, max, default: usual }, i) => {
    const value = values[i];

    return value < usual ? (value - usual) / (usual - min) : (value - usual) / (max - usual || 1);
  });
  const avar = font.table("avar");
  const count = avar.u16(6);
  let at = 8;

  for (let axis = 0; axis < count; axis++) {
    const pairs = avar.u16(at);

    if (axis < location.length) {
      location[axis] = follow(avar, at + 2, pairs, location[axis]);
    }

    at += 2 + pairs * 4;
  }

  const rounded = location.map(toF2dot14);

  if (avar.u16(0) !== 2) {
    return rounded;
  }

  // Version 2: axes that change each other
  const store = new VariationStore(partAt(avar, avar.u32(at + 4)), rounded);
  const map = partAt(avar, avar.u32(at));

  return rounded.map((value, axis) =>
    toF2dot14(Math.min(Math.max(value + store.mapped(map, axis) / 0x4000, -1), 1)),
  );
}

const toF2dot14 = (value: number): number => Math.round(value * 0x4000) / 0x4000;

/** Look up a value in a list of pairs, and go straight from each to the next. */
function follow(table: Binary, start: number, count: number, value: number): number {
  for (let i = 0; i < count; i++) {
    const at = start + i * 4;
    const [from, to] = [f2dot14(table, at), f2dot14(table, at + 2)];

    if (value === from) {
      return to;
    }

    if (value < from && i > 0) {
      const [lastFrom, lastTo] = [f2dot14(table, at - 4), f2dot14(table, at - 2)];

      return lastTo + ((to - lastTo) * (value - lastFrom)) / (from - lastFrom || 1);
    }
  }

  return value;
}

/** Where an offset leads to. 0 is nowhere */
export const partAt = (table: Binary, offset: number): Binary =>
  offset ? table.part(offset) : EMPTY;

/** How much of a change is there at a place, which goes up from the start to the peak and down again. */
export function weightAt(value: number, start: number, peak: number, end: number): number {
  if (peak === 0 || value === peak || start > peak || peak > end || (start < 0 && end > 0)) {
    return 1;
  }

  if (value <= start || value >= end) {
    return 0;
  }

  return value < peak ? (value - start) / (peak - start) : (end - value) / (end - peak);
}

/** Changes of numbers that many tables of a font share the format of. */
export class VariationStore {
  private readonly weights = new Map<number, number>();
  private readonly known = new Map<number, number>();
  private readonly lists = new Map<number, readonly number[]>();
  private readonly regions: Binary;

  constructor(
    private readonly table: Binary,
    private readonly location: Location,
  ) {
    this.regions = partAt(table, table.u32(2));
  }

  /** How much a number changes that has this place in the store. */
  delta(outer: number, inner: number): number {
    const key = outer * 0x10000 + inner;
    let delta = this.known.get(key);

    if (delta === undefined) {
      delta = this.read(outer, inner);
      this.known.set(key, delta);
    }

    return delta;
  }

  /** How much each change of a part counts, for fonts that have the changes elsewhere. */
  weightsOf(outer: number): readonly number[] {
    let weights = this.lists.get(outer);

    if (!weights) {
      const data = this.part(outer);
      const count = Math.min(data.u16(4), MAX_REGIONS);

      weights = Array.from({ length: count }, (_, i) => this.weightOf(data.u16(6 + i * 2)));
      this.lists.set(outer, weights);
    }

    return weights;
  }

  private part(outer: number): Binary {
    const { table } = this;

    return partAt(table, outer < table.u16(6) ? table.u32(8 + outer * 4) : 0);
  }

  /** The same with a table that has the places, or without one if they are in the same order. */
  mapped(map: Binary, index: number): number {
    if (map.length === 0) {
      return this.delta(0, index);
    }

    const isLong = map.u8(0) === 1;
    const count = isLong ? map.u32(2) : map.u16(2);
    const format = map.u8(1);
    const size = ((format >> 4) & 3) + 1;
    // The last one is for all that follow
    const entry = map.uint((isLong ? 6 : 4) + Math.min(index, count - 1) * size, size);
    const innerSize = 2 ** ((format & 15) + 1);

    return count ? this.delta(Math.floor(entry / innerSize), entry % innerSize) : 0;
  }

  private read(outer: number, inner: number): number {
    const data = this.part(outer);
    const words = data.u16(2) & 0x7fff;
    // Twice as many bytes for each number
    const isLong = data.u16(2) >= 0x8000;
    const count = data.u16(4);
    const size = (count + words) * (isLong ? 2 : 1);
    let at = 6 + count * 2 + inner * size;
    let delta = 0;

    if (inner >= data.u16(0) || count > MAX_REGIONS || at + size > data.length) {
      return 0;
    }

    for (let i = 0; i < count; i++) {
      const weight = this.weightOf(data.u16(6 + i * 2));

      if (i < words) {
        delta += weight * (isLong ? data.i32(at) : data.i16(at));
        at += isLong ? 4 : 2;
      } else {
        delta += weight * (isLong ? data.i16(at) : data.i8(at));
        at += isLong ? 2 : 1;
      }
    }

    return delta;
  }

  /** How much the changes of a region count at this location. */
  weightOf(region: number): number {
    const { regions, location } = this;
    let weight = this.weights.get(region);

    if (weight === undefined) {
      const axes = regions.u16(0);

      weight = region < regions.u16(2) ? 1 : 0;

      for (let axis = 0; axis < axes && weight; axis++) {
        const at = 4 + (region * axes + axis) * 6;

        weight *= weightAt(
          location[axis] ?? 0,
          f2dot14(regions, at),
          f2dot14(regions, at + 2),
          f2dot14(regions, at + 4),
        );
      }

      this.weights.set(region, weight);
    }

    return weight;
  }
}
