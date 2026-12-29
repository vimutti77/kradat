import { describe, expect, it } from "bun:test";
import { deflateSync, inflateSync } from "node:zlib";

import { ascii } from "./bytes";
import * as flate from "./flate";
import { deflate, inflate } from "./zlib";

const text = ascii("the quick brown fox jumps over the lazy dog. ".repeat(200));

describe("deflate", () => {
  it("uses the zlib of the runtime", () => {
    const sizes = [6, 9].map(level => deflateSync(text, { level }).length);

    expect(sizes).toContain(deflate(text).length);
    expect(sizes).not.toContain(flate.deflate(text).length);
  });

  it("gives what others can read", () => {
    for (const data of [new Uint8Array(0), Uint8Array.of(7), text]) {
      expect(Uint8Array.from(inflateSync(deflate(data))) as Uint8Array).toEqual(data);
      expect(flate.inflate(deflate(data))).toEqual(data);
      expect(inflate(flate.deflate(data))).toEqual(data);
    }
  });
});

describe("inflate", () => {
  const compressed = deflate(text);

  it("reads damaged data, for which zlib only gives an error", () => {
    const wrongChecksum = compressed.slice();
    wrongChecksum[compressed.length - 1] ^= 1;

    for (const data of [
      wrongChecksum,
      compressed.slice(0, -4),
      Uint8Array.of(10, ...compressed),
      Uint8Array.of(...compressed, 13, 10),
    ]) {
      expect(inflate(data)).toEqual(text);
    }

    expect(inflate(new Uint8Array(0))).toHaveLength(0);
    expect(inflate(compressed.slice(0, -12)).length).toBeGreaterThan(0);
  });

  it("stops at the limit", () => {
    expect(inflate(compressed, text.length)).toEqual(text);

    for (const limit of [text.length - 1, 1, 0]) {
      expect(() => inflate(compressed, limit)).toThrow(`more than ${limit} bytes`);
    }
  });
});

// Node.js gives a part of a buffer of 16 KB or more. A `Buffer` also has a `slice` that gives no copy
it("gives plain bytes that take no more memory than they need", () => {
  const small = ascii("BT ET");

  for (const bytes of [deflate(small), inflate(deflate(small)), deflate(text)]) {
    expect(bytes.constructor).toBe(Uint8Array);
    expect(bytes.buffer.byteLength).toBeLessThan(bytes.length * 1.1 + 1);
  }
});
