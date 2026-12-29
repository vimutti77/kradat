/**
 * Outlines in the format CFF2, which only variable fonts have. PDF files cannot have it, so each glyph
 * is written anew in the older format.
 * https://learn.microsoft.com/typography/opentype/spec/cff2
 */

import { PdfError } from "../syntax/errors";
import { Binary } from "./binary";
import {
  type CffDict,
  type CffOutlines,
  DictOp,
  type GlyphGroup,
  readDict,
  readIndex,
  readSelect,
  writeEntry,
} from "./cff";
import { convertOutline } from "./cff2-outline";
import type { FlatCharstring } from "./charstring";
import { type Location, partAt, VariationStore } from "./variations";

/** Numbers of parts are larger than in the older format */
const COUNT_SIZE = 4;

/** What a font has for its outlines at one place between its looks */
interface Cff2Source {
  location: Location;
  name: string;
  /** Left, bottom, right and top of all glyphs */
  box: readonly number[];
  /** The width of a glyph, which is not in this format */
  advance: (glyph: number) => number;
}

export class Cff2Font implements CffOutlines {
  readonly name: string;
  readonly top: CffDict;
  readonly groups: GlyphGroup[];

  private readonly file: Binary;
  private readonly charstrings: Uint8Array[];
  private readonly globalSubrs: Uint8Array[];
  private readonly store: VariationStore;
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
    this.top = readDict(file.part(start, size).bytes, () => []);
    this.top.set(DictOp.FontBBox, {
      values: [...source.box],
      raw: writeEntry(DictOp.FontBBox, source.box),
    });

    const store = this.offset(DictOp.VariationStore);

    // Its length comes first
    this.store = new VariationStore(partAt(file, store && store + 2), source.location);
    this.globalSubrs = readIndex(file, start + size, COUNT_SIZE).items;
    this.charstrings = readIndex(file, this.offset(DictOp.CharStrings), COUNT_SIZE).items;
    this.groups = readIndex(file, this.offset(DictOp.FontArray), COUNT_SIZE).items.map(item =>
      this.readGroup(item),
    );

    if (this.charstrings.length === 0 || this.groups.length === 0) {
      throw new PdfError("invalid-file", "The font file is damaged: it has no outlines");
    }
  }

  private offset(op: number): number {
    return this.top.get(op)?.values[0] ?? 0;
  }

  private readGroup(item: Uint8Array): GlyphGroup {
    const { file } = this;
    const dict = readDict(item, () => []);
    const [size = 0, offset = 0] = dict.get(DictOp.Private)?.values ?? [];
    const hints = readDict(file.part(offset, size).bytes, index => this.store.weightsOf(index));
    const subrs = hints.get(DictOp.Subrs)?.values[0];

    return {
      dict,
      hints,
      subrs: subrs ? readIndex(file, offset + subrs, COUNT_SIZE).items : [],
      defaultWidth: 0,
      nominalWidth: 0,
    };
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
  outline(glyph: number): FlatCharstring {
    const group = this.groups[this.groupOf(glyph)];
    const width = this.source.advance(glyph);

    return {
      width,
      data: convertOutline(this.charstrings[glyph] ?? new Uint8Array(0), width, {
        global: this.globalSubrs,
        local: group?.subrs ?? [],
        index: group?.hints.get(DictOp.VariationIndex)?.values[0] ?? 0,
        weightsOf: index => this.store.weightsOf(index),
      }),
    };
  }
}
