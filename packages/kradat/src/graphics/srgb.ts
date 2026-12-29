/** The colors of sRGB as an ICC profile (ICC.1:2004-10), for files that have to say what red is. */

import { ascii, ByteBuffer } from "../syntax/bytes";

/** White, and the three colors of IEC 61966-2-1, as seen in the light D50 that profiles count in */
const WHITE = [0.9642, 1, 0.8249];
const RED = [0.43607, 0.22249, 0.01392];
const GREEN = [0.38515, 0.71687, 0.09708];
const BLUE = [0.14307, 0.06061, 0.7141];
/** From the light D65 of screens to D50, by the method of Bradford */
const ADAPTATION = [
  1.04788, 0.02292, -0.05022, 0.02959, 0.99048, -0.01707, -0.00925, 0.01508, 0.75168,
];
/** Exponent and factors of the curve, which is straight for dark colors (10.15, type 3) */
const CURVE = [2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045];

const HEADER_SIZE = 128;

const uint = (value: number): Uint8Array =>
  Uint8Array.of(value >>> 24, value >>> 16, value >>> 8, value);

const joined = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new ByteBuffer();

  parts.forEach(part => out.append(part));

  return out.finish();
};

/** Numbers with 16 bits behind the point */
const fixed = (values: readonly number[]): Uint8Array =>
  joined(values.map(value => uint(Math.round(value * 65536))));

/** An element: its type, four zeros, and the data up to a multiple of four bytes */
const tag = (type: string, ...parts: Uint8Array[]): Uint8Array => {
  const data = joined([ascii(type), uint(0), ...parts]);

  return joined([data, new Uint8Array(-data.length & 3)]);
};

/** A text in one language, in UTF-16 */
const text = (value: string): Uint8Array =>
  tag(
    "mluc",
    joined([1, 12].map(uint)),
    ascii("enUS"),
    joined([value.length * 2, 28].map(uint)),
    joined(Array.from(value, char => Uint8Array.of(0, char.charCodeAt(0)))),
  );

let profile: Uint8Array | undefined;

/** The profile. PDF/A needs one in each file that has colors. */
export function srgbProfile(): Uint8Array {
  return (profile ??= makeProfile());
}

function makeProfile(): Uint8Array {
  const curve = tag("para", Uint8Array.of(0, 3, 0, 0), fixed(CURVE));
  const tags: Array<[name: string, data: Uint8Array]> = [
    ["desc", text("sRGB")],
    ["cprt", text("No copyright, use freely")],
    ["wtpt", tag("XYZ ", fixed(WHITE))],
    ["chad", tag("sf32", fixed(ADAPTATION))],
    ["rXYZ", tag("XYZ ", fixed(RED))],
    ["gXYZ", tag("XYZ ", fixed(GREEN))],
    ["bXYZ", tag("XYZ ", fixed(BLUE))],
    ["rTRC", curve],
    ["gTRC", curve],
    ["bTRC", curve],
  ];
  const table: Uint8Array[] = [uint(tags.length)];
  const data: Uint8Array[] = [];
  const places = new Map<Uint8Array, number>();
  let end = HEADER_SIZE + 4 + tags.length * 12;

  for (const [name, bytes] of tags) {
    let at = places.get(bytes);

    if (at === undefined) {
      at = end;
      places.set(bytes, at);
      data.push(bytes);
      end += bytes.length;
    }

    table.push(ascii(name), uint(at), uint(bytes.length));
  }

  // Its size and version 4.2, for a screen, from RGB to XYZ
  const header = joined([
    uint(end),
    uint(0),
    uint(0x04200000),
    ascii("mntrRGB XYZ "),
    // Made on the first day of 2026
    Uint8Array.of(0x07, 0xea, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0),
    ascii("acsp"),
    new Uint8Array(28),
    fixed(WHITE),
  ]);

  return joined([header, new Uint8Array(HEADER_SIZE - header.length), ...table, ...data]);
}
