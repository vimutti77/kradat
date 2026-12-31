/**
 * Our own compression as WebAssembly, for browsers. It takes a third to a half of the time that `flate.ts` takes, and
 * gives the same bytes.
 *
 * A page can forbid WebAssembly with its Content Security Policy, unless that has 'wasm-unsafe-eval'. Then there is no
 * result here, and `zlib.ts` goes on with `flate.ts`.
 */

import { inflate } from "./flate";
import { WASM } from "./flate-wasm.generated";

/** What `scripts/wasm/flate.as.ts` exports. Addresses can come as negative numbers, because they have 32 bits */
interface Exports {
  memory: WebAssembly.Memory;
  start: () => void;
  place: (size: number) => number;
  result: () => number;
  deflate: (size: number) => number;
  inflate: (size: number, limit: number) => number;
}

/** Sizes have to fit into 31 bits, also those of what comes out */
const MAX_INPUT = 2 ** 30;
const MAX_OUTPUT = 2 ** 31 - 1;
/** The memory of WebAssembly never gets smaller, so after a large image, this starts again with a new one */
const MAX_KEPT = 2 ** 25;

export class WasmFlate {
  private module: WebAssembly.Module | undefined;
  private exports: Exports | undefined;
  private isPossible = true;

  /** Compress to zlib data. Gives nothing if there is no WebAssembly here, or not enough memory for it. */
  deflate(data: Uint8Array): Uint8Array<ArrayBuffer> | undefined {
    return this.run(data, ({ deflate }) => deflate(data.length));
  }

  /** Decompress zlib data. Also gives nothing for damaged data, and if more bytes than `limit` come out. */
  inflate(data: Uint8Array, limit: number): Uint8Array<ArrayBuffer> | undefined {
    return this.run(data, ({ inflate }) => inflate(data.length, Math.min(limit, MAX_OUTPUT)));
  }

  private run(
    data: Uint8Array,
    call: (exports: Exports) => number,
  ): Uint8Array<ArrayBuffer> | undefined {
    const exports = data.length < MAX_INPUT ? this.load() : undefined;
    const input = exports ? exports.place(data.length) >>> 0 : 0;

    if (!exports || input === 0) {
      return undefined;
    }

    new Uint8Array(exports.memory.buffer).set(data, input);

    const size = call(exports);
    // Another buffer than before if the memory has grown
    const { buffer } = exports.memory;
    const output = exports.result() >>> 0;

    if (buffer.byteLength > MAX_KEPT) {
      this.exports = undefined;
    }

    // A copy, because the next call writes to the same place
    return size < 0 ? undefined : new Uint8Array(buffer, output, size).slice();
  }

  private load(): Exports | undefined {
    if (this.exports || !this.isPossible) {
      return this.exports;
    }

    try {
      this.module ??= new WebAssembly.Module(
        inflate(Uint8Array.from(atob(WASM), char => char.charCodeAt(0))),
      );

      // Nothing in the file tells the types
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      const exports = new WebAssembly.Instance(this.module).exports as unknown as Exports;

      exports.start();
      this.exports = exports;
    } catch {
      // Forbidden, not there at all, or no memory. The browser reports each attempt that a page forbids, so there is
      // only one
      this.isPossible = false;
    }

    return this.exports;
  }
}
