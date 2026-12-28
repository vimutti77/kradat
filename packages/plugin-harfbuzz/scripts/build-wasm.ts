/**
 * Puts HarfBuzz into a module. A file of its own would have to be found and fetched, which works
 * differently in each bundler.
 *
 * Run it after an update of harfbuzzjs: `bun run --filter @kradat/plugin-harfbuzz build:wasm`
 */

import { join } from "node:path";
import { gzipSync } from "node:zlib";

const file = Bun.resolveSync("harfbuzzjs/dist/harfbuzz.wasm", import.meta.dir);
const { version } = await Bun.file(join(file, "../../package.json")).json();
const wasm = await Bun.file(file).bytes();
const packed = gzipSync(wasm, { level: 9 });

await Bun.write(
  join(import.meta.dir, "../src/wasm.generated.ts"),
  `// Written by scripts/build-wasm.ts from harfbuzzjs ${version}. See the NOTICE file for its license.
// With its type, so that the declarations do not have all of it again
export const WASM: string =
  "${packed.toString("base64")}";
`,
);

console.log(`harfbuzzjs ${version}: ${wasm.length} bytes, ${packed.length} when compressed`);
