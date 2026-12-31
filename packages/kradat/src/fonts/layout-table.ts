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
  /** For a glyph that was divided into several, which of them it is. 0 for the first and for all others */
  part: number;
  /** How many glyphs before this mark the one is that it sits on. 0 for none */
  attached: number;
}

/**
 * Numbers that a font has for some of its glyphs. Each is looked up when it is needed, because a
 * text has few of the glyphs, and damaged fonts have thousands of tables with all of them.
 */
export class GlyphNumbers {
  private readonly known = new Map<number, number>();

  /** @param find Gives -1 for glyphs that are not there */
  constructor(private readonly find: (glyph: number) => number) {}

  get(glyph: number): number | undefined {
    let value = this.known.get(glyph);

    if (value === undefined) {
      value = this.find(glyph);
      this.known.set(glyph, value);
    }

    return value < 0 ? undefined : value;
  }

  has(glyph: number): boolean {
    return this.get(glyph) !== undefined;
  }
}

const NONE = new GlyphNumbers(() => -1);

/** The places of glyphs in a list. */
const readCoverage = (table: Binary): GlyphNumbers =>
  new GlyphNumbers(
    table.u16(0) === 1
      ? glyph => {
          const at = lastUpTo(table, 2, glyph);

          return at >= 0 && table.u16(4 + at * 2) === glyph ? at : -1;
        }
      : glyph => {
          const range = rangeWith(table, glyph);

          return range < 0 ? -1 : table.u16(range + 4) + glyph - table.u16(range);
        },
  );

/** The classes of glyphs. Those that are not there have class 0. */
export function readClasses(table: Binary): GlyphNumbers {
  const first = table.u16(2);
  const count = table.u16(4);

  return new GlyphNumbers(
    table.u16(0) === 1
      ? glyph => (glyph >= first && glyph < first + count ? table.u16(6 + (glyph - first) * 2) : -1)
      : glyph => {
          const range = rangeWith(table, glyph);

          return range < 0 ? -1 : table.u16(range + 4);
        },
  );
}

/** Where the range of glyphs is that has this one, or -1. */
function rangeWith(table: Binary, glyph: number): number {
  const range = 4 + lastUpTo(table, 6, glyph) * 6;

  return range >= 4 && glyph <= table.u16(range + 2) ? range : -1;
}

/** Which item of a list in order is the last one that does not start behind a glyph, or -1. */
function lastUpTo(table: Binary, itemSize: number, glyph: number): number {
  let low = 0;
  let high = table.u16(2);

  while (low < high) {
    const middle = (low + high) >> 1;

    if (table.u16(4 + middle * itemSize) <= glyph) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }

  return low - 1;
}

/** The table GDEF: what kinds of glyphs there are. */
export class GlyphKinds {
  private readonly kinds?: GlyphNumbers;
  private readonly markClasses?: GlyphNumbers;
  private readonly markSets = new Map<number, GlyphNumbers>();

  constructor(private readonly table: Binary | undefined) {
    if (!table) {
      return;
    }

    const [kinds, markClasses] = [table.u16(4), table.u16(10)];

    this.kinds = kinds ? readClasses(table.part(kinds)) : undefined;
    this.markClasses = markClasses ? readClasses(table.part(markClasses)) : undefined;
  }

  /** The kind of a glyph, or the given one if the font does not tell any. */
  of(glyph: number, fallback: number): number {
    return this.kinds ? (this.kinds.get(glyph) ?? GlyphKind.Unknown) : fallback;
  }

  /** Whether a lookup acts as if the glyph was not there. */
  isIgnored({ glyph, kind }: Slot, { flags, markSet }: LookupFilter): boolean {
    switch (kind) {
      case GlyphKind.Base:
        return (flags & 0x02) !== 0;
      case GlyphKind.Ligature:
        return (flags & 0x04) !== 0;
      case GlyphKind.Mark:
        return (
          (flags & 0x08) !== 0 ||
          ((flags & 0x10) !== 0
            ? !this.markSet(markSet).has(glyph)
            : flags >> 8 !== 0 && this.markClasses?.get(glyph) !== flags >> 8)
        );
      default:
        return false;
    }
  }

  /** The marks that a lookup sees, if it does not see all of them. */
  private markSet(index: number): GlyphNumbers {
    const { table } = this;
    let marks = this.markSets.get(index);

    if (!marks) {
      const sets = table && table.u32(0) >= 0x00010002 ? table.u16(12) : 0;

      marks =
        table && sets && index < table.u16(sets + 2)
          ? readCoverage(table.part(sets + table.u32(sets + 4 + index * 4)))
          : NONE;
      this.markSets.set(index, marks);
    }

    return marks;
  }
}

/** Which glyphs a lookup does not see */
export interface LookupFilter {
  readonly flags: number;
  readonly markSet: number;
}

