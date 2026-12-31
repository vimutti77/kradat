/**
 * Compiles our own code to WebAssembly, and writes it into `packages/kradat/src/syntax/flate-wasm.generated.ts`. Only
 * needed after a change to `flate.as.ts`, and `flate-wasm.test.ts` finds out if somebody forgets it.
 *
 * Usage: bun scripts/wasm/build.ts
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

/** Not in `package.json`, because the compiler takes 120 MB, and nearly nobody needs it */
const COMPILER = "assemblyscript@0.28.21";
const SOURCE = join(import.meta.dir, "flate.as.ts");
const TARGET = join(import.meta.dir, "../../packages/kradat/src/syntax/flate-wasm.generated.ts");

const folder = await mkdtemp(join(tmpdir(), "kradat-wasm-"));

try {
  // It only takes files that are below the folder where it runs
  await Bun.write(join(folder, "flate.ts"), Bun.file(SOURCE));
  await Bun.write(join(folder, "package.json"), "{}");

  const run = (...command: string[]): void => {
    const { exitCode } = Bun.spawnSync([process.execPath, ...command], {
      cwd: folder,
      stdout: "inherit",
      stderr: "inherit",
    });

    if (exitCode !== 0) {
      throw new Error(`bun ${command.join(" ")} has stopped with the code ${exitCode}`);
    }
  };

  run("add", "--silent", COMPILER);
  run("x", "asc", "flate.ts", "--outFile", "flate.wasm", "-O3", "--noAssert", "--runtime", "stub");

  const wasm = await Bun.file(join(folder, "flate.wasm")).bytes();
  const packed = deflateSync(wasm, { level: 9 });
  // Without the line ends of Windows, which git can add
  const source = (await Bun.file(SOURCE).text()).replaceAll("\r\n", "\n");
  const hash = new Bun.CryptoHasher("sha256").update(source).digest("hex");

  await Bun.write(
    TARGET,
    `// Written by scripts/wasm/build.ts from scripts/wasm/flate.as.ts, with ${COMPILER}
// SHA-256 of the source: ${hash}
// With its type, so that the declarations do not have all of it again
export const WASM: string =
  "${packed.toString("base64")}";
`,
  );

  console.log(`${wasm.length} bytes, ${packed.length} when compressed`);
} finally {
  await rm(folder, { recursive: true, force: true });
}
