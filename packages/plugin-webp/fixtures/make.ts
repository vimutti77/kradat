/**
 * Makes the files of the tests again with libwebp, the encoder of Google, which @jsquash/webp has as WebAssembly:
 * `bun packages/plugin-webp/fixtures/make.ts`
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LOSSLESS, LOSSY } from "./files";
import { PICTURES, pixelsOf } from "./picture";

/** Not in `package.json`, because only this program needs it */
const ENCODER = "@jsquash/webp@1.5.0";

interface Pixels {
  data: Uint8Array;
  width: number;
  height: number;
}

const folder = mkdtempSync(join(tmpdir(), "webp-"));

try {
  writeFileSync(join(folder, "package.json"), "{}");

  const { exitCode, stderr } = Bun.spawnSync([process.execPath, "add", ENCODER], { cwd: folder });

  if (exitCode !== 0) {
    throw new Error(stderr.toString());
  }

  const { resolve } = createRequire(join(folder, "package.json"));
  const load = async (name: "encode" | "decode", wasm: string) => {
    const { init, default: run } = await import(resolve(`@jsquash/webp/${name}.js`));

    await init(new WebAssembly.Module(readFileSync(resolve(`@jsquash/webp/codec/${wasm}`))));

    return run;
  };
  const encode: (pixels: Pixels, options: object) => Promise<ArrayBuffer> = await load(
    "encode",
    "enc/webp_enc_simd.wasm",
  );
  const decode: (file: ArrayBuffer) => Promise<Pixels> = await load("decode", "dec/webp_dec.wasm");
  const write = (name: string, file: ArrayBuffer) => {
    writeFileSync(join(import.meta.dir, name), new Uint8Array(file));
    console.log(name, file.byteLength);
  };

  // The decoder makes one of these, which only browsers have
  globalThis.ImageData ??= class {
    constructor(
      readonly data: Uint8ClampedArray,
      readonly width: number,
      readonly height: number,
    ) {}
  } as never;
  mkdirSync(join(import.meta.dir, "right"), { recursive: true });

  const all = { ...LOSSLESS, ...LOSSY } as typeof LOSSY;

  for (const [name, [picture, options, changedBits = []]] of Object.entries(all)) {
    const { width, height } = PICTURES[picture];
    const pixels = { data: pixelsOf(PICTURES[picture]), width, height };
    const file = await encode(pixels, { lossless: name in LOSSLESS ? 1 : 0, ...options });
    const bytes = new Uint8Array(file);

    for (const bit of changedBits) {
      bytes[bit >> 3] ^= 1 << (bit & 7);
    }

    write(name, file);

    if (name in LOSSY) {
      write(join("right", name), await encode(await decode(file), { lossless: 1, exact: 1 }));
    }
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
