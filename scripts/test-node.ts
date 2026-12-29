/**
 * Runs the tests on Node.js: `bun run test:node [part of a file name...]`
 *
 * Bun turns the tests into JavaScript, with a stand-in for `bun:test`.
 */

import { Glob } from "bun";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const outdir = join(root, "node_modules/.cache/test-node");
const wanted = process.argv.slice(2);

const files = [...new Glob("packages/*/src/**/*.test.ts").scanSync(root)]
  .map(file => file.replaceAll("\\", "/"))
  // It tests other libraries, and some of them look for files beside their own code
  .filter(file => !file.startsWith("packages/benchmark/"))
  .filter(file => wanted.length === 0 || wanted.some(part => file.includes(part)));

if (files.length === 0) {
  throw new Error("No test files found");
}

await rm(outdir, { recursive: true, force: true });

await Bun.build({
  entrypoints: files.map(file => join(root, file)),
  outdir,
  root,
  target: "node",
  splitting: true,
  define: { "process.env.NODE_ENV": "process.env.NODE_ENV" },
  sourcemap: "linked",
  plugins: [
    {
      name: "bun:test on Node.js",
      setup(build) {
        build.onResolve({ filter: /^bun:test$/ }, () => ({
          path: join(import.meta.dir, "test-expect.ts"),
        }));
      },
    },
  ],
});

const built = files.map(file => join(outdir, file.replace(/\.ts$/, ".js")));
const { exited } = Bun.spawn(
  ["node", "--enable-source-maps", "--test", "--test-reporter=dot", ...built],
  {
    cwd: root,
    // As `bun test` does it
    env: { ...process.env, NODE_ENV: "test" },
    stdio: ["ignore", "inherit", "inherit"],
  },
);

process.exitCode = await exited;

// Windows Defender takes the one with damaged PDF files for an attack now and then
const gone = built.filter(file => !existsSync(file));

if (gone.length > 0) {
  console.error(
    `Another program removed these tests, such as one that looks for viruses. Try again:\n${gone.join("\n")}`,
  );
  process.exitCode ||= 1;
}
