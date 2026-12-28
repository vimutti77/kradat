/**
 * What the OpenType tables for replacing glyphs (GSUB) and for placing them (GPOS) share.
 * https://learn.microsoft.com/typography/opentype/spec/chapter2
 */

import { Binary } from "./binary";

/** Kinds of glyphs, as the table GDEF numbers them */
export const GlyphKind = { Unknown: 0, Base: 1, Ligature: 2, Mark: 3 } as const;

/** A glyph on its way from the text to the page. All measures are in the units of the font. */
export interface Slot {
  glyph: number;
  kind: number;
  /** The part of the text that it stands for. Empty for one that only adds to another one */
  start: number;
  end: number;
  advance: number;
  x: number;
  y: number;
  /** Tells which marks belong to which ligature. 0 for none */
  ligature: number;
  /** For a ligature, how many letters it is made of. For a mark, which of them it belongs to */
  component: number;
  /** How many glyphs before this mark the one is that it sits on. 0 for none */
  attached: number;
}

/** Glyphs of a list, with their places in it. */
export type Coverage = ReadonlyMap<number, number>;

function readCoverage(table: Binary): Coverage {
  const coverage = new Map<number, number>();
  const count = table.u16(2);

  for (let i = 0; i < count; i++) {
    if (table.u16(0) === 1) {
      coverage.set(table.u16(4 + i * 2), i);
    } else {
      const range = 4 + i * 6;
      const [first, last, index] = [table.u16(range), table.u16(range + 2), table.u16(range + 4)];

      for (let glyph = first; glyph <= last; glyph++) {
        coverage.set(glyph, index + glyph - first);
      }
    }
  }

  return coverage;
}

/** Classes of glyphs. The ones that are not there have class 0 */
export type Classes = ReadonlyMap<number, number>;

export function readClasses(table: Binary): Classes {
  const classes = new Map<number, number>();

  if (table.u16(0) === 1) {
    const first = table.u16(2);

    for (let i = 0; i < table.u16(4); i++) {
      classes.set(first + i, table.u16(6 + i * 2));
    }
  } else {
    for (let i = 0; i < table.u16(2); i++) {
      const range = 4 + i * 6;

      for (let glyph = table.u16(range); glyph <= table.u16(range + 2); glyph++) {
        classes.set(glyph, table.u16(range + 4));
      }
    }
  }

  return classes;
}

/** The table GDEF: what kinds of glyphs there are. */
export class GlyphKinds {
  private readonly kinds?: Classes;
  private readonly markClasses?: Classes;
  private readonly markSets: Coverage[] = [];

  constructor(table: Binary | undefined) {
    if (!table) {
      return;
    }

    const [kinds, markClasses] = [table.u16(4), table.u16(10)];

    this.kinds = kinds ? readClasses(table.part(kinds)) : undefined;
    this.markClasses = markClasses ? readClasses(table.part(markClasses)) : undefined;

    const sets = table.u32(0) >= 0x00010002 ? table.u16(12) : 0;

    for (let i = 0; sets && i < table.u16(sets + 2); i++) {
      this.markSets.push(readCoverage(table.part(sets + table.u32(sets + 4 + i * 4))));
    }
  }

  /** The kind of a glyph, or the given one if the font does not tell any. */
  of(glyph: number, fallback: number): number {
    return this.kinds ? (this.kinds.get(glyph) ?? GlyphKind.Unknown) : fallback;
  }

  /** Whether a lookup acts as if the glyph was not there. */
  isIgnored({ glyph, kind }: Slot, { flags, markSet }: Lookup): boolean {
    switch (kind) {
      case GlyphKind.Base:
        return (flags & 0x02) !== 0;
      case GlyphKind.Ligature:
        return (flags & 0x04) !== 0;
      case GlyphKind.Mark:
        return (
          (flags & 0x08) !== 0 ||
          ((flags & 0x10) !== 0
            ? !this.markSets[markSet]?.has(glyph)
            : flags >> 8 !== 0 && this.markClasses?.get(glyph) !== flags >> 8)
        );
      default:
        return false;
    }
  }
}

export interface Lookup {
  type: number;
  flags: number;
  markSet: number;
  subtables: Subtable[];
}

