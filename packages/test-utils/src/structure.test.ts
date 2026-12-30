/** Checks the rules for imports and for the API that AGENTS.md and API-DESIGN.md list. */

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
  "internal.ts",
];

/** Only these have methods and can be made with `new`: basic values, as `Map` and `Array`, and errors */
const BASIC_VALUES = [
  ...[
    "Matrix",
    "ObjectStore",
    "PdfDict",
    "PdfError",
    "PdfName",
    "PdfRef",
    "PdfStream",
    "PdfString",
  ],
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

const manifestOf = (folder: string) =>
  JSON.parse(readFileSync(join(root, folder, "package.json"), "utf8"));

/** Give what `use` makes of a folder that is only there for that. */
function withFolder<T>(use: (folder: string) => T): T {
  const folder = mkdtempSync(join(tmpdir(), "kradat-build-"));

  try {
    return use(folder);
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** Build the code of a package as it is published, and give what `use` makes of the result. */
const withBuild = <T>(folder: string, use: (outdir: string) => T): T =>
  withFolder(outdir => {
    const [command, ...args] = manifestOf(folder)
      .scripts.build.split(" ")
      // The types of other packages would have to be built first
      .filter((arg: string) => arg !== "--dts")
      .map((arg: string) => (arg === "dist" ? outdir : arg));

    execFileSync(command, args, { cwd: join(root, folder), stdio: "ignore" });

    return use(outdir);
  });

/** What callers see of the types of each package. */
function publicClasses(): Map<string, PublicClasses> {
  return withFolder(outdir => {
    const config = join(outdir, "tsconfig.json");
    const compilerOptions = {
      // As in tsconfig.build.json, but with the paths to the sources, so that nothing has to be built first
      stripInternal: true,
      typeRoots: [join(root, "../node_modules/@types")],
    };

    writeFileSync(
      config,
      JSON.stringify({ extends: join(root, "../tsconfig.json"), compilerOptions }),
    );
    execFileSync(
      "bun",
      [
        "build",
        ...published.map(folder => `${folder}/src/index.ts`),
        ...["--outdir", outdir, "--dts", "--target", "browser", "--packages", "external"],
        ...["--tsconfig-override", config],
      ],
      { cwd: root, stdio: "ignore" },
    );

    return new Map(published.map(folder => [folder, classesIn(join(outdir, folder, "src"))]));
  });
}

describe("published packages", () => {
  for (const folder of published) {
    const imports = importsOf(folder);
    const manifest = manifestOf(folder);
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

    it(`${folder} asks for exactly its own version of kradat if it uses what can change`, () => {
      const usesInternals = imports.some(({ from }) => from === "kradat/internal");

      // Others who write a plugin cannot use it either
      expect(usesInternals && folder.startsWith("plugin-")).toBe(false);
      expect(manifest.peerDependencies?.kradat).toBe(
        folder === "kradat" ? undefined : usesInternals ? "workspace:*" : "workspace:^",
      );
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
      const code = withBuild(folder, outdir =>
        // All of it can be in several files
        readdirSync(outdir)
          .filter(file => file.endsWith(".js"))
          .map(file => readFileSync(join(outdir, file), "utf8"))
          .join("\n"),
      );
      // The bundler names each file above its code
      const files = [...code.matchAll(/^\/\/ (\S+\.ts)$/gm)].map(([, file]) => file);

      expect(files.length).toBeGreaterThan(0);
      expect(files.filter(file => !file.startsWith("src/"))).toEqual([]);

      // The bundler puts "production" there by itself, and nobody would see errors in development
      const readsMode = (source: string) => source.includes("process.env.NODE_ENV");

      expect(readsMode(code)).toBe(
        files.some(file => readsMode(readFileSync(join(root, folder, file), "utf8"))),
      );
    });
  }

  // Bundlers leave out functions that an app does not use, but not methods
  it("have functions, and no classes with methods", () => {
    const found = publicClasses();
    const { classes } = found.get("kradat")!;

    // It would not see anything if the bundler wrote types in another way
    expect(classes.find(({ name }) => name === "Matrix")?.methods).toContain("Matrix.apply");
    expect(classes.map(({ name }) => name)).toContain("PdfField");
    expect(found.get("svg")?.classes.map(({ name }) => name)).toContain("Svg");

    for (const [folder, { classes, values }] of found) {
      const isBasic = (name: string) => folder === "kradat" && BASIC_VALUES.includes(name);

      expect(values.filter(name => !isBasic(name))).toEqual([]);
      expect(
        classes.filter(({ name }) => !isBasic(name)).flatMap(({ methods }) => methods),
      ).toEqual([]);
    }
    // It checks the types of all packages
  }, 60_000);
});

interface PublicClass {
  name: string;
  /** Such as `PdfPage.drawText` */
  methods: string[];
}

/** The classes that callers see, and the names of those that they can call `new` on */
interface PublicClasses {
  classes: PublicClass[];
  values: string[];
}

function classesIn(outdir: string): PublicClasses {
  const files = readdirSync(outdir, { recursive: true, encoding: "utf8" }).filter(file =>
    file.endsWith(".d.ts"),
  );
  const bodies = new Map<string, { above: string | undefined; body: string }>();

  for (const file of files) {
    const text = readFileSync(join(outdir, file), "utf8");

    for (const [, name, above, body] of text.matchAll(
      /^(?:export )?declare (?:abstract )?class (\w+)(?:<[^{]*?>)?(?: extends (\w+))?[^{]*\{(.*?)^\}/gms,
    )) {
      bodies.set(name, { above, body });
    }
  }

  const exported = readFileSync(join(outdir, "index.d.ts"), "utf8");
  const names = [...exported.matchAll(/^export (type )?\{(.*?)\}/gms)].flatMap(([, all, items]) =>
    items.split(",").map(item => {
      const [, type, name] = /^\s*(type )?(\w+)/.exec(item) ?? [];

      return { name, isType: Boolean(all ?? type) };
    }),
  );
  const classes = new Map<string, PublicClass>();
  const add = (name: string | undefined): void => {
    const found = name === undefined ? undefined : bodies.get(name);

    if (name === undefined || !found || classes.has(name)) {
      return;
    }

    // Members begin after four spaces, and private ones have no types
    const members = found.body
      .replace(/\/\*.*?\*\//gs, "")
      .matchAll(
        /^ {4}(?!private |get |set |constructor\()(?:(?:static|abstract|protected|readonly) )*(\[?[\w$.]+\]?)\??(?:<.*?>)?(?:\(|: (?:<.*?>)?\([^)]*\) =>)/gm,
      );

    classes.set(name, { name, methods: Array.from(members, ([, member]) => `${name}.${member}`) });
    // They have what is above them as well
    add(found.above);
  };

  names.forEach(({ name }) => add(name));

  return {
    classes: [...classes.values()],
    values: names.filter(({ name, isType }) => !isType && bodies.has(name)).map(({ name }) => name),
  };
}

/** What a bundler makes of the published code for an app, with the names that it has there */
function bundleFor(imports: string): string {
  // As it is published, the code is in few files. Bundlers know less about that than about the sources
  return withBuild("kradat", folder => {
    writeFileSync(join(folder, "app.js"), `export { ${imports} } from "./index.js";`);
    execFileSync("bun", ["build", "app.js", "--outdir", "out", "--target", "browser"], {
      cwd: folder,
      stdio: "ignore",
    });

    return readFileSync(join(folder, "out/app.js"), "utf8");
  });
}

describe("the core", () => {
  // As methods, these were in all apps, also in those that only write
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

  it("leaves the code for comments and form fields out of apps that only make documents", () => {
    const parts = ["class PdfField", "class Form", "function addComment", "function shapeOf"];
    const writing = bundleFor("addPage, createPdf, drawImage, drawTable, drawText, savePdf");
    const all = bundleFor("addLineAnnotation, addNote, addTextField, createPdf");

    expect(parts.filter(part => writing.includes(part))).toEqual([]);
    // They are still called that
    expect(parts.filter(part => !all.includes(part))).toEqual([]);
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
