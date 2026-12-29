/**
 * Places glyphs: the space between letters, and marks on top of letters and of each other.
 * https://learn.microsoft.com/typography/opentype/spec/gpos
 */

import type { Binary } from "./binary";
import { GlyphKind, LayoutTable, type Lookup, type Slot, type Subtable } from "./layout-table";

const Type = {
  Single: 1,
  Pair: 2,
  MarkToBase: 4,
  MarkToLigature: 5,
  MarkToMark: 6,
  Context: 7,
} as const;

/** Texts can have thousands of marks on one letter, which nobody can read */
const MAX_MARKS = 100;

export class Positioning extends LayoutTable {
  protected readonly contextType = Type.Context;
  protected readonly extensionType = 9;

  protected applySubtable(
    slots: Slot[],
    index: number,
    lookup: Lookup,
    subtable: Subtable,
  ): number | undefined {
    const place = subtable.coverage.get(slots[index].glyph);

    if (place === undefined) {
      return undefined;
    }

    switch (lookup.type) {
      case Type.Single: {
        const { table, format } = subtable;
        const size = sizeOfValue(table.u16(4));

        move(slots[index], table, format === 1 ? 6 : 8 + place * size, table.u16(4));

        return index + 1;
      }
      case Type.Pair:
        return this.movePair(slots, index, lookup, subtable, place);
      case Type.MarkToBase:
      case Type.MarkToLigature:
        return this.attachToLetter(slots, index, lookup, subtable, place);
      case Type.MarkToMark:
        return this.attachToMark(slots, index, lookup, subtable, place);
      default:
        return undefined;
    }
  }

  private movePair(
    slots: Slot[],
    index: number,
    lookup: Lookup,
    subtable: Subtable,
    place: number,
  ): number | undefined {
    const next = this.next(slots, index, lookup);

    if (next < 0) {
      return undefined;
    }

    const { table, format } = subtable;
    const [first, second] = [table.u16(4), table.u16(6)];
    const size = sizeOfValue(first) + sizeOfValue(second);
    const { glyph } = slots[next];
    let at: number | undefined;

    if (format === 1) {
      const set = table.u16(10 + place * 2);

      at = findPair(table, set, size + 2, glyph);
    } else {
      const firstClass = subtable.classesAt(table.u16(8)).get(slots[index].glyph) ?? 0;
      const secondClass = subtable.classesAt(table.u16(10)).get(glyph) ?? 0;

      if (firstClass < table.u16(12) && secondClass < table.u16(14)) {
        at = 16 + (firstClass * table.u16(14) + secondClass) * size;
      }
    }

    if (at === undefined) {
      return undefined;
    }

    move(slots[index], table, at, first);
    move(slots[next], table, at + sizeOfValue(first), second);

    // The second glyph can be the first one of the next pair, unless it was moved
    return second ? next + 1 : next;
  }

  private attachToLetter(
    slots: Slot[],
    index: number,
    lookup: Lookup,
    subtable: Subtable,
    place: number,
  ): number | undefined {
    const { table } = subtable;
    const rows = subtable.coverageAt(table.u16(4));
    let letter = index - 1;

    while (
      index - letter < MAX_MARKS &&
      (slots[letter]?.kind === GlyphKind.Mark ||
        // Marks are for the whole of a glyph that was divided, and so for its first part. Another part
        // gets them only if the font has a place for them there
        (lookup.type === Type.MarkToBase &&
          isLaterPart(slots, letter) &&
          !rows.has(slots[letter].glyph)))
    ) {
      letter--;
    }

    const target = slots[letter];
    const row = target && rows.get(target.glyph);

    if (row === undefined) {
      return undefined;
    }

    const letters = table.u16(10);

    if (lookup.type === Type.MarkToBase) {
      return attach(slots, index, letter, subtable, place, letters, row);
    }

    // A ligature has places for marks on each of its letters
    const ligature = letters + table.u16(letters + 2 + row * 2);
    const count = table.u16(ligature);
    const { ligature: id, component } = slots[index];
    const letterOfMark = id !== 0 && id === target.ligature ? Math.min(component, count) : count;

    return attach(slots, index, letter, subtable, place, ligature, Math.max(letterOfMark - 1, 0));
  }

  private attachToMark(
    slots: Slot[],
    index: number,
    lookup: Lookup,
    subtable: Subtable,
    place: number,
  ): number | undefined {
    const { table } = subtable;
    // The flags say which marks can be between them, but not which letters
    const before = this.previous(slots, index, {
      flags: lookup.flags & ~0x0e,
      markSet: lookup.markSet,
    });
    const [mark, target] = [slots[index], slots[before]];

    if (
      target?.kind !== GlyphKind.Mark ||
      // On different letters of a ligature
      mark.ligature !== target.ligature ||
      mark.component !== target.component
    ) {
      return undefined;
    }

    const row = subtable.coverageAt(table.u16(4)).get(target.glyph);

    return row === undefined
      ? undefined
      : attach(slots, index, before, subtable, place, table.u16(10), row);
  }
}

/** Whether a glyph comes right behind another part of the one that both were before. */
function isLaterPart(slots: readonly Slot[], index: number): boolean {
  const [before, slot] = [slots[index - 1], slots[index]];

  // The first part can be gone again
  return Boolean(
    before && slot?.part && before.kind !== GlyphKind.Mark && before.part === slot.part - 1,
  );
}

const sizeOfValue = (format: number): number => {
  let size = 0;

  for (let bits = format & 0xff; bits; bits >>= 1) {
    size += (bits & 1) * 2;
  }

  return size;
};

function move(slot: Slot, table: Binary, start: number, format: number): void {
  let at = start;
  const value = (bit: number): number => (format & bit ? table.i16((at += 2) - 2) : 0);

  slot.x += value(1);
  slot.y += value(2);
  slot.advance += value(4);
}

/** Look for the second glyph of a pair, in a list that is sorted. */
function findPair(table: Binary, set: number, size: number, glyph: number): number | undefined {
  let [low, high] = [0, table.u16(set) - 1];

  while (low <= high) {
    const middle = (low + high) >> 1;
    const at = set + 2 + middle * size;
    const other = table.u16(at);

    if (other === glyph) {
      return at + 2;
    }

    if (other < glyph) {
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return undefined;
}

/** Put a mark where its anchor meets that of another glyph. */
function attach(
  slots: Slot[],
  index: number,
  target: number,
  { table }: Subtable,
  place: number,
  rows: number,
  row: number,
): number | undefined {
  const classCount = table.u16(6);
  const marks = table.u16(8);
  const markClass = table.u16(marks + 2 + place * 4);
  const markAnchor = marks + table.u16(marks + 4 + place * 4);
  const offset = table.u16(rows + 2 + (row * classCount + markClass) * 2);

  if (offset === 0 || markClass >= classCount) {
    return undefined;
  }

  const slot = slots[index];

  slot.x = table.i16(rows + offset + 2) - table.i16(markAnchor + 2);
  slot.y = table.i16(rows + offset + 4) - table.i16(markAnchor + 4);
  slot.attached = index - target;

  return index + 1;
}
