/** Calls our own decoder, which is written in AssemblyScript, see `scripts/wasm/webp/`. */

import { WASM } from "./webp.generated";

/** What `scripts/wasm/webp/index.as.ts` exports. Addresses can come as negative numbers, because they have 32 bits */
interface Exports {
  memory: WebAssembly.Memory;
  place: (size: number) => number;
  decodeLossless: (size: number) => number;
  decodeLossy: (size: number, opacitySize: number, quality: number) => number;
  getWidth: () => number;
  getHeight: () => number;
  getPixels: () => number;
  getJpeg: () => number;
  getJpegSize: () => number;
  getOpacity: () => number;
}

interface Size {
  width: number;
  height: number;
}

type Bytes = Uint8Array<ArrayBuffer>;

const TOO_LARGE = -2;
/** The memory of WebAssembly never gets smaller, so after a large image, this starts again with a new one */
const MAX_KEPT = 2 ** 25;

export class Decoder {
  private exports: Exports | undefined;

  private constructor(private readonly module: WebAssembly.Module) {}

  static async start(): Promise<Decoder> {
    const packed = Uint8Array.from(atob(WASM), char => char.charCodeAt(0));
    const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate"));

    return new Decoder(await WebAssembly.compile(await new Response(stream).arrayBuffer()));
  }

  /** The pixels of a picture that lost nothing */
  readLossless(data: Uint8Array): Size & { rgba: Bytes } {
    return this.run(
      [data],
      ({ decodeLossless }) => decodeLossless(data.length),
      (exports, copy) => ({ rgba: copy(exports.getPixels(), 4) }),
    );
  }

  /** The pixels of a picture that lost something */
  readLossy(data: Uint8Array, opacity: Uint8Array = new Uint8Array()): Size & { rgba: Bytes } {
    return this.run(
      [data, opacity],
      ({ decodeLossy }) => decodeLossy(data.length, opacity.length, 0),
      (exports, copy) => ({ rgba: copy(exports.getPixels(), 4) }),
    );
  }

  /** The same as a JPEG file, with its opacity apart */
  convertLossy(
    data: Uint8Array,
    quality: number,
    opacity: Uint8Array = new Uint8Array(),
  ): Size & { jpeg: Bytes; alpha?: Bytes } {
    return this.run(
      [data, opacity],
      ({ decodeLossy }) => decodeLossy(data.length, opacity.length, quality),
      (exports, copy) => {
        const start = exports.getJpeg() >>> 0;

        return {
          jpeg: new Uint8Array(exports.memory.buffer, start, exports.getJpegSize()).slice(),
          ...(opacity.length > 0 && { alpha: copy(exports.getOpacity(), 1) }),
        };
      },
    );
  }

  /**
   * @param parts What the function reads, one behind the other
   * @param read Takes the result out of the memory. `copy()` gives so many bytes for each pixel
   */
  private run<T>(
    parts: readonly Uint8Array[],
    decode: (exports: Exports) => number,
    read: (exports: Exports, copy: (address: number, bytes: number) => Bytes) => T,
  ): Size & T {
    const exports = (this.exports ??= this.load());

    try {
      let at = exports.place(parts.reduce((size, { length }) => size + length, 0)) >>> 0;

      if (at === 0) {
        throw new RangeError("There is not enough memory for the file");
      }

      for (const part of parts) {
        new Uint8Array(exports.memory.buffer).set(part, at);
        at += part.length;
      }

      const result = decode(exports);
      const [width, height] = [exports.getWidth(), exports.getHeight()];

      if (result === TOO_LARGE) {
        throw new RangeError("There is not enough memory for the pixels");
      }

      if (result !== 0) {
        throw new Error("The data of the image is damaged");
      }

      // Copies, because the next picture writes to the same place
      const copy = (address: number, bytes: number): Bytes =>
        new Uint8Array(exports.memory.buffer, address >>> 0, width * height * bytes).slice();

      return { width, height, ...read(exports, copy) };
    } finally {
      if (exports.memory.buffer.byteLength > MAX_KEPT) {
        this.exports = undefined;
      }
    }
  }

  private load(): Exports {
    // Nothing in the file tells the types
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
    return new WebAssembly.Instance(this.module).exports as unknown as Exports;
  }
}
