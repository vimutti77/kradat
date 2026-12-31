import { FLATE_DATA, noise } from "@kradat/test-utils";
import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { sameBytes } from "./bytes";
import * as flate from "./flate";
import { WasmFlate } from "./flate-wasm";

const { text } = FLATE_DATA;
const wasm = new WasmFlate();

const isSame = (one: Uint8Array | undefined, other: Uint8Array): boolean =>
  one !== undefined && sameBytes(one, other);

describe("deflate", () => {
  for (const [name, input] of Object.entries(FLATE_DATA)) {
    it(`gives the same bytes as the JavaScript: ${name}`, () => {
      expect(isSame(wasm.deflate(input), flate.deflate(input))).toBe(true);
    });
  }

  it("gives the same bytes as the JavaScript for data of every size", () => {
    // The tables grow with the data up to the window of 2^15 bytes
    const around = Array.from({ length: 11 }, (_, i) => 2 ** (i + 6)).flatMap(n => [
      n - 1,
      n,
      n + 1,
    ]);
    const data = Uint8Array.from({ length: 2 ** 16 + 1 }, (_, i) => ((i * i) % 251) & (i >> 7));
    const wrong = [...Array(40).keys(), ...around].filter(size => {
      const part = data.subarray(0, size);

      return !isSame(wasm.deflate(part), flate.deflate(part));
    });

    expect(wrong).toEqual([]);
  });
});

describe("inflate", () => {
  for (const [name, input] of Object.entries(FLATE_DATA)) {
    it(`reads all that zlib writes: ${name}`, () => {
      // Without compression, the fastest, the usual and the best one, and only with the fixed codes
      for (const options of [0, 1, 6, 9]
        .map(level => ({ level }))
        .concat({ strategy: 4 } as never)) {
        expect(isSame(wasm.inflate(deflateSync(input, options), Infinity), input)).toBe(true);
      }
    });
  }

  it("gives nothing for damaged data, or the same as the JavaScript", () => {
    const random = noise(4 * 1500, 5);
    const data = [text, FLATE_DATA["codes that would be longer than 15 bits"].subarray(0, 4000)];
    const files = data.flatMap(part => [
      new Uint8Array(deflateSync(part)),
      new Uint8Array(deflateSync(part, { strategy: 4 })),
    ]);
    let read = 0;

    for (let i = 0; i < random.length; i += 4) {
      const damaged = files[(i / 4) % files.length].slice();
      const at = 2 + ((random[i] * 256 + random[i + 1]) % (damaged.length - 2));

      damaged[at] = random[i + 2];

      // Every other one also ends too early
      const file = i % 8 === 0 ? damaged : damaged.subarray(0, at + random[i + 3]);
      const result = wasm.inflate(file, 1_000_000);

      if (result) {
        read++;
        expect(isSame(result, flate.inflate(file, 1_000_000))).toBe(true);
      }
    }

    // Both happen
    expect(read).toBeGreaterThan(100);
    expect(read).toBeLessThan(1400);
  });

  it("gives nothing for what is not zlib data", () => {
    for (const data of [[], [0x78], [0xff, 0xff, 0xff, 0xff], [0x0a, 0x78, 0x9c, 3, 0]]) {
      expect(wasm.inflate(Uint8Array.from(data), Infinity)).toBeUndefined();
    }
  });

  it("ignores a wrong or missing checksum", () => {
    const compressed = new Uint8Array(deflateSync(text)).fill(0, -4);

    expect(isSame(wasm.inflate(compressed, Infinity), text)).toBe(true);
    expect(isSame(wasm.inflate(compressed.subarray(0, -4), Infinity), text)).toBe(true);
  });

  it("stops at the limit", () => {
    // With codes, and without compression
    for (const level of [0, 6]) {
      const bomb = deflateSync(new Uint8Array(1_000_000), { level });

      expect(wasm.inflate(bomb, 999_999)).toBeUndefined();
      expect(wasm.inflate(bomb, 0)).toBeUndefined();
      expect(wasm.inflate(bomb, 1_000_000)).toHaveLength(1_000_000);
    }
  });
});

describe("WebAssembly of the browser", () => {
  const { WebAssembly } = globalThis;

  /** Replaces a part of it, and counts how often that is called */
  const replace = (name: "Module" | "Instance", make: (...all: any[]) => object) => {
    const calls = { count: 0 };

    globalThis.WebAssembly = {
      Module: WebAssembly.Module,
      Instance: WebAssembly.Instance,
      [name]: function replaced(...all: any[]) {
        calls.count++;

        return make(...all);
      },
    } as unknown as typeof WebAssembly;

    return calls;
  };

  afterEach(() => {
    globalThis.WebAssembly = WebAssembly;
  });

  // The Content Security Policy of a page does this, and the browser reports each attempt
  it("is tried only once if the page forbids it", () => {
    const calls = replace("Module", () => {
      throw new WebAssembly.CompileError("Refused to compile");
    });
    const forbidden = new WasmFlate();

    expect(forbidden.deflate(text)).toBeUndefined();
    expect(forbidden.inflate(deflateSync(text), Infinity)).toBeUndefined();
    expect(calls.count).toBe(1);
  });

  it("does not have to be there", () => {
    globalThis.WebAssembly = undefined as never;

    expect(new WasmFlate().deflate(text)).toBeUndefined();
  });

  // Its memory never gets smaller, so one large image would take it for as long as the page is open
  it("gives the memory of large data back, and keeps that of small data", () => {
    const calls = replace("Instance", module => new WebAssembly.Instance(module));
    const wasm = new WasmFlate();
    const large = new Uint8Array(40_000_000);

    for (const data of [text, text, large, text, text]) {
      const compressed = wasm.deflate(data) ?? new Uint8Array(0);

      expect(isSame(wasm.inflate(compressed, Infinity), data)).toBe(true);
    }

    // At the start, then after packing and after unpacking the large data
    expect(calls.count).toBe(3);
  });
});

it("is compiled from the source as it is now. If not: bun scripts/wasm/build.ts", () => {
  const read = (path: string) =>
    readFileSync(join(process.cwd(), path), "utf8").replaceAll("\r\n", "\n");
  const source = read("scripts/wasm/flate.as.ts");
  const hash = createHash("sha256").update(source).digest("hex");

  expect(read("packages/kradat/src/syntax/flate-wasm.generated.ts")).toContain(
    `SHA-256 of the source: ${hash}\n`,
  );
});
