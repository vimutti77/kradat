/**
 * Compression with what the runtime has built in, or else with our own.
 *
 * Node.js and Bun have zlib, which is several times as fast as `flate.ts`. Browsers only have
 * `CompressionStream`. It gives its result later, but saving a file does not wait for anything. So they get our own
 * WebAssembly, and `flate.ts` where a page does not allow that.
 */

import { plainBytes } from "./bytes";
import * as flate from "./flate";
import { WasmFlate } from "./flate-wasm";

/** Not imported, because browsers do not have it */
const zlib = globalThis.process?.getBuiltinModule?.("node:zlib");
const wasm = /* @__PURE__ */ new WasmFlate();

/**
 * The usual level of Bun makes images 7 % larger than ours, and its highest one is still fast. For
 * Node.js that takes eight times as long, and makes them only 2 % smaller.
 */
const level = "Bun" in globalThis ? 9 : 6;

/** Compress to zlib data. How many bytes it takes is not the same in each runtime. */
export function deflate(data: Uint8Array): Uint8Array {
  return zlib
    ? withoutRest(zlib.deflateSync(data, { level }))
    : (wasm.deflate(data) ?? flate.deflate(data));
}

/**
 * Decompress zlib data. Of damaged data, gives what comes before the damage.
 *
 * @param limit Throws `too-large` when more bytes than this come out
 */
export function inflate(data: Uint8Array, limit = Infinity): Uint8Array {
  if (zlib) {
    try {
      const options = limit === Infinity ? {} : { maxOutputLength: limit };

      return withoutRest(zlib.inflateSync(data, options));
    } catch {
      // Damaged or too large. For both, zlib gives nothing but an error
    }
  }

  // The same for WebAssembly. Only `flate.ts` gives what comes before the damage, and says that it is too large
  return (zlib ? undefined : wasm.inflate(data, limit)) ?? flate.inflate(data, limit);
}

/**
 * Node.js takes 16 KB or more for each result, however small it is. Files have thousands of small
 * streams, and all that memory would be in use for as long as the document is.
 */
const withoutRest = (bytes: Uint8Array): Uint8Array =>
  bytes.length * 1.1 >= bytes.buffer.byteLength ? plainBytes(bytes) : new Uint8Array(bytes);
