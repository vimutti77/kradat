/**
 * Opens files that are encrypted with Triple DES (FIPS 46-3) or RC2 (RFC 2268). Windows still
 * exports certificates with them, but no platform has them for JavaScript. Nothing is ever
 * encrypted with them here.
 */

/** Decrypts one block of eight bytes, from one place to another. */
type DecryptBlock = (from: Uint8Array, to: Uint8Array) => void;

const BLOCK = 8;

/** Undo CBC (each block was mixed with the one before it), and take the padding away. */
export function decryptCbc(
  decryptBlock: DecryptBlock,
  iv: Uint8Array,
  data: Uint8Array,
): Uint8Array | undefined {
  const result = new Uint8Array(data.length);
  let previous = iv;

  if (data.length === 0 || data.length % BLOCK !== 0) {
    return undefined;
  }

  for (let pos = 0; pos < data.length; pos += BLOCK) {
    const from = data.subarray(pos, pos + BLOCK);
    const to = result.subarray(pos, pos + BLOCK);

    decryptBlock(from, to);

    for (let i = 0; i < BLOCK; i++) {
      to[i] ^= previous[i];
    }

    previous = from;
  }

  const padding = result[result.length - 1];
  const end = result.length - padding;
  const isPadded =
    padding > 0 && padding <= BLOCK && result.subarray(end).every(byte => byte === padding);

  // Otherwise the key was wrong
  return isPadded ? result.subarray(0, end) : undefined;
}

// The tables of FIPS 46-3. They count bits from 1, and the highest one is first

const INITIAL = [
  58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4, 62, 54, 46, 38, 30, 22, 14, 6, 64,
  56, 48, 40, 32, 24, 16, 8, 57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3, 61, 53,
  45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];

const PERMUTATION = [
  16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10, 2, 8, 24, 14, 32, 27, 3, 9, 19, 13,
  30, 6, 22, 11, 4, 25,
];

const KEY_CHOICE_1 = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18, 10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60,
  52, 44, 36, 63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22, 14, 6, 61, 53, 45, 37, 29, 21,
  13, 5, 28, 20, 12, 4,
];

const KEY_CHOICE_2 = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2, 41, 52,
  31, 37, 47, 55, 30, 40, 51, 45, 33, 48, 44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];

const KEY_SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

/** Each table has four rows of 16 numbers */
const S_BOXES = /* @__PURE__ */ (() =>
  [
    "e4d12fb83a6c5907 0f74e2d1a6cb9538 41e8d62bfc973a50 fc8249175b3ea06d",
    "f18e6b34972dc05a 3d47f28ec01a69b5 0e7ba4d158c6932f d8a13f42b67c05e9",
    "a09e63f51dc7b428 d709346a285ecbf1 d6498f30b12c5ae7 1ad069874fe3b52c",
    "7de3069a1285bc4f d8b56f03472c1ae9 a690cb7df13e5284 3f06a1d8945bc72e",
    "2c417ab6853fd0e9 eb2c47d150fa3986 421bad78f9c5630e b8c71e2d6f09a453",
    "c1af92680d34e75b af427c9561de0b38 9ef528c3704a1db6 432c95fabe17608d",
    "4b2ef08d3c975a61 d0b7491ae35c2f86 14bdc37eaf680592 6bd814a7950fe23c",
    "d2846fb1a93e50c7 1fd8a374c56b0e92 7b419ce206adf358 21e74a8dfc90356b",
  ].map(digits => Array.from(digits.replaceAll(" ", ""), digit => Number.parseInt(digit, 16))))();

type Bits = readonly number[];

const toBits = (bytes: Uint8Array): Bits =>
  Array.from({ length: bytes.length * 8 }, (_, i) => (bytes[i >> 3] >> (7 - (i & 7))) & 1);

const pick = (bits: Bits, table: readonly number[]): Bits => table.map(i => bits[i - 1]);

/** The bits that each round takes from the key, first round first */
function roundKeys(key: Uint8Array): Bits[] {
  const bits = pick(toBits(key), KEY_CHOICE_1);
  let shift = 0;

  return KEY_SHIFTS.map(count => {
    shift += count;

    const half = (from: number): Bits =>
      Array.from({ length: 28 }, (_, i) => bits[from + ((i + shift) % 28)]);

    return pick([...half(0), ...half(28)], KEY_CHOICE_2);
  });
}

