/**
 * Replaces glyphs: ligatures, letters that change next to others, and other forms of letters.
 * https://learn.microsoft.com/typography/opentype/spec/gsub
 */

import { GlyphKind, LayoutTable, type Lookup, type Slot, type Subtable } from "./layout-table";

const Type = { Single: 1, Multiple: 2, Alternate: 3, Ligature: 4, Context: 5, Reverse: 8 } as const;

export class Substitution extends LayoutTable {
  protected readonly contextType = Type.Context;
  protected readonly extensionType = 7;
  private ligatures = 0;

  protected override run(slots: Slot[], lookup: Lookup): void {
    if (lookup.type !== Type.Reverse) {
      super.run(slots, lookup);

      return;
    }

    for (let i = slots.length - 1; i >= 0; i--) {
      if (this.kinds.isIgnored(slots[i], lookup)) {
        continue;
      }

      for (let part = 0; part < lookup.count && this.step(); part++) {
        if (this.replaceBackwards(slots, i, lookup, lookup.subtable(part))) {
          break;
        }
      }
    }
  }

  protected applySubtable(
    slots: Slot[],
    index: number,
    lookup: Lookup,
    subtable: Subtable,
  ): number | undefined {
    const slot = slots[index];
    const { table, format } = subtable;
    const place = subtable.coverage.get(slot.glyph);

    if (place === undefined) {
      return undefined;
    }

    switch (lookup.type) {
      case Type.Single:
        this.replace(slot, format === 1 ? slot.glyph + table.i16(4) : table.u16(6 + place * 2));

        return index + 1;
      case Type.Multiple: {
        const list = table.u16(6 + place * 2);
        const count = table.u16(list);

        return this.hasRoom(slots, count)
          ? this.divide(
              slots,
              index,
              Array.from({ length: count }, (_, i) => table.u16(list + 2 + i * 2)),
            )
          : undefined;
      }
      case Type.Alternate: {
        const list = table.u16(6 + place * 2);

        if (table.u16(list) === 0) {
          return undefined;
        }

        this.replace(slot, table.u16(list + 2));

        return index + 1;
      }
      case Type.Ligature:
        return this.join(slots, index, lookup, subtable, place);
      default:
        return undefined;
    }
  }

  private replace(slot: Slot, glyph: number): void {
    slot.glyph = glyph & 0xffff;
    slot.kind = this.kinds.of(slot.glyph, slot.kind);
  }

  private divide(slots: Slot[], index: number, glyphs: readonly number[]): number {
    const slot = slots[index];
    const parts = glyphs.map((glyph, i) => {
      // The first one stands for the text
      const part = i === 0 ? { ...slot } : { ...slot, start: slot.end };

      // A ligature is divided into the letters that it was made of, and each can have marks
      part.part = glyphs.length > 1 && !slot.ligature ? i : slot.part;

      this.replace(part, glyph);

      return part;
    });

    if (parts.length === 0 && index > 0) {
      slots[index - 1].end = Math.max(slots[index - 1].end, slot.end);
    }

    slots.splice(index, 1, ...parts);

    return index + parts.length;
  }

  /** Make one glyph of several, if they are the ones that it takes. */
  private join(
    slots: Slot[],
    index: number,
    lookup: Lookup,
    subtable: Subtable,
    place: number,
  ): number | undefined {
    const { table } = subtable;
    const set = table.part(table.u16(6 + place * 2));

    for (let i = 0; i < set.u16(0) && this.step(); i++) {
      const ligature = set.u16(2 + i * 2);
      const count = set.u16(ligature + 2);
      const positions = [index];

      while (positions.length < count) {
        const next = this.next(slots, positions[positions.length - 1], lookup);

        if (next < 0 || slots[next].glyph !== set.u16(ligature + 2 + positions.length * 2)) {
          break;
        }

        positions.push(next);
      }

      if (positions.length === count) {
        this.joinSlots(slots, positions, set.u16(ligature));

        return index + 1;
      }
    }

    return undefined;
  }

  private joinSlots(slots: Slot[], positions: readonly number[], glyph: number): void {
    const [first] = positions;
    const last = positions[positions.length - 1];
    const slot = slots[first];
    const isMark = positions.every(position => slots[position].kind === GlyphKind.Mark);
    let component = 0;

    // What is between the letters stays behind the ligature, and has to find its letter there
    for (let i = first; i <= last; i++) {
      const other = slots[i];

      slot.end = Math.max(slot.end, other.end);

      if (positions.includes(i)) {
        component++;
      } else if (!isMark) {
        other.ligature = this.ligatures + 1;
        other.component = component;
      }

      if (i > first) {
        other.start = other.end;
      }
    }

    if (!isMark) {
      slot.ligature = ++this.ligatures;
      slot.component = component;
      slot.kind = GlyphKind.Ligature;

      // Marks behind the last letter
      for (let i = last + 1; slots[i]?.kind === GlyphKind.Mark; i++) {
        slots[i].ligature = this.ligatures;
        slots[i].component = component;
      }
    }

    slot.part = 0;
    this.replace(slot, glyph);

    for (const position of positions.slice(1).reverse()) {
      slots.splice(position, 1);
    }
  }

  private replaceBackwards(
    slots: Slot[],
    index: number,
    lookup: Lookup,
    subtable: Subtable,
  ): boolean {
    const { table } = subtable;
    const place = subtable.coverage.get(slots[index].glyph);
    const backCount = table.u16(4);
    const ahead = 6 + backCount * 2;
    const aheadCount = table.u16(ahead);

    if (place === undefined) {
      return false;
    }

    let at = index;

    for (let i = 0; i < backCount; i++) {
      at = this.previous(slots, at, lookup);

      if (at < 0 || !subtable.coverageAt(table.u16(6 + i * 2)).has(slots[at].glyph)) {
        return false;
      }
    }

    at = index;

    for (let i = 0; i < aheadCount; i++) {
      at = this.next(slots, at, lookup);

      if (at < 0 || !subtable.coverageAt(table.u16(ahead + 2 + i * 2)).has(slots[at].glyph)) {
        return false;
      }
    }

    this.replace(slots[index], table.u16(ahead + 4 + aheadCount * 2 + place * 2));

    return true;
  }
}
