/**
 * Outlines in the format CFF2, which only variable fonts have. PDF files cannot have it, so each glyph
 * is written anew in the older format.
 * https://learn.microsoft.com/typography/opentype/spec/cff2
 */

import { Binary, u32 } from "../binary";
import {
  type CffDict,
  type CffOutlines,
  DictOp,
  type GlyphGroup,
  readDict,
  readIndex,
} from "../cff";
import { BoundingBox } from "./box";
import { blend, convertOutline } from "./cff2-outline";
import { damaged } from "./errors";
import { type Location, partAt, VariationStore } from "./variations";
import type { WorkLimit } from "./work-limit";

/** Numbers of parts are larger than in the older format */
const COUNT_SIZE = 4;

/** What a font has for its outlines at one place between its looks */
interface Cff2Source {
  location: Location;
  name: string;
  /** The width of each glyph, which is not in this format */
  widths: readonly number[];
  limit: WorkLimit;
}

interface Group extends GlyphGroup {
  /** Which part of the variations its outlines use, if they do not say so themselves */
  index: number;
}

/** The outlines at one place, as the older format has them */
export class Cff2Outlines implements CffOutlines {
  readonly name: string;
  readonly top: CffDict;
  readonly groups: Group[];
  /** Left, bottom, right and top of all glyphs */
  readonly box: readonly number[];

  private readonly file: Binary;
  private readonly charstrings: Uint8Array[];
  private readonly globalSubrs: Uint8Array[];
  private readonly store: VariationStore;
  private readonly outlines: Array<{ data: Uint8Array; width: number }>;
  private lazyGroups?: Uint16Array;

  constructor(
    bytes: Uint8Array,
    private readonly source: Cff2Source,
  ) {
    const file = new Binary(bytes);
    const start = file.u8(2);
    const size = file.u16(3);

    this.file = file;
    this.name = source.name;
    this.top = readDictAt(file.part(start, size).bytes);

    const store = this.offset(DictOp.VariationStore);

    // Its length comes first
    this.store = new VariationStore(partAt(file, store && store + 2), source.location);
    this.globalSubrs = readIndex(file, start + size, COUNT_SIZE).items;
    this.charstrings = this.list(DictOp.CharStrings);
    this.groups = this.list(DictOp.FontArray).map(item => this.readGroup(item));

    if (this.charstrings.length === 0 || this.groups.length === 0) {
      throw damaged("it has no outlines");
    }

    const box = new BoundingBox();

    this.outlines = source.widths.map((width, glyph) => this.convert(glyph, width, box));
    this.box = box.rounded;
    this.top.set(DictOp.FontBBox, {
      values: [...this.box],
      raw: writeEntry(DictOp.FontBBox, this.box),
    });
  }

  private offset(op: number): number {
    return this.top.get(op)?.values[0] ?? 0;
  }

  private list(op: number): Uint8Array[] {
    const at = this.offset(op);

    return at ? readIndex(this.file, at, COUNT_SIZE).items : [];
  }

  private readGroup(item: Uint8Array): Group {
    const { file, source } = this;
    const dict = readDictAt(item);
    const [size = 0, offset = 0] = dict.get(DictOp.Private)?.values ?? [];
    const hints = readDictAt(file.part(offset, size).bytes, index => this.store.weightsOf(index));
    const subrsAt = hints.get(DictOp.Subrs)?.values[0];
    const subrs = subrsAt ? readIndex(file, offset + subrsAt, COUNT_SIZE).items : [];
    const index = hints.get(DictOp.VariationIndex)?.values[0] ?? 0;

    source.limit.spend(subrs.length);
    // The older format does not have it
    hints.delete(DictOp.VariationIndex);

    return { dict, hints, subrs, index, defaultWidth: 0, nominalWidth: 0 };
  }

