import { ArithmeticEncoder, type Contexts } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { ArithmeticDecoder } from "./arithmetic";

const bytesOfHex = (hex: string): Uint8Array =>
  Uint8Array.from(hex.split(" "), byte => Number.parseInt(byte, 16));

describe("Arithmetic decoder", () => {
  it("decodes the example of the specification", () => {
    // T.88, H.2
    const decoder = new ArithmeticDecoder(
      bytesOfHex(
        "84 c7 3b fc e1 a1 43 04 02 20 00 00 41 0d bb 86 f4 31 7f ff 88 ff 37 47 1a db 6a df ff ac",
      ),
    );
    const contexts = new Uint8Array(1);
    const bytes = Array.from({ length: 32 }, () =>
      Array.from({ length: 8 }).reduce<number>(value => value * 2 + decoder.bit(contexts, 0), 0),
    );

    expect(bytes).toEqual([
      ...bytesOfHex(
        "00 02 00 51 00 00 00 c0 03 52 87 2a aa aa aa aa 82 c0 20 00 fc d7 9e f6 bf 7f ed 90 4f 46 a3 bf",
      ),
    ]);
  });

  it("learns how likely the bits are", () => {
    // From as likely as the other one to one of ten thousand, so that it comes to each state
    for (const rarity of [2, 3, 5, 9, 17, 33, 70, 200, 600, 2000, 10000]) {
      const encoder = new ArithmeticEncoder();
      const known: Contexts = new Map();
      let seed = rarity;
      const bits = Array.from({ length: 20000 }, (_, i) => {
        seed = (seed * 75 + 74) % 65537;

        // The rare one is another one after a while
        return (seed % rarity === 0) === i < 15000 ? 1 : 0;
      });

      for (const bit of bits) {
        encoder.bit(known, 0, bit);
      }

      const decoder = new ArithmeticDecoder(encoder.finish());
      const contexts = new Uint8Array(1);

      expect(bits.findIndex(bit => decoder.bit(contexts, 0) !== bit)).toBe(-1);
    }
  });

  it("decodes numbers of all sizes, and the mark that ends a list", () => {
    const sizes = [0, 1, 3, 4, 19, 20, 83, 84, 339, 340, 4435, 4436, 2 ** 31];
    const numbers = [...sizes.flatMap(size => (size ? [size, -size] : [size])), undefined, 5];
    const encoder = new ArithmeticEncoder();
    const known: Contexts = new Map();

    for (const value of numbers) {
      encoder.number(known, value);
    }

    const decoder = new ArithmeticDecoder(encoder.finish());
    const contexts = new Uint8Array(512);

    expect(numbers.map(() => decoder.number(contexts))).toEqual(numbers);
  });

  it("decodes numbers with a fixed count of bits", () => {
    const encoder = new ArithmeticEncoder();
    const known: Contexts = new Map();
    const numbers = [0, 31, 1, 16, 21, 21, 21, 7];

    for (const value of numbers) {
      encoder.fixed(known, 5, value);
    }

    const decoder = new ArithmeticDecoder(encoder.finish());
    const contexts = new Uint8Array(32);

    expect(numbers.map(() => decoder.fixed(contexts, 5))).toEqual(numbers);
  });

  it("reads only its own part of the data", () => {
    const encoder = new ArithmeticEncoder();
    const known: Contexts = new Map();

    for (let i = 0; i < 40; i++) {
      encoder.bit(known, 0, i % 3 === 0 ? 1 : 0);
    }

    // Without the mark at the end, which decoders do not need
    const data = encoder.finish().subarray(0, -2);
    const all = Uint8Array.of(1, 2, 3, ...data, 4, 5, 6);
    const decoder = new ArithmeticDecoder(all, 3, 3 + data.length);
    const contexts = new Uint8Array(1);

    expect(Array.from({ length: 40 }, () => decoder.bit(contexts, 0))).toEqual(
      Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? 1 : 0)),
    );
  });
});
