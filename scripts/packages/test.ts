/**
 * Makes the packages as they are published, installs them into an empty project, and uses them there
 * with Bun, Node.js and all browsers of this computer: `bun run test:packages`
 *
 * With names, such as `bun run test:packages Chrome Firefox`, only these browsers, and they have to be there.
 */

import {
  joinTables,
  makeFvar,
  makeGvar,
  makePng,
  makeTrueType,
  trueTypeTables,
} from "@kradat/test-utils";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { deflateSync } from "node:zlib";

import { findBrowsers, type Open } from "./browsers";
import { packages, tarballOf } from "./pack";

const root = join(import.meta.dir, "../..");
/** For browsers that hang */
const TIMEOUT = 60_000;
const NO_ANSWER = "No answer";
/** A page whose Content Security Policy forbids WebAssembly. The app needs it for its plugins, so this one does less */
const STRICT = "strict";
const STRICT_RESULT = "Paid, without WebAssembly";
/** Node.js does not know these characters, so it has a file for them that bundles for browsers do not have */
const ASIA = "\ub620\ubc29\uac01\ud558 \u57d7";

// Nothing of the repository is there, which could hide that something is missing
const project = await mkdtemp(join(tmpdir(), "kradat-"));
/** What the app gave in each place, or what went wrong */
const results = new Map<string, string>();

try {
  await makeProject();
  await run(["bun", "install"]);

  const [types, ...texts] = await Promise.all([
    run(["bun", "check"]).then(() => "", String),
    run(["bun", "main.js"]).catch(String),
    run(["node", "main.js"]).catch(String),
  ]);

  results.set("Bun", texts[0]).set("Node.js", texts[1]);
  await testBrowsers();
  report("Types", types);
  report("Names in Korean and from Hong Kong", texts[0].includes(ASIA) ? "" : "They are not there");

  for (const [name, result] of results) {
    const isRight = name.endsWith(`, ${STRICT}`)
      ? result === STRICT_RESULT
      : result === results.get("Bun") && result.startsWith("{");

    report(name, isRight ? "" : result);
  }
} finally {
  await removeProject();
}

/** Windows keeps the files of a browser for some seconds after it has stopped. */
async function removeProject(tries = 20): Promise<void> {
  try {
    await rm(project, { recursive: true, force: true });
  } catch (error) {
    if (tries === 0) {
      console.warn(`${project} is still there: ${String(error)}`);
    } else {
      await Bun.sleep(500);
      await removeProject(tries - 1);
    }
  }
}

function report(name: string, problem: string): void {
  console.log(problem ? `✗ ${name}\n${problem}\n` : `✓ ${name}`);
  process.exitCode = problem ? 1 : process.exitCode;
}

async function makeProject(): Promise<void> {
  const app = join(import.meta.dir, "app.js");
  const chars = new Set(await Bun.file(app).text());
  const font = makeTrueType([
    { width: 500 },
    ...Array.from(chars, char => ({ chars: char, width: /\p{M}/u.test(char) ? 0 : 500 })),
  ]);
  const image = { width: 1, height: 1, bits: 8, type: 0 };
  const files: Record<string, string | Uint8Array> = {
    "font.ttf": font,
    // An "A" that gets 100 wider up to the boldest look, without anything to see
    "variable.ttf": joinTables({
      ...trueTypeTables([{ width: 500 }, { chars: "A", width: 500 }]),
      fvar: makeFvar([{ tag: "wght", min: 400, usual: 400, max: 900 }]),
      gvar: makeGvar(1, [[], [{ peak: [1], x: [0, 100, 0, 0], y: [0, 0, 0, 0] }]]),
    }),
    "asia.pdf": makeAsia(),
    "logo.png": makePng({ ...image, data: deflateSync(Uint8Array.of(0, 128)) }),
    "package.json": JSON.stringify({
      type: "module",
      dependencies: Object.fromEntries(
        packages.map(item => [item.name, `file:${tarballOf(item).replaceAll("\\", "/")}`]),
      ),
    }),
    "tsconfig.json": JSON.stringify({
      include: ["app.js"],
      compilerOptions: {
        ...{ strict: true, checkJs: true, noEmit: true, skipLibCheck: false },
        // Apps can have this, which finds more in the types of packages as well
        exactOptionalPropertyTypes: true,
        ...{ target: "ES2023", lib: ["ES2023", "DOM"], module: "NodeNext", types: [] },
      },
    }),
    "main.js": `
      import { readFileSync } from "node:fs";
      import { run } from "./app.js";
      console.log(JSON.stringify(await run(async name => readFileSync(name))));`,
    // The plugins start theirs in another way, so only the compression of Kradat makes a `Module`
    "page.js": `
      let result;
      let modules = 0;
      const { Module } = WebAssembly;
      WebAssembly.Module = function (bytes) {
        modules++;
        return new Module(bytes);
      };
      try {
        const { run } = await import("./app.js");
        result = JSON.stringify(await run(async name => (await fetch("/" + name)).arrayBuffer()));
        if (modules !== 1) {
          throw new Error("Kradat has compiled its WebAssembly " + modules + " times");
        }
      } catch (error) {
        result = error + "\\n" + error.stack;
      }
      await fetch("/done" + location.search, { method: "POST", body: result });`,
    "strict.js": `
      import { addPage, createPdf, drawText, extractText, loadPdf, savePdf } from "kradat";
      let result;
      try {
        const pdf = createPdf();
        drawText(addPage(pdf), { text: "Paid", x: 40, y: 40 });
        result = extractText(loadPdf(savePdf(pdf)).pages[0]).text;
        new WebAssembly.Module(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0));
      } catch (error) {
        result += error instanceof WebAssembly.CompileError ? ", without WebAssembly" : "\\n" + error.stack;
      }
      await fetch("/done" + location.search, { method: "POST", body: result });`,
  };

  await Promise.all([
    cp(app, join(project, "app.js")),
    cp(join(root, "packages/kradat/fixtures/signatures/rsa.p12"), join(project, "rsa.p12")),
    cp(join(root, "packages/kradat/fixtures/woff2/outlines.woff2"), join(project, "font.woff2")),
    cp(join(root, "packages/plugin-webp/fixtures/lossy.webp"), join(project, "photo.webp")),
    ...Object.entries(files).map(([name, content]) => Bun.write(join(project, name), content)),
  ]);
}

