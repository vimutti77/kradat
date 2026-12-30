/**
 * Measures how long Kradat and other libraries take: `bun run bench [part of a name...]`
 *
 * --lib Kradat,pdf-lib      Only these libraries. Defaults to all of them
 * --on Bun,Node.js,Chrome   Where to measure. Defaults to Bun and Node.js. Browsers have to be installed
 * --against <commit>        Only Kradat, and how much it differs from Kradat in that commit
 */

import { mkdir, rm, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

import { findBrowsers, type Open } from "../../../scripts/packages/browsers";
import manifest from "../package.json";
import { codeSizeOf } from "./code-size";
import { useFastCores } from "./fast-cores";
import { makeSharedFiles } from "./files";
import { LIBRARIES } from "./libraries";
import type { Files } from "./libraries/tasks";
import type { Result } from "./measure";

/** For each case, what each version of the code takes */
type Results = Record<string, Result[]>;

const { values: options, positionals: parts } = parseArgs({
  allowPositionals: true,
  options: {
    lib: { type: "string" },
    on: { type: "string", default: "Bun,Node.js" },
    against: { type: "string" },
  },
});

const root = join(import.meta.dir, "../../..");
const folder = join(root, "output/bench");
/** For browsers that hang */
const TIMEOUT = 300_000;
/** The same code differs by less than this from itself, see the readme */
const NOTABLE = 0.1;

const browsers = await findBrowsers();
const places = choose(options.on, ["Bun", "Node.js", ...browsers.keys()]);
const libraries = options.against
  ? choose(options.lib ?? "Kradat", ["Kradat"])
  : choose(options.lib ?? Object.keys(LIBRARIES).join(), Object.keys(LIBRARIES));

const names = await chooseCases();

await prepare();

const cores = useFastCores();

if (cores) {
  console.error(`On the ${cores.fast} fast ones of ${cores.all} processors`);
}

/** For each library, what it takes in each place */
const results: Record<string, Record<string, Results>> = {};

// One after the other, because they would slow each other down
for (const place of places) {
  for (const library of libraries) {
    console.error(`Measuring ${library} in ${place}`);
    (results[library] ??= {})[place] = await measureIn(place, library);
  }
}

if (libraries.length === 1) {
  reportOne(results[libraries[0]]);
} else {
  await reportAll();
}

/** Finds names in a list, in upper or lower case. */
function choose(wanted: string, names: string[]): string[] {
  return wanted.split(",").map(part => {
    const name = names.find(name => name.toLowerCase() === part.trim().toLowerCase());

    if (!name) {
      throw new Error(`There is no ${part.trim()} here, only ${names.join(", ")}`);
    }

    return name;
  });
}

async function chooseCases(): Promise<string[]> {
  const loaded = await Promise.all(libraries.map(name => LIBRARIES[name]()));
  const all = loaded.flatMap(({ tasks }) => Object.keys(tasks({} as Files)));
  const names = [...new Set(all)].filter(
    name =>
      (parts.length === 0 || parts.some(part => name.toLowerCase().includes(part.toLowerCase()))) &&
      // What only one of several can do is no comparison
      (libraries.length === 1 || all.indexOf(name) !== all.lastIndexOf(name)),
  );

  if (names.length === 0) {
    throw new Error(`No case has ${parts.join(" or ")} in its name`);
  }

  return names;
}

async function prepare(): Promise<void> {
  const others = Object.entries(manifest.devDependencies)
    .filter(([, version]) => !version.startsWith("workspace:"))
    .map(([name]) => name);
  const entries = ["measure.ts", "libraries/index.ts"].map(file => join(import.meta.dir, file));

  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  await Promise.all([
    build(entries, join(folder, "browser")),
    // As apps on a server have them: from node_modules, and with the code that they have for Node.js
    build(entries, join(folder, "server"), {
      target: "node",
      external: others.flatMap(name => [name, `${name}/*`]),
    }),
    symlink(join(import.meta.dir, "../node_modules"), join(folder, "node_modules"), "junction"),
    Bun.write(join(folder, "package.json"), JSON.stringify({ type: "module" })),
    ...Object.entries(await makeSharedFiles()).map(([name, bytes]) =>
      Bun.write(join(folder, name), bytes),
    ),
    options.against && buildOld(options.against),
  ]);
}

/** Kradat as it was in a commit, with its dependencies of that time but the cases of today. */
async function buildOld(commit: string): Promise<void> {
  const old = join(folder, "old");
  const source = join(old, "source");
  const target = join(source, "packages/benchmark/src/libraries");

  await mkdir(source, { recursive: true });
  await run(["git", "archive", "--output", join(old, "source.tar"), commit], root);
  await new Bun.Archive(await Bun.file(join(old, "source.tar")).bytes()).extract(source);
  await run(["bun", "install", "--frozen-lockfile", "--ignore-scripts"], source);

  for (const file of ["kradat.ts", "tasks.ts"]) {
    await Bun.write(join(target, file), Bun.file(join(import.meta.dir, "libraries", file)));
  }

  // The tsconfig.json of that commit says where its packages are
  await build([join(target, "kradat.ts")], old);
}

/** The times of one library in all places, and how much more or less they are than those of the old code. */
function reportOne(results: Record<string, Results>): void {
  const width = Math.max(...names.map(name => name.length)) + 2;
  const cellOf = ([now, old]: Result[]): string => {
    const change = old ? now.time / old.time - 1 : 0;
    const percent = `${change > 0 ? "+" : ""}${Math.round(change * 100)} %`;

    return format(now.time).padStart(10) + (Math.abs(change) < NOTABLE ? "" : percent).padStart(8);
  };

  console.log(
    "Milliseconds".padEnd(width) + places.map(place => place.padStart(10).padEnd(18)).join(""),
  );

  for (const name of names) {
    console.log(name.padEnd(width) + places.map(place => cellOf(results[place][name])).join(""));
  }
}

/** Tables of what several libraries take, for the readme. */
async function reportAll(): Promise<void> {
  for (const place of places) {
    console.log(tableOf(`${place}, in milliseconds`, place, ({ time }) => format(time)));
  }

  // The files are the same everywhere
  console.log(tableOf("Files, in KB", places[0], ({ size }) => size && format(size / 1000)));

  const sizes = await Promise.all(libraries.map(codeSizeOf));

  console.log(
    toTable("Code for browsers, in KB", [
      ["All of it", ...sizes.map(({ all }) => format(all / 1000))],
      ["Compressed with gzip", ...sizes.map(({ compressed }) => format(compressed / 1000))],
      ["With all functions", ...sizes.map(({ everything }) => format(everything / 1000))],
    ]),
  );
}

function tableOf(
  title: string,
  place: string,
  cellOf: (result: Result) => string | number | undefined,
): string {
  const rows = names
    .map(name => [
      name,
      ...libraries.map(library => {
        const result = results[library][place][name]?.[0];

        return String((result && cellOf(result)) ?? "–");
      }),
    ])
    .filter(row => row.slice(1).some(cell => cell !== "–"));

  return toTable(title, rows);
}

function toTable(title: string, rows: string[][]): string {
  const lines = [[title, ...libraries], ["---", ...libraries.map(() => "--:")], ...rows];

  return `${lines.map(cells => `| ${cells.join(" | ")} |`).join("\n")}\n`;
}

function format(value: number): string {
  return value.toFixed(value < 10 ? 2 : value < 100 ? 1 : 0);
}

async function build(
  entrypoints: string[],
  outdir: string,
  options: Partial<Bun.BuildConfig> = {},
): Promise<void> {
  const { success, logs } = await Bun.build({
    entrypoints,
    root: dirname(entrypoints[0]),
    outdir,
    target: "browser",
    splitting: true,
    // As an app in production has it
    define: { "process.env.NODE_ENV": '"production"' },
    ...options,
  } as Bun.BuildConfig);

  if (!success) {
    throw new AggregateError(logs, `${entrypoints.join(" and ")} cannot be built`);
  }
}

async function run(command: string[], cwd: string): Promise<string> {
  const { exited, stdout, stderr } = Bun.spawn(command, {
    cwd,
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [code, output, errors] = await Promise.all([
    exited,
    new Response(stdout).text(),
    new Response(stderr).text(),
  ]);

  if (code !== 0) {
    throw new Error(`${command.join(" ")} stopped with the code ${code}\n${errors}`);
  }

  return output;
}

async function measureIn(place: string, library: string): Promise<Results> {
  const open = browsers.get(place);
  const code = `./${open ? "browser" : "server"}`;
  // JavaScript that works everywhere, with a `read` that does not
  const measuring = `
    const { measureCases } = await import("${code}/measure.js");
    const { LIBRARIES, casesOf, openFiles } = await import("${code}/libraries/index.js");
    const files = await openFiles(read);
    const versions = [casesOf(await LIBRARIES["${library}"](), files)];
    ${options.against ? `versions.push(casesOf((await import("./old/kradat.js")).kradat, files));` : ""}
    const results = await measureCases(versions, ${JSON.stringify(names)});`;

  if (open) {
    return measureInBrowser(place, open, measuring);
  }

  await Bun.write(
    join(folder, "main.js"),
    `import { readFile, writeFile } from "node:fs/promises";
     const read = async name => new Uint8Array(await readFile(name)).buffer;
     ${measuring}
     await writeFile("results.json", JSON.stringify(results));`,
  );
  await run([place === "Bun" ? "bun" : "node", "main.js"], folder);

  return (await Bun.file(join(folder, "results.json")).json()) as Results;
}

async function measureInBrowser(name: string, open: Open, measuring: string): Promise<Results> {
  const { promise, resolve, reject } = Promise.withResolvers<Results>();
  const page = `<!doctype html><meta charset="utf-8"><script type="module">
    const read = async name => (await fetch("/" + name)).arrayBuffer();
    const answer = result => fetch("/done", { method: "POST", body: JSON.stringify(result) });
    try {
      ${measuring}
      await answer({ results });
    } catch (error) {
      await answer({ error: error + "\\n" + error.stack });
    }
  </script>`;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const { pathname } = new URL(request.url);

      if (pathname === "/done") {
        const { results, error } = (await request.json()) as { results?: Results; error?: string };

        if (results) {
          resolve(results);
        } else {
          reject(new Error(`${name}: ${error}`));
        }

        return new Response();
      }

      if (pathname === "/") {
        return new Response(page, { headers: { "content-type": "text/html" } });
      }

      const file = Bun.file(join(folder, pathname));

      return (await file.exists()) ? new Response(file) : new Response("", { status: 404 });
    },
  });
  const timer = setTimeout(() => reject(new Error(`${name} does not answer`)), TIMEOUT);
  const profile = join(folder, `profile-${name}`);

  await mkdir(profile, { recursive: true });

  const close = await open(server.url.href, profile);

  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    await close();
    await server.stop(true);
  }
}
