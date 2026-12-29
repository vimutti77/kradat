import { makeProfile } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { compactProfile } from "./color-profile";

/** What a profile consists of, by the names of its entries */
function read(profile: Uint8Array) {
  const view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
  const text = (at: number) => String.fromCharCode(...profile.subarray(at, at + 4));
  const list = Array.from({ length: view.getUint32(128) }, (_, i) => {
    const [at, size] = [view.getUint32(136 + i * 12), view.getUint32(140 + i * 12)];

    return { name: text(132 + i * 12), at, data: [...profile.subarray(at, at + size)] };
  });

  return {
    size: view.getUint32(0),
    kind: text(12),
    space: text(16),
    names: list.map(({ name }) => name),
    data: Object.fromEntries(list.map(({ name, data }) => [name, data])),
    places: Object.fromEntries(list.map(({ name, at }) => [name, at])),
  };
}

const bytes = (length: number, first: number) =>
  Array.from({ length }, (_, i) => (first + i) & 255);

describe("compactProfile", () => {
  const INKS = {
    desc: bytes(5, 1),
    wtpt: bytes(20, 2),
    A2B0: bytes(30, 3),
    A2B1: bytes(30, 4),
    A2B2: bytes(30, 3),
    B2A0: bytes(100, 5),
    gamt: bytes(50, 6),
    DevD: bytes(50, 7),
  };

  it("leaves out how to make inks of colors", () => {
    const profile = Uint8Array.from(makeProfile("CMYK", INKS));
    const short = compactProfile(profile);
    const { size, kind, space, names, data, places } = read(short);
    const { desc, wtpt, A2B0, A2B1, A2B2 } = INKS;

    expect([size, space]).toEqual([short.length, "CMYK"]);
    // Printers would need it
    expect(kind).toBe("scnr");
    expect(names).toEqual(["desc", "wtpt", "A2B0", "A2B1", "A2B2"]);
    expect(data).toEqual({ desc, wtpt, A2B0, A2B1, A2B2 });
    // The same data is there once, and all begin at a multiple of 4
    expect(places.A2B2).toBe(places.A2B0);
    expect(Object.values(places).filter(at => at % 4 !== 0)).toEqual([]);
    expect(short.length).toBe(128 + 4 + 5 * 12 + 8 + 20 + 32 + 32);
    expect(compactProfile(short)).toEqual(short);
  });

  it("does not have the sum of the bytes that were there before", () => {
    const profile = Uint8Array.from(makeProfile("CMYK", INKS));

    profile.fill(9, 80, 104);
    expect([...compactProfile(profile).subarray(80, 104)]).toEqual([
      ...[9, 9, 9, 9],
      ...bytes(16, 0).map(() => 0),
      ...[9, 9, 9, 9],
    ]);
  });

  it("keeps what kind of device it is for if that is still right", () => {
    const curve = bytes(12, 1);
    const profile = Uint8Array.from(
      makeProfile("RGB ", { rTRC: curve, gTRC: curve, bTRC: curve, rXYZ: curve, dmdd: curve }),
    );
    const { kind, names } = read(compactProfile(profile));

    expect(kind).toBe("mntr");
    expect(names).toEqual(["rTRC", "gTRC", "bTRC", "rXYZ"]);
  });

  // It took all memory: each entry can be as long as the profile, and there can be thousands
  it("has each entry only once", () => {
    const { A2B0 } = INKS;
    const profile = Uint8Array.from(makeProfile("CMYK", { A2B0, A2B1: A2B0, A2B2: A2B0 }));

    // The last one is called like the first
    profile[132 + 2 * 12 + 3] = 0x30;
    expect(read(compactProfile(profile)).names).toEqual(["A2B0", "A2B1"]);
  });

  it("is the same one if it cannot be shorter", () => {
    const { desc, B2A0, A2B0 } = INKS;

    for (const profile of [
      // Nothing to leave out
      makeProfile("GRAY", { desc: bytes(4, 1), kTRC: bytes(12, 1) }),
      // Nothing that is known to have the colors
      makeProfile("CMYK", { desc, B2A0, D2B0: B2A0 }),
      // Damaged: only a header, a list that ends too early, and data that does
      makeProfile("CMYK"),
      makeProfile("CMYK", { B2A0, gamt: B2A0, A2B0 }).slice(0, 150),
      makeProfile("CMYK", { A2B0, B2A0 }).slice(0, 170),
      [],
    ]) {
      const file = Uint8Array.from(profile);

      expect(compactProfile(file)).toBe(file);
    }
  });
});
