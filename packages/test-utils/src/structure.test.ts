/** Checks the rules for imports and for the API that AGENTS.md and API-DESIGN.md list. */

import { describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import {
  alternativesOf,
  type Declaration,
  type Parameter,
  readDeclarations,
  type Signature,
  Types,
} from "../../../scripts/site/declarations.ts";

/** Folders of `kradat`, lowest first. A folder may import from itself and from those before it. */
const LAYERS = [
  "syntax",
  "fonts",
  "plugins",
  "graphics",
  "svg",
  "text",
  "annotations",
  "forms",
  "document",
  "standards",
  "signatures",
  "index.ts",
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
      .map((arg: string) => (arg === "dist" ? outdir : arg.replaceAll("'", "")));

    execFileSync(command, args, { cwd: join(root, folder), stdio: "ignore" });

    return use(outdir);
  });

let known: Map<string, PublicTypes> | undefined;

/** The types of each package, as callers see them. It takes some seconds, so they are only made once. */
const publicTypes = (): Map<string, PublicTypes> =>
  (known ??= withFolder(outdir => {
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

    return new Map(
      published.map(folder => {
        const types = join(outdir, folder, "src");

        return [folder, { ...classesIn(types), ...declarationsIn(types) }];
      }),
    );
  }));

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

    // See "Which package it belongs to" in API-DESIGN.md
    it(`${folder} is a plugin, or has all the rest`, () => {
      expect(folder).toMatch(/^(?:kradat|plugin-.+)$/);
      expect(manifest.peerDependencies?.kradat).toBe(
        folder === "kradat" ? undefined : "workspace:^",
      );
    });

    it(`${folder} imports only its own files by path`, () => {
      const outside = imports.filter(
        ({ file, from }) =>
          from.startsWith(".") && slashes(join(dirname(file), from)).startsWith("../"),
      );

      expect(outside).toEqual([]);
    });

    // With the paths of tsconfig.json, another package had all of kradat in it. Its classes were not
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
    const found = publicTypes();
    const { classes } = found.get("kradat")!;

    // It would not see anything if the bundler wrote types in another way
    expect(classes.find(({ name }) => name === "Matrix")?.methods).toContain("Matrix.apply");
    expect(classes.map(({ name }) => name)).toContain("PdfField");
    expect(classes.map(({ name }) => name)).toContain("Svg");

    for (const [folder, { classes, values }] of found) {
      const isBasic = (name: string) => folder === "kradat" && BASIC_VALUES.includes(name);

      expect(values.filter(name => !isBasic(name))).toEqual([]);
      expect(
        classes.filter(({ name }) => !isBasic(name)).flatMap(({ methods }) => methods),
      ).toEqual([]);
    }
    // It checks the types of all packages
  }, 60_000);

  // See "Changing something" in API-DESIGN.md. With `pdf.objects.ref = …`, one could break all documents of an app
  it("have no properties that can be set", () => {
    for (const { exported } of publicTypes().values()) {
      expect(
        exported
          .filter(({ kind }) => kind === "class")
          .flatMap(({ name, members }) =>
            members.filter(({ canChange }) => canChange).map(member => `${name}.${member.name}`),
          ),
      ).toEqual([]);
    }
  }, 60_000);

  // `page.mediaBox.width = 100` looked right, and did nothing
  it("have no properties whose parts can be set, if that changes nothing", () => {
    for (const [folder, { declarations, exported }] of publicTypes()) {
      const types = new Types(exported, declarations);
      // Also with the kind of it, such as `PdfAnnotation<"Text">`
      const isClass = (type: string) => types.get(type.replace(/<[^]*>$/, ""))?.kind === "class";

      /** Bytes are the only copies for which TypeScript has no type that is read-only */
      const isFixed = (type: string): boolean =>
        alternativesOf(type).every(({ type: one }) => {
          if (/^(?:string|number|boolean|undefined|Date|Uint8Array\b.*|"[^"]*"|\d+)$/.test(one)) {
            return true;
          }

          // The last one is any text, for a type that suggests some of them
          if (/^(?:readonly |Readonly<|ReadonlyArray<|`|\(?string & )/.test(one) || isClass(one)) {
            return true;
          }

          const known = one.startsWith("{") ? undefined : types.get(one);

          return known?.kind === "type"
            ? isFixed(known.type)
            : types.membersOf(one)?.every(({ canChange }) => !canChange) === true;
        });

      if (folder === "kradat") {
        // It would not see anything if the types were read in another way
        expect(["Box", "Box | undefined", "string[]", "{ gray: number }"].some(isFixed)).toBe(
          false,
        );
        expect(["Color", "Quad", "Readonly<Box>", "FontMetrics", "PdfPage"].every(isFixed)).toBe(
          true,
        );
      }

      expect(
        exported
          .filter(({ kind, name }) => kind === "class" && !BASIC_VALUES.includes(name))
          .flatMap(({ name, members }) =>
            members
              .filter(({ type }) => type !== undefined && !isFixed(type))
              .map(member => `${name}.${member.name}: ${member.type}`),
          ),
      ).toEqual([]);
    }
  }, 60_000);

  // `check.isTrusted` and the pages of `addPagesFrom()` could be set. After version 1.0, that could not change anymore
  it("have results that say nothing else later", () => {
    const { declarations, exported } = publicTypes().get("kradat")!;
    const types = new Types(exported, declarations);
    /** What people also make themselves, and give to other functions */
    const given = ["Box", "PdfPlugin", "ShapedGlyph", "Signer", "TextRun"];
    const results = new Set<string>();

    const addResults = (type: string): void => {
      for (const { type: one } of alternativesOf(type.replace(/^Promise<(.*)>$/s, "$1"))) {
        const name = one.replace(/^readonly /, "").replace(/\[\]$/, "");

        if (["interface", "type"].includes(types.get(name)?.kind ?? "") && !results.has(name)) {
          results.add(name);
          types.membersOf(name)?.forEach(member => addResults(member.type ?? ""));
        }
      }
    };

    for (const { signature } of exported) {
      addResults(signature?.returns ?? "");
    }

    // It would not see anything if the types were read in another way, or only the outer ones
    expect(["AddedPages", "Renamed", "TimestampCheck"].filter(name => !results.has(name))).toEqual(
      [],
    );
    // It looked at the `Filter` of fonts instead of the one that `decodeStream()` returns, which could be set
    expect([...results].filter(name => types.ambiguous.has(name))).toEqual([]);
    expect(
      [...results]
        .filter(name => !given.includes(name))
        .flatMap(name =>
          (types.membersOf(name) ?? [])
            .filter(({ canChange, type }) => canChange || /^(?!readonly ).*\[\]$/.test(type ?? ""))
            .map(member => `${name}.${member.name}`),
        ),
    ).toEqual([]);
  }, 60_000);

  // What only Kradat needs was there as well, such as `rebase()`, and could never change after version 1.0
  it("have only those objects of a file that the documentation tells about", () => {
    const { exported } = publicTypes().get("kradat")!;
    const store = exported.find(({ name }) => name === "ObjectStore")!;
    const [row] = /^\| `pdf\.objects` .*$/m.exec(
      readFileSync(join(root, "../docs/api.md"), "utf8"),
    )!;
    const told = [...row.matchAll(/`(\w+)(?:\(\))?`/g)].map(([, name]) => name);

    expect(told).toContain("add");
    expect(store.members.map(({ name }) => name).toSorted()).toEqual(told.toSorted());

    // The object that a reference belongs to was there, and `new PdfRef()`, which made a second one for an object
    const ref = exported.find(({ name }) => name === "PdfRef")!;

    expect(ref.members.map(({ name }) => name).toSorted()).toEqual(["num", "toString", "value"]);
  }, 60_000);

  // See "Parameters and options" in API-DESIGN.md
  it("have functions that take what they need first, and options last", () => {
    const all = [...publicTypes().values()];
    const everything = all.flatMap(({ declarations }) => declarations);
    const functions = all.flatMap(({ functions }) => functions);
    const types = new Types(
      all.flatMap(({ exported }) => exported),
      everything,
    );
    const wrong = (signature: string) =>
      problemsOf(readDeclarations(`declare function f${signature}: void;`)[0].signature!, types);

    // It would not see anything if the bundler wrote types in another way
    expect(functions.map(({ name }) => name)).toContain("drawGroup");
    expect(functions.length).toBeGreaterThan(80);
    expect(wrong("(canvas: Canvas, text: PlacedText, options?: DrawTextOptions)")).toEqual([]);
    expect(wrong("(canvas: Canvas, options: DrawGroupOptions, draw: () => void)")).toEqual([]);
    expect(
      wrong("(pdf: PdfDocument, name: string, data: Uint8Array, options?: AddAttachmentOptions)"),
    ).toHaveLength(1);
    expect(wrong("(pdf: PdfDocument, maxSize?: number)")).toHaveLength(1);
    expect(wrong("(pdf: PdfDocument, options: AddPageOptions)")).toHaveLength(1);
    expect(wrong("(page: PdfPage, note: { x: number; tag?: Tag; })")).toHaveLength(1);
    expect(wrong("(page: PdfPage, options?: { x: number; })")).toHaveLength(2);

    expect(
      all.flatMap(({ declarations, exported, functions }) => {
        // Files can have different types with the same name
        const own = new Types(exported, [...declarations, ...everything]);

        return functions.flatMap(({ name, signature }) =>
          problemsOf(signature, own).map(problem => `${name}(): ${problem}`),
        );
      }),
    ).toEqual([]);
  }, 60_000);

  // See "Names" in API-DESIGN.md. `readWoff2()` gave another font file, and `readP12()` something that signs
  it("have functions with a verb that says what they give", () => {
    const all = [...publicTypes().values()];
    const functions = all.flatMap(({ functions }) => functions);
    const types = new Types(
      all.flatMap(({ exported }) => exported),
      all.flatMap(({ declarations }) => declarations),
    );
    const isWrong = (name: string, returns: string) => !hasRightVerb(name, returns, types);

    expect(isWrong("parseFont", "Uint8Array<ArrayBuffer>")).toBe(true);
    expect(isWrong("parseKey", "Promise<Signer>")).toBe(true);
    expect(isWrong("parseKeys", "readonly Signer[] | undefined")).toBe(true);
    expect(isWrong("parseNames", "Record<string, string>")).toBe(false);
    expect(isWrong("readNames", "Record<string, string>")).toBe(true);
    expect(isWrong("loadFont", "Uint8Array<ArrayBuffer>")).toBe(true);
    expect(isWrong("loadKey", "Promise<Signer>")).toBe(false);
    expect(isWrong("decompressFont", "Font")).toBe(true);
    expect(isWrong("createFont", "Uint8Array<ArrayBuffer>")).toBe(true);
    expect(isWrong("addTimestamp", "Promise<Uint8Array<ArrayBuffer>>")).toBe(true);
    expect(isWrong("addMetadata", "void")).toBe(true);
    expect(isWrong("removeFile", "boolean")).toBe(true);
    expect(isWrong("removeFile", "void")).toBe(false);

    expect(
      functions
        .filter(({ name, signature }) => isWrong(name, signature.returns))
        .map(({ name, signature }) => `${name}(): ${signature.returns}`),
    ).toEqual([]);
  }, 60_000);

  // See "Names" in API-DESIGN.md. `getButton()` gave a `PdfPushButton`
  it("have functions with get that are called as what they give", () => {
    const wrong = [...publicTypes().values()].flatMap(({ functions }) =>
      functions.flatMap(({ name, signature: { returns } }) => {
        const [, kind] = /^Pdf(\w+)/.exec(returns) ?? [];

        return kind && name.startsWith("get") && ![`get${kind}`, `get${kind}s`].includes(name)
          ? [`${name}(): ${returns}`]
          : [];
      }),
    );

    expect(wrong).toEqual([]);
  }, 60_000);

  // See "Names" in API-DESIGN.md. It was `getTextIn()`, and `readFormValues()` for what `fillForm()` changes
  it("have functions with get for what others change", () => {
    const names = [...publicTypes().values()].flatMap(({ functions }) =>
      functions.map(({ name }) => name),
    );
    const changed = names.flatMap(
      name => /^(?:add|update|set|remove|fill)([A-Z].*)/.exec(name)?.[1] ?? [],
    );
    const isChanged = (name: string) => changed.some(thing => name.startsWith(`get${thing}`));

    expect(isChanged("getFormValues")).toBe(true);
    expect(isChanged("getTextIn")).toBe(false);
    expect(names.filter(name => /^get[A-Z]/.test(name) && !isChanged(name))).toEqual([
      "getStandardFont",
    ]);
  }, 60_000);

  // See "Names" in API-DESIGN.md
  it("have functions with load and parse that take a file", () => {
    const functions = [...publicTypes().values()].flatMap(({ functions }) => functions);
    const wrong = functions.filter(
      ({ name, signature }) =>
        /^(?:load|parse)[A-Z]/.test(name) && !signature.parameters[0]?.type.includes("Uint8Array"),
    );

    expect(wrong.map(({ name }) => name)).toEqual([]);
  }, 60_000);
});

/** Whether a function gives what its verb promises. Other verbs than these say nothing about it. */
function hasRightVerb(name: string, returns: string, types: Types): boolean {
  const [, inPromise = returns] = /^Promise<([^]*)>$/.exec(returns) ?? [];
  const given = alternativesOf(inPromise).map(({ type }) => type.replace(/^readonly |\[\]$/g, ""));
  const isFile = given.some(type => /^Uint8Array\b/.test(type));
  const canDoSomething = given.some(type =>
    (types.membersOf(type) ?? []).some(({ type, signature }) => signature ?? type?.includes("=>")),
  );

  switch (/^[a-z]+/.exec(name)?.[0]) {
    // In JavaScript, that opens a file
    case "read":
      return false;
    case "parse":
      return !isFile && !canDoSomething;
    case "load":
    case "create":
      return !isFile;
    case "decompress":
      return isFile;
    case "add":
      return !isFile && inPromise !== "void";
    case "remove":
      return inPromise === "void";
    default:
      return true;
  }
}

interface PublicFunction {
  name: string;
  signature: Signature;
}

interface PublicTypes extends PublicClasses {
  /** All types and functions, also those that callers do not see by their names */
  declarations: Declaration[];
  /** Those of them that callers see */
  exported: Declaration[];
  functions: PublicFunction[];
}

/** The files with types, and in which of them each exported name is. Another file can have the same name */
function homesIn(outdir: string): { files: string[]; homes: Map<string, string> } {
  const files = readdirSync(outdir, { recursive: true, encoding: "utf8" })
    .map(slashes)
    .filter(file => file.endsWith(".d.ts"))
    // Linux gives them in any order, and of two types with the same name, only the first one counts
    .sort();
  const index = readFileSync(join(outdir, "index.d.ts"), "utf8");
  const homes = new Map(
    [...index.matchAll(/^export (?:type )?\{([^}]*)\} from "\.\/([^"]+?)(?:\.js)?"/gm)].flatMap(
      ([, names, from]) =>
        names.split(",").map(name => [name.replace("type ", "").trim(), `${from}.d.ts`] as const),
    ),
  );

  return { files, homes };
}

function declarationsIn(
  outdir: string,
): Pick<PublicTypes, "declarations" | "exported" | "functions"> {
  const { files, homes } = homesIn(outdir);
  const declarations = files.flatMap(file =>
    readDeclarations(readFileSync(join(outdir, file), "utf8")).map(item => ({ ...item, file })),
  );
  const exported = declarations.filter(
    ({ name, file }) => (homes.get(name) ?? "index.d.ts") === file,
  );
  const functions = exported.flatMap(({ name, signature }): PublicFunction[] =>
    signature ? [{ name, signature }] : [],
  );

  return { declarations, exported, functions };
}

/** What is not as API-DESIGN.md says about the parameters of a function. */
function problemsOf({ parameters }: Signature, types: Types): string[] {
  // Such as what `drawGroup()` draws, which would hide options behind it
  const hasCallback = parameters.at(-1)?.type.includes("=>") === true;
  const values = hasCallback ? parameters.slice(0, -1) : parameters;
  const isOptions = ({ type }: Parameter) => /Options$/.test(type);
  const membersOf = ({ type }: Parameter) =>
    // Something else with a name, such as a tag, is one thing that is given as it is
    (types.membersOf(type) ?? []).filter(member => member.type !== "never");
  const problems = values.length > 3 ? ["has more than three parameters"] : [];

  for (const [i, value] of values.entries()) {
    const { name, isOptional } = value;
    const [needed, others] = [true, false].map(isNeeded =>
      membersOf(value).filter(member => member.isOptional !== isNeeded),
    );

    if (isOptional && !isOptions(value)) {
      problems.push(`"${name}" can be left out, so it belongs into options`);
    }

    if (isOptions(value) && !isOptional && !hasCallback) {
      problems.push(`"${name}" has to be possible to leave out`);
    }

    if (
      isOptions(value) || isOptional ? needed.length > 0 : needed.length > 0 && others.length > 0
    ) {
      problems.push(
        `"${name}" has what is needed (${needed.map(member => member.name).join(", ")}) with options`,
      );
    }

    if (isOptions(value) && i < values.length - 1) {
      problems.push(`"${name}" is not the last one`);
    }
  }

  return problems;
}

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
  const { files, homes } = homesIn(outdir);
  const bodies = new Map<string, { above: string | undefined; body: string }>();

  for (const file of files) {
    const text = readFileSync(join(outdir, file), "utf8");

    for (const [, name, above, body] of text.matchAll(
      /^(?:export )?declare (?:abstract )?class (\w+)(?:<[^{]*?>)?(?: extends (\w+))?[^{]*\{(.*?)^\}/gms,
    )) {
      // Something else that is exported can have the name of a class that is not
      if ((homes.get(name) ?? file) === file) {
        bodies.set(name, { above, body });
      }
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

/** The files of `kradat` of which a bundler puts something into an app with these names */
function filesFor(imports: string): string[] {
  return withFolder(folder => {
    // Without package.json, bundlers know as little about each file as about the published code
    cpSync(join(root, "kradat/src"), join(folder, "src"), { recursive: true });
    writeFileSync(join(folder, "app.ts"), `export { ${imports} } from "./src/index";`);

    const code = execFileSync(
      "bun",
      ["build", "app.ts", "--target", "browser", "--minify-syntax", "--minify-identifiers"],
      { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );

    // The bundler names each file above its code
    return [...code.matchAll(/^\/\/ (\S+\.ts)$/gm)].map(([, file]) => file);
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

    const reading = bundleFor("loadPdf, extractImages, extractText");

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

  // Bundlers keep a constant like `new Set("a b".split(" "))`, because the call could do something else as well. The
  // published code is one file, so `sideEffects` in package.json does not help. Without a mark, as in
  // `/* @__PURE__ */ (() => new Set("a b".split(" ")))()`, each app got 4 KB of what it does not use
  it("leaves large parts out of apps that do not need them", () => {
    const parts = ["fonts/variable", "fonts/woff2", "signatures", "standards", "svg"];
    const partsOf = (imports: string) => {
      const files = filesFor(imports);

      expect(files).toContain("src/syntax/values.ts");

      return parts.filter(part => files.some(file => file.startsWith(`src/${part}/`)));
    };

    expect(
      partsOf(
        "addPage, addSignatureField, createPdf, drawText, loadFont, loadPdf, extractText, savePdf",
      ),
    ).toEqual([]);
    expect(partsOf("extractStaticFont")).toEqual(["fonts/variable"]);
    expect(partsOf("decompressWoff2")).toEqual(["fonts/woff2"]);
    expect(partsOf("checkSignatures, sign")).toEqual(["signatures"]);
    expect(partsOf("setTargetStandards")).toEqual(["standards"]);
    expect(partsOf("drawSvg")).toEqual(["svg"]);
  }, 60_000);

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
