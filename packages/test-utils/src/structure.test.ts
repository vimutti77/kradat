/** Checks the rules for imports that AGENTS.md lists. */

import { describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

/** Folders of the core, lowest first. A folder may import from itself and from those before it. */
const LAYERS = [
  "syntax",
  "fonts",
  "plugins",
  "graphics",
  "text",
  "annotations",
  "forms",
  "document",
  "index.ts",
];

const root = join(process.cwd(), "packages");

interface Import {
  file: string;
  from: string;
  /** Whether it is only for TypeScript */
  isType: boolean;
}

const slashes = (path: string): string => path.replaceAll("\\", "/");

/** Imports of the source of a package, without its tests. */
function importsOf(folder: string): Import[] {
  const source = join(root, folder, "src");

  if (!existsSync(source)) {
    return [];
  }

  return readdirSync(source, { recursive: true, encoding: "utf8" })
    .map(slashes)
    .filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .flatMap(file =>
      [
        ...readFileSync(join(source, file), "utf8").matchAll(
          /^(?:import|export)\b[^;"]*?from "([^"]+)"|^import "([^"]+)"|\bimport\("([^"]+)"\)/gm,
        ),
      ].map(([all, a, b, c]) => ({
        file,
        from: a ?? b ?? c,
        isType: /^(?:import|export) type\b/.test(all),
      })),
    );
}

/** The packages with a version. `scripts/packages/pack.ts` tells them apart in the same way */
const published = readdirSync(root).filter(
  folder => JSON.parse(readFileSync(join(root, folder, "package.json"), "utf8")).version,
);

describe("published packages", () => {
  for (const folder of published) {
    const imports = importsOf(folder);
    const manifest = JSON.parse(readFileSync(join(root, folder, "package.json"), "utf8"));
    const declared = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies });

    it(`${folder} declares what it imports`, () => {
      const missing = imports.filter(
        ({ from }) =>
          !from.startsWith(".") &&
          !declared.some(name => from === name || from.startsWith(`${name}/`)),
      );

      // Imports of node: end up here as well, which browsers do not have
      expect(missing).toEqual([]);
    });

    it(`${folder} imports only its own files by path`, () => {
      const outside = imports.filter(
        ({ file, from }) =>
          from.startsWith(".") && slashes(join(dirname(file), from)).startsWith("../"),
      );

      expect(outside).toEqual([]);
    });

    // With the paths of tsconfig.json, @kradat/sign had all of kradat in it. Its classes were not
    // those of the documents that people gave it
    it(`${folder} is built from its own files only`, () => {
      const outdir = mkdtempSync(join(tmpdir(), "kradat-build-"));
      const [command, ...args] = manifest.scripts.build
        .split(" ")
        .filter((arg: string) => arg !== "--dts")
        .map((arg: string) => (arg === "dist" ? outdir : arg));

      try {
        execFileSync(command, args, { cwd: join(root, folder), stdio: "ignore" });

        // The bundler names each file above its code
        const code = readFileSync(join(outdir, "index.js"), "utf8");
        const files = [...code.matchAll(/^\/\/ (\S+\.ts)$/gm)].map(([, file]) => file);

        expect(files.length).toBeGreaterThan(0);
        expect(files.filter(file => !file.startsWith("src/"))).toEqual([]);

        // The bundler puts "production" there by itself, and nobody would see errors in development
        const readsMode = (source: string) => source.includes("process.env.NODE_ENV");

        expect(readsMode(code)).toBe(
          files.some(file => readsMode(readFileSync(join(root, folder, file), "utf8"))),
        );
      } finally {
        rmSync(outdir, { recursive: true });
      }
    });
  }
});

/** What a bundler makes of the published code for an app, with the names that it has there */
function bundleFor(imports: string): string {
  const folder = mkdtempSync(join(tmpdir(), "kradat-app-"));
  const build = (from: string, to: string) =>
    execFileSync("bun", ["build", from, "--outdir", to, "--target", "browser"], {
      cwd: join(root, "kradat"),
      stdio: "ignore",
    });

  try {
    // As it is published, all code is in one file. Bundlers know less about that than about the sources
    build("src/index.ts", join(folder, "kradat"));
    writeFileSync(join(folder, "app.js"), `export { ${imports} } from "./kradat/index.js";`);
    build(join(folder, "app.js"), join(folder, "out"));

    return readFileSync(join(folder, "out/app.js"), "utf8");
  } finally {
    rmSync(folder, { recursive: true });
  }
}

describe("the core", () => {
  // As methods of the page, these were in all apps, also in those that only write
  it("leaves the code for reading pages out of apps that do not need it", () => {
    const [text, images] = ["class PageText", "class ImageReader"];
    const writing = bundleFor("addPage, createPdf, drawText, savePdf");

    expect(writing).toContain("class PdfDocument");
    expect(writing).not.toContain(text);
    expect(writing).not.toContain(images);

    const reading = bundleFor("loadPdf, readImages, readText");

    expect(reading).toContain(text);
    expect(reading).toContain(images);
  });

  it("imports only from lower layers", () => {
    const layerOf = (path: string): number => LAYERS.indexOf(path.split("/")[0]);
    const imports = importsOf("kradat");
    const wrong = imports.filter(
      ({ file, from, isType }) =>
        // A link can say to which page it leads, which needs nothing at run time
        !isType &&
        from.startsWith(".") &&
        layerOf(slashes(relative(".", join(dirname(file), from)))) > layerOf(file),
    );

    expect(imports.length).toBeGreaterThan(10);
    expect(imports.filter(({ file }) => layerOf(file) < 0)).toEqual([]);
    expect(wrong).toEqual([]);
  });
});
