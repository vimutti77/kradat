/** Checks the rules for imports that AGENTS.md lists. */

import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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

const published = readdirSync(root).filter(folder => folder !== "test-utils");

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
  }
});

describe("the core", () => {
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
