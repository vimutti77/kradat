import { joinTables, makeNames, trueTypeTables } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { Binary, u16 } from "../binary";
import { TrueTypeFont } from "../truetype";
import { rename } from "./name";

const EMPTY = new Binary(new Uint8Array(0));

const fontWith = (name: Uint8Array): TrueTypeFont =>
  TrueTypeFont.read(joinTables({ ...trueTypeTables([{ width: 500 }]), name: [...name] }));

const renamed = (table: number[]) => rename(new Binary(Uint8Array.from(table)), "Test-Bold");

/** What programs search in the table for: they expect it in this order */
const keysOf = (table: Uint8Array): number[][] => {
  const file = new Binary(table);

  return Array.from({ length: file.u16(2) }, (_, i) =>
    [0, 2, 4, 6].map(at => file.u16(6 + i * 12 + at)),
  );
};

describe("The name of a look", () => {
  it("is in the place of the old one, and all others stay", () => {
    const table = renamed(makeNames({ 1: "Test", 6: "Test-Regular", 16: "Tést", 256: "Weight" }));
    const font = fontWith(table);

    expect([1, 6, 16, 256].map(id => font.nameEntry(id))).toEqual([
      "Test",
      "Test-Bold",
      "Tést",
      "Weight",
    ]);
    expect(keysOf(table).map(([, , , id]) => id)).toEqual([1, 6, 16, 256]);
    expect(new TextDecoder("utf-16be").decode(table)).not.toContain("Test-Regular");
  });

  it("is there for fonts that have no names", () => {
    expect(fontWith(rename(EMPTY, "Test-Bold")).name).toBe("Test-Bold");
    // The table says that there is one, and ends
    expect(keysOf(renamed([0, 0, 0, 1, 0, 18, 0, 3]))).toEqual([[3, 1, 0x409, 6]]);
  });

  it("is between those of other systems and languages", () => {
    const record = (...keys: number[]) => [...keys, 2, 0].flatMap(u16);
    const table = renamed([
      ...[1, 5, 66].flatMap(u16),
      ...record(1, 0, 0, 4),
      ...record(1, 0, 0, 6),
      ...record(3, 1, 0x409, 4),
      ...record(3, 1, 0x40a, 2),
      // A language that a list after the names has, which is not there any more
      ...record(3, 1, 0x8000, 2),
      ...[0, 0x41],
    ]);

    expect(keysOf(table)).toEqual([
      [1, 0, 0, 4],
      [3, 1, 0x409, 4],
      [3, 1, 0x409, 6],
      [3, 1, 0x40a, 2],
    ]);
  });

  // Offsets have 16 bits. The entries could share the same text before
  it("is there even if there is no room for all others", () => {
    const count = 3;
    const table = renamed([
      ...[0, count, 6 + count * 12].flatMap(u16),
      ...Array.from({ length: count }, (_, i) => [3, 1, 0x409, i, 60000, 0].flatMap(u16)).flat(),
      ...Array.from({ length: 60000 }, (_, i) => (i % 2 ? 0x41 : 0)),
    ]);

    expect(keysOf(table).map(([, , , id]) => id)).toEqual([0, 1, 6]);
    expect(fontWith(table).name).toBe("Test-Bold");
  });
});