/** A part of a lookup, with what was read from it so far. */
export class Subtable {
  private lazyCoverage?: Coverage;
  private readonly coverages = new Map<number, Coverage>();
  private readonly classes = new Map<number, Classes>();
  /** For lookups that start others */
  rules?: RuleSet;

  constructor(readonly table: Binary) {}

  get format(): number {
    return this.table.u16(0);
  }

  /** The glyphs that it can start with. Nearly all types have them here */
  get coverage(): Coverage {
    return (this.lazyCoverage ??= this.coverageAt(this.table.u16(2)));
  }

  coverageAt(offset: number): Coverage {
    let coverage = this.coverages.get(offset);

    if (!coverage) {
      coverage = offset ? readCoverage(this.table.part(offset)) : new Map<number, number>();
      this.coverages.set(offset, coverage);
    }

    return coverage;
  }

  classesAt(offset: number): Classes {
    let classes = this.classes.get(offset);

    if (!classes) {
      classes = offset ? readClasses(this.table.part(offset)) : new Map<number, number>();
      this.classes.set(offset, classes);
    }

    return classes;
  }
}

/** A lookup that starts others can start itself again. Real fonts are far from this */
const MAX_DEPTH = 16;

/** GSUB or GPOS */
export abstract class LayoutTable {
  private readonly lookups = new Map<number, Lookup>();
  private readonly plans = new Map<string, Lookup[]>();
  private depth = 0;
  private lazyScripts?: ReadonlyMap<string, number>;

  /** The type of lookup that only leads to one of another type, further away */
  protected abstract readonly extensionType: number;
  protected abstract readonly contextType: number;

  constructor(
    protected readonly table: Binary,
    protected readonly kinds: GlyphKinds,
  ) {}

  /** Try all lookups of the features, in their order. */
  apply(slots: Slot[], script: string, features: readonly string[]): void {
    for (const lookup of this.plan(script, features)) {
      this.run(slots, lookup);
    }
  }

  /** Whether the font has a feature for a writing system. */
  has(script: string, feature: string): boolean {
    return this.plan(script, [feature]).length > 0;
  }

  protected abstract applySubtable(
    slots: Slot[],
    index: number,
    lookup: Lookup,
    subtable: Subtable,
  ): number | undefined;

  protected run(slots: Slot[], lookup: Lookup): void {
    for (let i = 0; i < slots.length;) {
      i = this.applyAt(slots, i, lookup) ?? i + 1;
    }
  }

  /** Apply the first subtable that fits. */
  private applyAt(slots: Slot[], index: number, lookup: Lookup): number | undefined {
    if (this.kinds.isIgnored(slots[index], lookup)) {
      return undefined;
    }

    for (const subtable of lookup.subtables) {
      const next =
        lookup.type === this.contextType || lookup.type === this.contextType + 1
          ? this.applyContext(slots, index, lookup, subtable)
          : this.applySubtable(slots, index, lookup, subtable);

      if (next !== undefined) {
        return next;
      }
    }

    return undefined;
  }

  /** The next glyph that a lookup sees, or -1. */
  protected next(slots: readonly Slot[], index: number, lookup: Lookup): number {
    for (let i = index + 1; i < slots.length; i++) {
      if (!this.kinds.isIgnored(slots[i], lookup)) {
        return i;
      }
    }

    return -1;
  }

  protected previous(slots: readonly Slot[], index: number, lookup: Lookup): number {
    for (let i = index - 1; i >= 0; i--) {
      if (!this.kinds.isIgnored(slots[i], lookup)) {
        return i;
      }
    }

    return -1;
  }

  /** The lookups for some features. All of them take turns in the order that the font has */
  private plan(script: string, features: readonly string[]): Lookup[] {
    const key = `${script} ${features.join(" ")}`;
    let plan = this.plans.get(key);

    if (!plan) {
      plan = [...this.lookupsOf(script, new Set(features))]
        .sort((a, b) => a - b)
        .map(index => this.lookup(index))
        .filter(lookup => lookup !== undefined);
      this.plans.set(key, plan);
    }

    return plan;
  }

