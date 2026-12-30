/**
 * The tables GSUB and GPOS at a place between the looks of a variable font: as a font would have them
 * that has only this look, so that plugins can use them too.
 * https://learn.microsoft.com/typography/opentype/spec/chapter2#featurevariations-table
 */

import { Binary, u16 } from "kradat/internal";

import { f2dot14, type Location, partAt, type VariationStore } from "./variations";

/** The kind of a small table that says where a number of the font changes, and not that of a screen */
const VARIATION = 0x8000;
/** How many parts of a table are looked at. Real fonts need up to 80,000, and damaged ones never end */
const MAX_STEPS = 1 << 20;

const Type = {
  Single: 1,
  Pair: 2,
  Cursive: 3,
  MarkToBase: 4,
  MarkToLigature: 5,
  MarkToMark: 6,
  Extension: 9,
} as const;

/** GPOS, where all distances are those of the location. */
export function varyPositions(table: Binary, store: VariationStore): Uint8Array {
  const vary = new PositionVariations(table, store);

  vary.visitLookups();

  return vary.bytes;
}

class PositionVariations {
  readonly bytes: Uint8Array;
  /** Several things can share the same part, and the same number */
  private readonly visited = new Set<number>();
  private readonly isChanged: Uint8Array;
  private steps = 0;

  constructor(
    private readonly table: Binary,
    private readonly store: VariationStore,
  ) {
    this.bytes = table.bytes.slice();
    this.isChanged = new Uint8Array(table.length);
  }

  visitLookups(): void {
    const { table } = this;
    const lookups = table.u16(8);

    for (const lookup of this.offsets(lookups, lookups)) {
      const type = table.u16(lookup);

      for (const subtable of this.offsets(lookup + 4, lookup)) {
        if (type === Type.Extension) {
          this.visitSubtable(table.u16(subtable + 2), subtable + table.u32(subtable + 4));
        } else {
          this.visitSubtable(type, subtable);
        }
      }
    }
  }

  /** Where a list of offsets leads to, without those that lead nowhere. */
  private offsets(list: number, base: number, count = this.table.u16(list)): number[] {
    const places: number[] = [];

    for (let i = 0; i < count && this.step(); i++) {
      const offset = this.table.u16(list + 2 + i * 2);

      if (offset) {
        places.push(base + offset);
      }
    }

    return places;
  }

  private step(): boolean {
    return this.steps++ < MAX_STEPS;
  }

  /** Whether something is not known yet. */
  private isNew(at: number): boolean {
    return !this.visited.has(at) && this.step() && Boolean(this.visited.add(at));
  }

  private visitSubtable(type: number, at: number): void {
    const { table } = this;

    if (!this.isNew(at)) {
      return;
    }

    switch (type) {
      case Type.Single:
        this.visitSingle(at);
        break;
      case Type.Pair:
        this.visitPairs(at);
        break;
      case Type.Cursive:
        this.offsets(at + 4, at, table.u16(at + 4) * 2).forEach(anchor => this.visitAnchor(anchor));
        break;
      case Type.MarkToBase:
      case Type.MarkToMark:
        this.visitMarks(at + table.u16(at + 8));
        this.visitAnchors(at + table.u16(at + 10), table.u16(at + 6));
        break;
      case Type.MarkToLigature: {
        const ligatures = at + table.u16(at + 10);

        this.visitMarks(at + table.u16(at + 8));

        for (const ligature of this.offsets(ligatures, ligatures)) {
          this.visitAnchors(ligature, table.u16(at + 6));
        }

        break;
      }
    }
  }

  private visitSingle(at: number): void {
    const { table } = this;
    const format = table.u16(at + 4);
    const size = sizeOf(format);

    if (table.u16(at) === 1) {
      this.visitValue(at + 6, format, at);
    } else if (format >= 0x10) {
      for (let i = 0; i < table.u16(at + 6) && this.step(); i++) {
        this.visitValue(at + 8 + i * size, format, at);
      }
    }
  }

  private visitPairs(at: number): void {
    const { table } = this;
    const [first, second] = [table.u16(at + 4), table.u16(at + 6)];
    const [firstSize, size] = [sizeOf(first), sizeOf(first) + sizeOf(second)];
    const visitBoth = (value: number, base: number) => {
      this.visitValue(value, first, base);
      this.visitValue(value + firstSize, second, base);
    };

    if ((first | second) < 0x10) {
      return;
    }

    if (table.u16(at) === 1) {
      for (const set of this.offsets(at + 8, at).filter(set => this.isNew(set))) {
        for (let i = 0; i < table.u16(set) && this.step(); i++) {
          visitBoth(set + 4 + i * (size + 2), set);
        }
      }
    } else {
      const count = table.u16(at + 12) * table.u16(at + 14);

      for (let i = 0; i < count && this.step(); i++) {
        visitBoth(at + 16 + i * size, at);
      }
    }
  }

