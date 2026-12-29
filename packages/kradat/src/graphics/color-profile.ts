/** Makes color profiles shorter (ICC.1, clauses 7 to 9). */

import { ascii, ByteBuffer, sameBytes } from "../syntax/bytes";

/** The entries that turn the numbers of a picture into colors, and the texts that all profiles have */
const NEEDED = new Set([
  ...["desc", "cprt", "wtpt", "bkpt", "chad", "cicp"],
  ...["A2B0", "A2B1", "A2B2"],
  ...["rXYZ", "gXYZ", "bXYZ", "rTRC", "gTRC", "bTRC", "kTRC"],
]);
/** The list of entries is behind it */
const HEADER = 128;
const ENTRY = 12;

/**
 * A profile with only what programs need to show a picture. Those for printing get much shorter,
 * because most of them is for the other way: from colors to inks. It is the same one if it cannot be
 * shorter, or if it is damaged.
 */
export function compactProfile(profile: Uint8Array): Uint8Array {
  const view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
  const text = (at: number): string => String.fromCharCode(...profile.subarray(at, at + 4));
  const count = profile.length < HEADER + 4 ? 0 : view.getUint32(HEADER);
  const entries: Array<{ name: string; data: Uint8Array }> = [];
  let hasInks = false;

  if (HEADER + 4 + count * ENTRY > profile.length) {
    return profile;
  }

  for (let i = 0; i < count; i++) {
    const at = HEADER + 4 + i * ENTRY;
    const name = text(at);
    const start = view.getUint32(at + 4);
    const end = start + view.getUint32(at + 8);

    // Each is there once. Damaged profiles could get very long otherwise
    if (NEEDED.has(name) && !entries.some(other => other.name === name)) {
      if (end > profile.length) {
        return profile;
      }

      entries.push({ name, data: profile.subarray(start, end) });
    }

    hasInks ||= name.startsWith("B2A");
  }

  // Some describe their colors in ways of their own
  if (!entries.some(({ name }) => name === "A2B0" || name.endsWith("TRC"))) {
    return profile;
  }

  const short = joinEntries(profile.subarray(0, HEADER), entries);

  if (hasInks) {
    // One for a scanner. Those for printers have to know the other way as well (8.3 to 8.5)
    short.set(ascii("scnr"), 12);
  }

  return short.length < profile.length ? short : profile;
}

function joinEntries(
  header: Uint8Array,
  entries: ReadonlyArray<{ name: string; data: Uint8Array }>,
): Uint8Array {
  const list = new Uint8Array(4 + entries.length * ENTRY);
  const view = new DataView(list.buffer);
  const out = new ByteBuffer();
  const written: Array<{ data: Uint8Array; at: number }> = [];

  view.setUint32(0, entries.length);
  out.append(header);
  out.append(list);

  for (const [i, { name, data }] of entries.entries()) {
    // Many have the same data for more than one entry
    let place = written.find(other => sameBytes(other.data, data));

    if (!place) {
      place = { data, at: out.length };
      written.push(place);
      out.append(data);
      // Each begins at a multiple of 4 (7.3.1)
      out.append(new Uint8Array(-data.length & 3));
    }

    list.set(ascii(name), 4 + i * ENTRY);
    view.setUint32(8 + i * ENTRY, place.at);
    view.setUint32(12 + i * ENTRY, data.length);
  }

  const profile = out.finish();

  profile.set(list, header.length);
  new DataView(profile.buffer, profile.byteOffset).setUint32(0, profile.length);
  // The sum of all bytes, which can be left out (7.2.18)
  profile.fill(0, 84, 100);

  return profile;
}