/** A document whose fonts only say which encoding they have. */
function makeAsia(): string {
  const font = (encoding: string, ordering: string) =>
    `<</Type/Font/Subtype/Type0/BaseFont/A/Encoding/${encoding}/DescendantFonts[<</Type/Font/Subtype/CIDFontType0/BaseFont/A/DW 1000/CIDSystemInfo<</Registry(Adobe)/Ordering(${ordering})/Supplement 0>>>>]>>`;
  const content = "BT /K 20 Tf 40 700 Td <8c63b9e6b0a2c7cf20> Tj /H 20 Tf <96f5> Tj ET";

  return `%PDF-1.4
1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj
2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>> endobj
3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</K ${font("KSCms-UHC-H", "Korea1")}/H ${font("HKscs-B5-H", "CNS1")}>>>>>> endobj
4 0 obj <</Length ${content.length}>> stream
${content}
endstream endobj
trailer <</Root 1 0 R>>`;
}

/** Run a command in the project, and give what it says. */
async function run(command: string[]): Promise<string> {
  const { exited, stdout, stderr } = Bun.spawn(command, {
    cwd: project,
    // The cache of the computer can have an older package with the same version
    env: { ...process.env, BUN_INSTALL_CACHE_DIR: join(project, "cache") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [code, text, error] = await Promise.all([
    exited,
    new Response(stdout).text(),
    new Response(stderr).text(),
  ]);

  if (code !== 0) {
    throw new Error(`${command.join(" ")}\n${text}${error}`);
  }

  return text.trim();
}

/** With a bundler, and with the files as they are. */
async function testBrowsers(): Promise<void> {
  const installed = await findBrowsers();
  const names = process.argv.length > 2 ? process.argv.slice(2) : [...installed.keys()];
  const [bundle, strictBundle] = await Promise.all(
    ["page.js", "strict.js"].map(async file => {
      const { outputs } = await Bun.build({
        entrypoints: [join(project, file)],
        target: "browser",
        minify: true,
      });

      return (await outputs[0].text()).replaceAll("</script", "<\\/script");
    }),
  );

  // The file for Node.js would make all apps larger. It begins with this character
  report(
    "Bundle",
    /\u43f0|\\u43f0/i.test(bundle + strictBundle)
      ? "It has the characters that only Node.js needs"
      : "",
  );

  const imports = {
    ...Object.fromEntries(
      packages.flatMap(({ name, exports }) =>
        Object.entries(exports).flatMap(([path, target]) =>
          typeof target === "string"
            ? []
            : [[posix.join(name, path), posix.join("/node_modules", name, target.default)]],
        ),
      ),
    ),
    "thai-break/": "/node_modules/thai-break/",
  };
  const pages: Record<string, string> = {
    bundle: `<script type="module">${bundle}</script>`,
    modules: `
      <script type="importmap">${JSON.stringify({ imports })}</script>
      <script type="module" src="/page.js"></script>`,
    [STRICT]: `<script type="module">${strictBundle}</script>`,
  };
  const waiting = new Map<string, (result: string) => void>();

  const testBrowser = async (name: string, open?: Open) => {
    if (!open) {
      throw new Error("It is not on this computer");
    }

    const folder = join(project, `profile-${name}`);
    const keys = Object.keys(pages).map(page => `${name}, ${page}`);
    const answers = keys.map(key => {
      const { promise, resolve } = Promise.withResolvers<string>();

      waiting.set(key, resolve);

      return promise;
    });

    await mkdir(folder);

    const close = await open(`${server.url.href}?${name}`, folder);
    const timer = setTimeout(() => {
      for (const key of keys) {
        waiting.get(key)?.(NO_ANSWER);
      }
    }, TIMEOUT);
    const texts = await Promise.all(answers);

    clearTimeout(timer);

    const errors = await close();

    for (const [index, key] of keys.entries()) {
      results.set(key, texts[index] === NO_ANSWER ? `${NO_ANSWER}\n${errors}` : texts[index]);
    }
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const { pathname, search } = new URL(request.url);
      const name = decodeURIComponent(search.slice(1));
      const page = pages[pathname.slice(1)];

      if (pathname === "/done") {
        waiting.get(name)?.(await request.text());

        return new Response();
      }

      if (page || pathname === "/") {
        const frames = Object.keys(pages).map(
          page => `<iframe src="/${page}?${name}, ${page}"></iframe>`,
        );

        return new Response(`<!doctype html><meta charset="utf-8">${page ?? frames.join("")}`, {
          headers: {
            "content-type": "text/html",
            ...(page === pages[STRICT] && {
              "content-security-policy": "script-src 'unsafe-inline'",
            }),
          },
        });
      }

      const file = Bun.file(join(project, pathname));

      return (await file.exists()) ? new Response(file) : new Response("", { status: 404 });
    },
  });

  try {
    await Promise.all(
      names.map(name =>
        testBrowser(name, installed.get(name)).catch(error => results.set(name, String(error))),
      ),
    );
  } finally {
    await server.stop(true);
  }
}