  private lookupsOf(script: string, wanted: ReadonlySet<string>): Set<number> {
    const { table } = this;
    const lookups = new Set<number>();
    const language = this.languageOf(script);

    if (!language) {
      return lookups;
    }

    const list = table.u16(6);
    const required = language.u16(2);
    const indices = Array.from({ length: language.u16(4) }, (_, i) => language.u16(6 + i * 2));

    for (const index of required === 0xffff ? indices : [required, ...indices]) {
      const record = list + 2 + index * 6;

      if (index < table.u16(list) && (index === required || wanted.has(table.text(record, 4)))) {
        const feature = list + table.u16(record + 4);

        for (let i = 0; i < table.u16(feature + 2); i++) {
          lookups.add(table.u16(feature + 4 + i * 2));
        }
      }
    }

    return lookups;
  }

  /** Whether the font names a writing system. */
  knows(script: string): boolean {
    return this.scripts.has(script);
  }

  /** Where the font has its writing systems, by their names */
  private get scripts(): ReadonlyMap<string, number> {
    if (!this.lazyScripts) {
      const { table } = this;
      const list = table.u16(4);

      this.lazyScripts = new Map(
        Array.from({ length: table.u16(list) }, (_, i) => [
          table.text(list + 2 + i * 6, 4),
          list + table.u16(list + 6 + i * 6),
        ]),
      );
    }

    return this.lazyScripts;
  }

  /** What the font has for a writing system, or for all that it does not name. */
  private languageOf(script: string): Binary | undefined {
    const { table, scripts } = this;
    const found = [script, "DFLT", "latn"].map(tag => scripts.get(tag)).find(Boolean);
    const language = found && table.u16(found);

    return found && language ? table.part(found + language) : undefined;
  }

  private lookup(index: number): Lookup | undefined {
    const { table } = this;
    const known = this.lookups.get(index);

    if (known) {
      return known;
    }

    const list = table.u16(8);

    if (index >= table.u16(list)) {
      return undefined;
    }

    const at = list + table.u16(list + 2 + index * 2);
    const count = table.u16(at + 4);
    let type = table.u16(at);
    const subtables = Array.from({ length: count }, (_, i) => {
      const start = at + table.u16(at + 6 + i * 2);

      if (table.u16(at) !== this.extensionType) {
        return new Subtable(table.part(start));
      }

      type = table.u16(start + 2);

      return new Subtable(table.part(start + table.u32(start + 4)));
    });
    const lookup = {
      type,
      flags: table.u16(at + 2),
      markSet: table.u16(at + 6 + count * 2),
      subtables,
    };

    this.lookups.set(index, lookup);

    return lookup;
  }

  /** Start other lookups where a sequence of glyphs is found. */
  private applyContext(
    slots: Slot[],
    index: number,
    lookup: Lookup,
    subtable: Subtable,
  ): number | undefined {
    const rules = (subtable.rules ??= readRules(subtable, lookup.type !== this.contextType));

    for (const rule of rules.rulesFor(slots[index].glyph)) {
      const positions = this.match(slots, index, lookup, rule, rules);

      if (positions) {
        return this.applyRule(slots, positions, rule);
      }
    }

    return undefined;
  }

  /** Where the glyphs of a rule are, if all of them are there. */
  private match(
    slots: readonly Slot[],
    index: number,
    lookup: Lookup,
    { back, input, ahead }: Rule,
    { matches }: RuleSet,
  ): number[] | undefined {
    const positions = [index];
    let at = index;

    for (const value of input) {
      at = this.next(slots, at, lookup);

      if (at < 0 || !matches("input", slots[at].glyph, value)) {
        return undefined;
      }

      positions.push(at);
    }

    for (const value of ahead) {
      at = this.next(slots, at, lookup);

      if (at < 0 || !matches("ahead", slots[at].glyph, value)) {
        return undefined;
      }
    }

    at = index;

    for (const value of back) {
      at = this.previous(slots, at, lookup);

      if (at < 0 || !matches("back", slots[at].glyph, value)) {
        return undefined;
      }
    }

    return positions;
  }