  groupOf(glyph: number): number {
    if (this.groups.length < 2) {
      return 0;
    }

    this.lazyGroups ??= readSelect(
      this.file,
      this.offset(DictOp.FontSelect),
      this.charstrings.length,
    );

    return Math.min(this.lazyGroups[glyph] ?? 0, this.groups.length - 1);
  }

  /** The outline of a glyph in the older format, with its width. */
  outline(glyph: number): { data: Uint8Array; width: number } {
    return this.outlines[glyph];
  }

  private convert(
    glyph: number,
    width: number,
    box: BoundingBox,
  ): { data: Uint8Array; width: number } {
    const { source, store } = this;
    const { subrs, index } = this.groups[this.groupOf(glyph)];

    return {
      width,
      data: convertOutline(this.charstrings[glyph] ?? new Uint8Array(0), width, {
        global: this.globalSubrs,
        local: subrs,
        index,
        weightsOf: index => store.weightsOf(index),
        limit: source.limit,
        box,
      }),
    };
  }
}

/**
 * A dictionary with the numbers that it has at one place.
 *
 * @param weightsOf How much each change counts that a part of the variations has
 */
function readDictAt(
  bytes: Uint8Array,
  weightsOf: (index: number) => readonly number[] = () => [],
): CffDict {
  const varied = new Set<number>();
  let weights = weightsOf(0);
  let isVaried = false;
  const dict = readDict(bytes, (op, values) => {
    if (op === DictOp.Blend) {
      blend(values, weights);
      isVaried = true;

      return;
    }

    if (op === DictOp.VariationIndex) {
      weights = weightsOf(values[0] ?? 0);
    }

    if (isVaried) {
      varied.add(op);
      isVaried = false;
    }
  });

  for (const op of varied) {
    const { values } = dict.get(op)!;

    dict.set(op, { values, raw: writeEntry(op, values) });
  }

  return dict;
}

/** Entries where each number is the step from the one before: distances that hints keep */
const STEPS = new Set([6, 7, 8, 9, 0x0c0c, 0x0c0d]);
/** Entries that are not in the units of the font: BlueScale and ExpansionFactor */
const FACTORS = new Set([0x0c09, 0x0c12]);

/** Write an entry of a dictionary. Distances get whole numbers. */
function writeEntry(op: number, values: readonly number[]): Uint8Array {
  let at = 0;
  const numbers = values.flatMap(value => {
    if (FACTORS.has(op)) {
      return writeReal(value);
    }

    const before = STEPS.has(op) ? at : 0;

    at = before + value;

    return [29, ...u32(Math.round(at) - Math.round(before))];
  });

  return Uint8Array.from([...numbers, ...(op >= 0x0c00 ? [12, op & 0xff] : [op])]);
}

/** A number with a point has a digit or a sign in every four bits */
function writeReal(value: number): number[] {
  const digits = Array.from(value.toFixed(6), char => "0123456789.   -".indexOf(char));

  digits.push(15, 15);

  return [
    30,
    ...Array.from({ length: digits.length >> 1 }, (_, i) => digits[i * 2] * 16 + digits[i * 2 + 1]),
  ];
}

/** The group of each glyph */
function readSelect(file: Binary, at: number, glyphCount: number): Uint16Array {
  const groups = new Uint16Array(glyphCount);
  const format = file.u8(at);

  if (format !== 3 && format !== 4) {
    groups.set(file.part(at + 1, glyphCount).bytes);

    return groups;
  }

  // Format 4 is the same with larger numbers
  const [glyphSize, groupSize] = format === 3 ? [2, 1] : [4, 2];
  // Each has at least one glyph
  const ranges = Math.min(file.uint(at + 1, glyphSize), glyphCount);

  for (let i = 0; i < ranges; i++) {
    const range = at + 1 + glyphSize + i * (glyphSize + groupSize);

    groups.fill(
      file.uint(range + glyphSize, groupSize),
      file.uint(range, glyphSize),
      file.uint(range + glyphSize + groupSize, glyphSize),
    );
  }

  return groups;
}
