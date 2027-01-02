import { fibonacci, FLATE_DATA, noise, photo, scan } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { deflateRawSync, deflateSync, inflateSync } from "node:zlib";

import { ascii, sameBytes } from "./bytes";
import { deflate, inflate } from "./flate";

const text = ascii("the quick brown fox jumps over the lazy dog. ".repeat(200));

describe("deflate", () => {
  for (const [name, input] of Object.entries(FLATE_DATA)) {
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

  // Short matches took more bits than the literals that they stand for. These had 118 KB and 95 KB then
  it("compresses photos and scanned pages as well as zlib", () => {
    // Numbers, because Node.js and Bun do not have the same zlib
    expect(deflate(photo(300_000)).length).toBeLessThan(105_000);
    expect(deflate(scan(300_000)).length).toBeLessThan(80_000);
  });

  // Of a long match, only both ends are remembered. If the nearest place with the same bytes is in between, matches have
  // to come from far away, which takes up to half as many bits more
  it("compresses data that repeats itself as well as zlib, whatever its period is", () => {
    const wrong = [1, 2, 15, 16, 17, 32, 33, 100, 200, 241, 242, 243, 257, 258].filter(period => {
      const data = noise(period);
      const all = Uint8Array.from({ length: 100_000 }, (_, i) => data[i % period]);

      return deflate(all).length > deflateSync(all).length * 1.05;
    });

    expect(wrong).toEqual([]);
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