export class Lookup implements LookupFilter {
  readonly type: number;
  readonly flags: number;
  readonly markSet: number;
  /** How many subtables it has */
  readonly count: number;
  private readonly known: Subtable[] = [];

  /** @param extensionType The type of lookup that only leads to one of another type, further away */
  constructor(
    private readonly table: Binary,
    private readonly extensionType: number,
  ) {
    this.count = table.u16(4);
    this.type = this.isExtension ? table.u16(table.u16(6) + 2) : table.u16(0);
    this.flags = table.u16(2);
    this.markSet = table.u16(6 + this.count * 2);
  }

  /** One of the subtables. They are read in their order, and only as far as they are needed. */
  subtable(index: number): Subtable {
    return (this.known[index] ??= this.readSubtable(index));
  }

  private get isExtension(): boolean {
    return this.table.u16(0) === this.extensionType;
  }

  private readSubtable(index: number): Subtable {
    const { table } = this;
    const start = table.u16(6 + index * 2);

    return new Subtable(table.part(start + (this.isExtension ? table.u32(start + 4) : 0)));
  }
}

/** A part of a lookup, with what was read from it so far. */
export class Subtable {
  private lazyCoverage?: GlyphNumbers;
  private readonly coverages = new Map<number, GlyphNumbers>();
  private readonly classes = new Map<number, GlyphNumbers>();
  /** For lookups that start others */
  rules?: RuleSet;

  constructor(readonly table: Binary) {}

  get format(): number {
    return this.table.u16(0);
  }

  /** The glyphs that it can start with. Nearly all types have them here */
  get coverage(): GlyphNumbers {
    return (this.lazyCoverage ??= this.coverageAt(this.table.u16(2)));
  }

  coverageAt(offset: number): GlyphNumbers {
    let coverage = this.coverages.get(offset);

    if (!coverage) {
      coverage = offset ? readCoverage(this.table.part(offset)) : NONE;
      this.coverages.set(offset, coverage);
    }

    return coverage;
  }

  classesAt(offset: number): GlyphNumbers {
    let classes = this.classes.get(offset);

    if (!classes) {
      classes = offset ? readClasses(this.table.part(offset)) : NONE;
      this.classes.set(offset, classes);
    }

    return classes;
  }
}

/** A lookup that starts others can start itself again. Real fonts are far from this */
const MAX_DEPTH = 16;
/**
 * How often something is tried for each glyph of a text. In damaged fonts, lookups have thousands of
 * parts, and start each other again and again.
 */
const MAX_STEPS = 1 << 14;
/** How many glyphs one letter can become. An Arabic one stands for a sentence of 18 letters */
const MAX_GROWTH = 64;
/** How many glyphs a rule looks at in each direction */
const MAX_CONTEXT = 64;

/** GSUB or GPOS */
export abstract class LayoutTable {
  private readonly lookups = new Map<number, Lookup>();
  /**
   * By the list of features itself, and then by the writing system. A key made of all their names would
   * take longer than the rest, because this is needed several times for each text
   */
  private readonly plans = new WeakMap<readonly string[], Map<string, Lookup[]>>();
  private depth = 0;
  private steps = 0;
  private maxLength = 0;
  private lazyScripts?: ReadonlyMap<string, number>;

  /** The type of lookup that only leads to one of another type, further away */
  protected abstract readonly extensionType: number;
  protected abstract readonly contextType: number;

  constructor(
    protected readonly table: Binary,
    protected readonly kinds: GlyphKinds,
  ) {}

  /**
   * Try all lookups of the features, in their order.
   *
   * @param features The same list each time, because the lookups are kept for it
   */
  apply(slots: Slot[], script: string, features: readonly string[]): void {
    this.steps = slots.length * MAX_STEPS;
    this.maxLength = slots.length * MAX_GROWTH;

    for (const lookup of this.plan(script, features)) {
      this.run(slots, lookup);
    }
  }

