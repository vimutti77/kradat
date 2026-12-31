/**
 * Compiles our own code to WebAssembly, and writes it into the packages that need it. Only needed after a change to a
 * file with the ending `.as.ts`, and the tests of these packages find out if somebody forgets it.
 *
 * Usage: bun scripts/wasm/build.ts
 */

import { Glob } from "bun";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

/** Not in `package.json`, because the compiler takes 120 MB, and nearly nobody needs it */
const COMPILER = "assemblyscript@0.28.21";

/** What is compiled: all source files, the one that exports the functions, and where the result goes */
const PROGRAMS = [
  {
    sources: "flate.as.ts",
    entry: "flate.as.ts",
    target: "kradat/src/syntax/flate-wasm.generated.ts",
  },
  {
    sources: "webp/*.as.ts",
    entry: "webp/index.as.ts",
    target: "plugin-webp/src/webp.generated.ts",
  },
];

const folder = await mkdtemp(join(tmpdir(), "kradat-wasm-"));

try {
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

  await Bun.write(join(folder, "package.json"), "{}");
  run("add", "--silent", COMPILER);

  for (const { sources, entry, target } of PROGRAMS) {
    const files = [...new Glob(sources).scanSync(import.meta.dir)]
      .map(file => file.replaceAll("\\", "/"))
      .sort();
    const hash = new Bun.CryptoHasher("sha256");

    for (const file of files) {
      // It only takes files that are below the folder where it runs
      await cp(join(import.meta.dir, file), join(folder, file));
      // Without the line ends of Windows, which git can add
      hash.update((await Bun.file(join(folder, file)).text()).replaceAll("\r\n", "\n"));
    }

    run("x", "asc", entry, "--outFile", "out.wasm", "-O3", "--noAssert", "--runtime", "stub");

    const wasm = await Bun.file(join(folder, "out.wasm")).bytes();
    const packed = deflateSync(wasm, { level: 9 });

    await Bun.write(
      join(import.meta.dir, "../../packages", target),
      `// Written by scripts/wasm/build.ts from scripts/wasm/${sources}, with ${COMPILER}
// SHA-256 of the source: ${hash.digest("hex")}
// With its type, so that the declarations do not have all of it again
export const WASM: string =
  "${packed.toString("base64")}";
`,
    );

    console.log(`${target}: ${wasm.length} bytes, ${packed.length} when compressed`);
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}