  private visitMarks(at: number): void {
    const { table } = this;

    for (let i = 0; i < table.u16(at) && this.step(); i++) {
      this.visitAnchor(at + table.u16(at + 4 + i * 4));
    }
  }

  private visitAnchors(at: number, classCount: number): void {
    for (const anchor of this.offsets(at, at, this.table.u16(at) * classCount)) {
      this.visitAnchor(anchor);
    }
  }

  private visitAnchor(at: number): void {
    const { table } = this;

    if (table.u16(at) === 3) {
      this.change(at + 2, at, table.u16(at + 6));
      this.change(at + 4, at, table.u16(at + 8));
    }
  }

  /** A record of up to four numbers, and behind them where their changes are */
  private visitValue(start: number, format: number, base: number): void {
    let at = start;
    const places = [0, 1, 2, 3].map(bit => (format & (1 << bit) ? (at += 2) - 2 : undefined));

    for (const [bit, place] of places.entries()) {
      if (format & (0x10 << bit)) {
        const offset = this.table.u16(at);

        at += 2;

        if (place !== undefined) {
          this.change(place, base, offset);
        }
      }
    }
  }

  private change(place: number, base: number, offset: number): void {
    const { table, bytes, store } = this;
    const at = base + offset;

    if (
      offset &&
      table.u16(at + 4) === VARIATION &&
      place + 2 <= table.length &&
      !this.isChanged[place]
    ) {
      this.isChanged[place] = 1;

      const delta = store.delta(table.u16(at), table.u16(at + 2));

      bytes.set(u16(Math.round(table.i16(place) + delta)), place);
    }
  }
}

const sizeOf = (format: number): number => {
  let size = 0;

  for (let bits = format & 0xff; bits; bits >>= 1) {
    size += (bits & 1) * 2;
  }

  return size;
};

/**
 * GSUB or GPOS with the features that a location has. Other looks can have other ones: a bold dollar
 * sign often has no line through its middle.
 */
export function varyFeatures(table: Binary, location: Location): Uint8Array {
  if (table.u16(2) === 0) {
    return table.bytes;
  }

  const variations = partAt(table, table.u32(10));
  const count = Math.min(variations.u32(4), variations.length / 8);

  for (let i = 0; i < count; i++) {
    const record = 8 + i * 8;

    if (isInside(partAt(variations, variations.u32(record)), location)) {
      return withFeatures(table, partAt(variations, variations.u32(record + 4)));
    }
  }

  return withoutVariations(table);
}

/** The same with a header that has no place for them */
function withoutVariations({ bytes }: Binary): Uint8Array {
  const copy = bytes.slice();

  copy.set([0, 0], 2);

  return copy;
}

/** Whether all conditions are true. */
function isInside(conditions: Binary, location: Location): boolean {
  const count = conditions.u16(0);

  for (let i = 0; i < count; i++) {
    const condition = partAt(conditions, conditions.u32(2 + i * 4));
    const value = location[condition.u16(2)] ?? 0;

    if (condition.u16(0) !== 1 || value < f2dot14(condition, 4) || value > f2dot14(condition, 6)) {
      return false;
    }
  }

  return true;
}

function withFeatures(table: Binary, changes: Binary): Uint8Array {
  const list = table.part(table.u16(6));
  const count = list.u16(0);
  const others = new Map<number, Binary>();

  for (let i = 0; i < changes.u16(4); i++) {
    const at = 6 + i * 6;

    others.set(changes.u16(at), partAt(changes, changes.u32(at + 2)));
  }

  const names: number[] = [];
  const features: number[] = [];

  for (let i = 0; i < count && features.length < 0x10000; i++) {
    const at = 2 + i * 6;
    const feature = others.get(i) ?? list.part(list.u16(at + 4));
    const lookups = feature.u16(2);

    names.push(...list.bytes.subarray(at, at + 4), ...u16(2 + count * 6 + features.length));
    // What it is called is for programs that list the features
    features.push(0, 0, ...u16(lookups), ...feature.part(4, lookups * 2).bytes);
  }

  const added = [...u16(count), ...names, ...features];
  const [scripts, lookups] = [table.u16(4) + added.length, table.u16(8) + added.length];

  // The new list goes in front of the old table. All parts of that count from their own start
  return Math.max(scripts, lookups, features.length) > 0xffff - 10
    ? withoutVariations(table)
    : Uint8Array.from([
        ...[0x0001, 0, scripts + 10, 10, lookups + 10].flatMap(u16),
        ...added,
        ...table.bytes,
      ]);
}