  /**
   * Whether the font has one of these features for a writing system.
   *
   * @param features The same list each time, as for `apply()`
   */
  has(script: string, features: readonly string[]): boolean {
    return this.plan(script, features).length > 0;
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

  /** Count something that is tried. False if it was enough for this text. */
  protected step(): boolean {
    return this.steps-- > 0;
  }

  /** Whether the text can have this many glyphs more. */
  protected hasRoom(slots: readonly Slot[], count: number): boolean {
    return slots.length + count <= this.maxLength;
  }

  /** Apply the first subtable that fits. */
  private applyAt(slots: Slot[], index: number, lookup: Lookup): number | undefined {
    if (this.kinds.isIgnored(slots[index], lookup)) {
      return undefined;
    }

    for (let i = 0; i < lookup.count && this.step(); i++) {
      const subtable = lookup.subtable(i);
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
  protected next(slots: readonly Slot[], index: number, filter: LookupFilter): number {
    for (let i = index + 1; i < slots.length; i++) {
      if (!this.kinds.isIgnored(slots[i], filter)) {
        return i;
      }
    }

    return -1;
  }

  protected previous(slots: readonly Slot[], index: number, filter: LookupFilter): number {
    for (let i = index - 1; i >= 0; i--) {
      if (!this.kinds.isIgnored(slots[i], filter)) {
        return i;
      }
    }

    return -1;
  }

  /** The lookups for some features. All of them take turns in the order that the font has */
  private plan(script: string, features: readonly string[]): Lookup[] {
    let plans = this.plans.get(features);

    if (!plans) {
      plans = new Map();
      this.plans.set(features, plans);
    }

    let plan = plans.get(script);

    if (!plan) {
      plan = [...this.lookupsOf(script, new Set(features))]
        .sort((a, b) => a - b)
        .map(index => this.lookup(index))
        .filter(lookup => lookup !== undefined);
      plans.set(script, plan);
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
    const lookup = new Lookup(table.part(at), this.extensionType);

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
    const list = rules.rulesFor(slots[index].glyph);

    for (let i = 0; list && i < list.count && this.step(); i++) {
      const rule = list.rule(i);
      const positions = rule && this.match(slots, index, lookup, rule, rules);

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

/** Rules to try in their order. They are read when they are needed */
class RuleList {
  private readonly known: Array<Rule | undefined> = [];

  constructor(
    readonly count: number,
    private readonly read: (index: number) => Rule | undefined,
  ) {}

  rule(index: number): Rule | undefined {
    if (index >= this.known.length) {
      this.known[index] = this.read(index);
    }

    return this.known[index];
  }
}

interface RuleSet {
  rulesFor(glyph: number): RuleList | undefined;
  readonly matches: (part: "back" | "input" | "ahead", glyph: number, value: number) => boolean;
}

/** Reads the numbers of a rule one after the other */
class RuleReader {
  /** Whether a part is longer than any text for it. Then the rule is damaged */
  isTooLong = false;

  constructor(
    private readonly table: Binary,
    private at: number,
  ) {}

  next(): number {
    return this.table.u16((this.at += 2) - 2);
  }

  /** Glyphs, classes or lists of glyphs */
  list(count = this.next()): number[] {
    this.isTooLong ||= count > MAX_CONTEXT;

    return Array.from({ length: this.isTooLong ? 0 : count }, () => this.next());
  }

  actions(count = this.next()): Rule["actions"] {
    return Array.from({ length: Math.min(count, 0xff) }, () => [this.next(), this.next()]);
  }
}

function readRules(subtable: Subtable, isChained: boolean): RuleSet {
  const { table, format } = subtable;

  if (format === 3) {
    // One rule, with a list of glyphs for each place
    const reader = new RuleReader(table, 2);
    const back = isChained ? reader.list() : [];
    const count = reader.next();
    const actionCount = isChained ? 0 : reader.next();
    const [first, ...input] = reader.list(count);
    const ahead = isChained ? reader.list() : [];
    const actions = reader.actions(isChained ? undefined : actionCount);
    const rule = { back, input, ahead, actions };
    const rules = first && !reader.isTooLong ? new RuleList(1, () => rule) : undefined;

    return {
      rulesFor: glyph => (subtable.coverageAt(first).has(glyph) ? rules : undefined),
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
  const known = new Map<number, RuleList>();

  return {
    rulesFor(glyph) {
      const place = subtable.coverage.get(glyph);

      if (place === undefined) {
        return undefined;
      }

      const set = byClass ? (classes.input.get(glyph) ?? 0) : place;
      let rules = known.get(set);

      if (!rules) {
        const offset = set < table.u16(sets) ? table.u16(sets + 2 + set * 2) : 0;

        rules = readRuleSet(table.part(offset), offset ? table.u16(offset) : 0, isChained);
        known.set(set, rules);
      }

      return rules;
    },
    matches: byClass
      ? (part, glyph, value) => (classes[part].get(glyph) ?? 0) === value
      : (_, glyph, value) => glyph === value,
  };
}

const readRuleSet = (table: Binary, count: number, isChained: boolean): RuleList =>
  new RuleList(count, index => {
    const reader = new RuleReader(table, table.u16(2 + index * 2));
    const back = isChained ? reader.list() : [];
    const size = reader.next();
    const actionCount = isChained ? 0 : reader.next();
    // The first glyph is known already
    const input = reader.list(Math.max(size - 1, 0));
    const ahead = isChained ? reader.list() : [];
    const actions = reader.actions(isChained ? undefined : actionCount);

    return reader.isTooLong ? undefined : { back, input, ahead, actions };
  });