  private applyRule(slots: Slot[], positions: number[], { actions }: Rule): number {
    let end = positions[positions.length - 1] + 1;

    if (this.depth < MAX_DEPTH) {
      this.depth++;

      for (const [place, index] of actions) {
        const lookup = this.lookup(index);

        if (!lookup || place >= positions.length || positions[place] >= slots.length) {
          continue;
        }

        const before = slots.length;

        this.applyAt(slots, positions[place], lookup);

        const added = slots.length - before;

        if (added !== 0) {
          const at = positions[place];

          end = Math.max(end + added, at);
          // New glyphs take places of their own, and glyphs that are gone lose theirs
          positions.splice(
            place + 1,
            Math.max(-added, 0),
            ...Array.from({ length: Math.max(added, 0) }, (_, i) => at + 1 + i),
          );

          for (let i = place + 1 + Math.max(added, 0); i < positions.length; i++) {
            positions[i] += added;
          }
        }
      }

      this.depth--;
    }

    return Math.max(end, positions[0] + 1);
  }
}

/** Glyphs, classes or lists of glyphs, in the order that they are looked for */
interface Rule {
  /** Before the first glyph, going back */
  back: number[];
  /** Behind the first glyph */
  input: number[];
  ahead: number[];
  /** Which lookup to start at which glyph */
  actions: Array<[place: number, lookup: number]>;
}

interface RuleSet {
  rulesFor(glyph: number): readonly Rule[];
  readonly matches: (part: "back" | "input" | "ahead", glyph: number, value: number) => boolean;
}

/** Reads numbers one after the other */
function sequence(table: Binary, start: number) {
  let at = start;

  return {
    next: (): number => table.u16((at += 2) - 2),
    list(count: number): number[] {
      return Array.from({ length: Math.min(count, table.length / 2) }, () => this.next());
    },
  };
}

function readRules(subtable: Subtable, isChained: boolean): RuleSet {
  const { table, format } = subtable;

  if (format === 3) {
    // One rule, with a list of glyphs for each place
    const numbers = sequence(table, 2);
    const back = isChained ? numbers.list(numbers.next()) : [];
    const count = numbers.next();
    const actionCount = isChained ? 0 : numbers.next();
    const [first, ...input] = numbers.list(count);
    const ahead = isChained ? numbers.list(numbers.next()) : [];
    const actions = readActions(numbers, isChained ? numbers.next() : actionCount);
    const rules = [{ back, input, ahead, actions }];

    return {
      rulesFor: glyph => (first && subtable.coverageAt(first).has(glyph) ? rules : []),
      matches: (_, glyph, value) => subtable.coverageAt(value).has(glyph),
    };
  }

  // Rules by the first glyph, or by its class
  const byClass = format === 2;
  const sets = byClass ? (isChained ? 10 : 6) : 4;
  const classes = {
    back: subtable.classesAt(byClass ? table.u16(4) : 0),
    input: subtable.classesAt(byClass ? table.u16(isChained ? 6 : 4) : 0),
    ahead: subtable.classesAt(byClass && isChained ? table.u16(8) : 0),
  };
  const known = new Map<number, Rule[]>();

  return {
    rulesFor(glyph) {
      const place = subtable.coverage.get(glyph);

      if (place === undefined) {
        return [];
      }

      const set = byClass ? (classes.input.get(glyph) ?? 0) : place;
      let rules = known.get(set);

      if (!rules) {
        const offset = set < table.u16(sets) ? table.u16(sets + 2 + set * 2) : 0;

        rules = offset ? readRuleSet(table.part(offset), isChained) : [];
        known.set(set, rules);
      }

      return rules;
    },
    matches: byClass
      ? (part, glyph, value) => (classes[part].get(glyph) ?? 0) === value
      : (_, glyph, value) => glyph === value,
  };
}

function readActions(numbers: ReturnType<typeof sequence>, count: number): Array<[number, number]> {
  return Array.from({ length: Math.min(count, 0xff) }, () => [numbers.next(), numbers.next()]);
}

const readRuleSet = (table: Binary, isChained: boolean): Rule[] =>
  Array.from({ length: table.u16(0) }, (_, i) => {
    const numbers = sequence(table, table.u16(2 + i * 2));

    if (isChained) {
      return {
        back: numbers.list(numbers.next()),
        input: numbers.list(numbers.next() - 1),
        ahead: numbers.list(numbers.next()),
        actions: readActions(numbers, numbers.next()),
      };
    }

    const [count, actionCount] = [numbers.next(), numbers.next()];

    return {
      back: [],
      input: numbers.list(count - 1),
      ahead: [],
      actions: readActions(numbers, actionCount),
    };
  });