/** One of the 16 rounds: mix one half with the key */
function mix(half: Bits, key: Bits): Bits {
  const mixed: number[] = [];

  for (let box = 0; box < 8; box++) {
    // Six bits, which overlap with those of the boxes next to it
    const [a, b, c, d, e, f] = [0, 1, 2, 3, 4, 5].map(
      i => half[(box * 4 + i + 31) % 32] ^ key[box * 6 + i],
    );
    const value = S_BOXES[box][(a * 2 + f) * 16 + b * 8 + c * 4 + d * 2 + e];

    mixed.push((value >> 3) & 1, (value >> 2) & 1, (value >> 1) & 1, value & 1);
  }

  return pick(mixed, PERMUTATION);
}

/** Triple DES, with two or three keys of eight bytes in one. */
export function tripleDes(key: Uint8Array): DecryptBlock {
  const [first, second, third = first] = Array.from({ length: key.length / 8 }, (_, i) =>
    roundKeys(key.subarray(i * 8, i * 8 + 8)),
  );
  // It was encrypted with the first, decrypted with the second, and encrypted with the third
  const rounds = [third.toReversed(), second, first.toReversed()];

  return (from, to) => {
    const bits = pick(toBits(from), INITIAL);
    let left = bits.slice(0, 32);
    let right = bits.slice(32);

    for (const keys of rounds) {
      for (const roundKey of keys) {
        const mixed = mix(right, roundKey);

        [left, right] = [right, left.map((bit, i) => bit ^ mixed[i])];
      }

      [left, right] = [right, left];
    }

    const result = [...left, ...right];

    to.fill(0);

    // The last step is the first one backwards
    for (const [i, target] of INITIAL.entries()) {
      to[(target - 1) >> 3] |= result[i] << (7 - ((target - 1) & 7));
    }
  };
}

/** The table of RFC 2268, made from the digits of pi */
const PI_TABLE = /* @__PURE__ */ (() =>
  Array.from(
    (
      "d978f9c419ddb5ed28e9fd794aa0d89dc67e37832b76538e624c6488448bfba2" +
      "179a59f587b34f1361456d8d09817d32bd8f40eb86b77b0bf09521225c6b4e82" +
      "54d66593ce60b21c7356c014a78cf1dc1275ca1f3bbee4d1423dd430a33cb626" +
      "6fbf0eda4669075727f21d9bbc944303f811c7f690ef3ee706c3d52fc8661ed7" +
      "08e8eade8052eef784aa72ac354d6a2a961ad2715a1549744b9fd05e0418a4ec" +
      "c2e0416e0f51cbcc2491af50a1f47039997c3a8523b8b47afc02365b25559731" +
      "2d5dfa98e38a92ae05df2910676cbac9d300e6cfe19ea82c6316013f58e289a9" +
      "0d38341bab33ffb0bb480c5fb9b1cd2ec5f3db47e5a59c770aa62068fe7fc1ad"
    ).matchAll(/../g),
    ([digits]) => Number.parseInt(digits, 16),
  ))();

const RC2_ROTATIONS = [1, 2, 3, 5];

/** RC2, where all bits of the key count. */
export function rc2(key: Uint8Array): DecryptBlock {
  const { length } = key;
  const table = new Uint8Array(128);

  table.set(key);

  for (let i = length; i < 128; i++) {
    table[i] = PI_TABLE[(table[i - 1] + table[i - length]) & 0xff];
  }

  table[128 - length] = PI_TABLE[table[128 - length]];

  for (let i = 127 - length; i >= 0; i--) {
    table[i] = PI_TABLE[table[i + 1] ^ table[i + length]];
  }

  const words = Array.from({ length: 64 }, (_, i) => table[i * 2] | (table[i * 2 + 1] << 8));

  return (from, to) => {
    const r = Uint16Array.from({ length: 4 }, (_, i) => from[i * 2] | (from[i * 2 + 1] << 8));
    let next = 63;

    for (let round = 15; round >= 0; round--) {
      for (let i = 3; i >= 0; i--) {
        const rotation = RC2_ROTATIONS[i];
        const [a, b, c] = [r[(i + 3) % 4], r[(i + 2) % 4], r[(i + 1) % 4]];

        r[i] = (r[i] >> rotation) | (r[i] << (16 - rotation));
        r[i] -= words[next--] + (a & b) + (~a & c);
      }

      // After the fifth and the eleventh of the 16 rounds
      if (round === 11 || round === 5) {
        for (let i = 3; i >= 0; i--) {
          r[i] -= words[r[(i + 3) % 4] & 63];
        }
      }
    }

    for (const [i, word] of r.entries()) {
      to[i * 2] = word;
      to[i * 2 + 1] = word >> 8;
    }
  };
}
