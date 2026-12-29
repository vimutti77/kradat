import { describe, expect, it } from "bun:test";
import { deflateRawSync, deflateSync, inflateSync } from "node:zlib";

import { ascii, sameBytes } from "./bytes";
import { deflate, inflate } from "./flate";

const text = ascii("the quick brown fox jumps over the lazy dog. ".repeat(200));

/** The same "random" bytes in every run */
function noise(length: number, seed = 1): Uint8Array {
  let state = seed;

  return Uint8Array.from({ length }, () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;

    return state >>> 16;
  });
}

/** Symbol n occurs as often as the n-th Fibonacci number, which asks for very long codes */
function fibonacci(symbols: number): Uint8Array {
  const out: number[] = [];

  for (let symbol = 0, a = 1, b = 1; symbol < symbols; symbol++) {
    out.push(...new Array<number>(a).fill(symbol));
    [a, b] = [b, a + b];
  }

  // Shuffled, so that no matches are found
  const random = noise(out.length * 2);

  return Uint8Array.from(
    [...out.entries()]
      .map(([i, value]) => [value, random[i * 2] * 256 + random[i * 2 + 1]])
      .sort((x, y) => x[1] - y[1]),
    ([value]) => value,
  );
}

describe("deflate", () => {
  const inputs: Record<string, Uint8Array> = {
    nothing: new Uint8Array(0),
    "one byte": Uint8Array.of(7),
    text,
    zeros: new Uint8Array(300_000),
    "bytes without any pattern, over more than one stored block": noise(150_000),
    "codes that would be longer than 15 bits": fibonacci(22),
    "a match at the largest distance": Uint8Array.from([
      ...text.subarray(0, 40),
      ...noise(32_768 - 40),
      ...text.subarray(0, 40),
    ]),
  };

  for (const [name, input] of Object.entries(inputs)) {
    it(`gives what zlib can read: ${name}`, () => {
      const compressed = deflate(input);

      expect(Uint8Array.from(inflateSync(compressed)) as Uint8Array).toEqual(input);
      expect(inflate(compressed)).toEqual(input);
    });
  }

  it("compresses about as well as zlib", () => {
    expect(deflate(text).length).toBeLessThan(deflateSync(text).length * 1.05);
  });

  // Places behind a long match were remembered in the wrong order. Each match was then one of the
  // match before, 257 bytes away instead of 1, and took more than four times as many bits
  it("compresses long runs as well as zlib", () => {
    const zeros = new Uint8Array(1_000_000);

    expect(deflate(zeros).length).toBeLessThan(deflateSync(zeros).length * 1.05);
  });

  it("works for data of every size", () => {
    // The tables grow with the data up to the window of 2^15 bytes
    const around = Array.from({ length: 11 }, (_, i) => 2 ** (i + 6)).flatMap(n => [
      n - 1,
      n,
      n + 1,
    ]);
    const data = Uint8Array.from({ length: 2 ** 16 + 1 }, (_, i) => ((i * i) % 251) & (i >> 7));

    for (const size of [...Array(40).keys(), ...around]) {
      const part = data.subarray(0, size);

      expect(sameBytes(new Uint8Array(inflateSync(deflate(part))), part)).toBe(true);
    }
  });

  it("hardly grows data that cannot be compressed", () => {
    expect(deflate(noise(150_000)).length).toBeLessThan(150_050);
  });
});

describe("inflate", () => {
  it("reads all kinds of blocks", () => {
    for (const level of [0, 1, 6, 9]) {
      expect(inflate(deflateSync(text, { level }))).toEqual(text);
    }

    // Z_FIXED
    expect(inflate(deflateSync(text, { strategy: 4 }))).toEqual(text);
  });

  it("keeps what comes before the end of truncated data", () => {
    const compressed = deflateSync(fibonacci(16));
    const part = inflate(compressed.subarray(0, compressed.length >> 1));

    expect(part.length).toBeGreaterThan(500);
    expect(part).toEqual(fibonacci(16).subarray(0, part.length));
  });

  it("ignores a wrong or missing checksum", () => {
    const compressed = new Uint8Array(deflateSync(text));

    compressed.fill(0, compressed.length - 4);

    expect(inflate(compressed)).toEqual(text);
    expect(inflate(compressed.subarray(0, -4))).toEqual(text);
  });

  it("reads data with a damaged header, without one, and behind a line end", () => {
    const compressed = new Uint8Array(deflateSync(text));

    expect(inflate(Uint8Array.from([0x0a, ...compressed]))).toEqual(text);
    expect(inflate(deflateRawSync(text))).toEqual(text);

    compressed.fill(0xff, 0, 2);
    expect(inflate(compressed)).toEqual(text);
  });

  it("gives nothing for what is not compressed at all", () => {
    expect(inflate(new Uint8Array(0))).toHaveLength(0);
    expect(inflate(Uint8Array.of(0xff, 0xff, 0xff, 0xff))).toHaveLength(0);
  });

  it("stops at the limit", () => {
    const bomb = deflateSync(new Uint8Array(1_000_000));

    expect(() => inflate(bomb, 999_999)).toThrow("more than 999999 bytes");
    expect(inflate(bomb, 1_000_000)).toHaveLength(1_000_000);
  });
});
