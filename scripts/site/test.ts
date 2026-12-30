/**
 * Presses "Run" on every example of the built site, in all browsers of this computer: `bun run test:site`
 *
 * With names, such as `bun run test:site Chrome Firefox`, only these browsers, and they have to be there. What the
 * examples do is tested without browsers, in `packages/test-utils/src/examples.test.ts`.
 */

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { findBrowsers } from "../packages/browsers.ts";

const site = join(import.meta.dir, "../../output/site");
/** For browsers that hang */
const TIMEOUT = 60_000;

const pages: string[] = [];

for (const file of new Bun.Glob("**/*.html").scanSync({ cwd: site, absolute: true })) {
  if ((await Bun.file(file).text()).includes('<div class="example"')) {
    pages.push(`/${relative(site, file).replaceAll("\\", "/")}`);
  }
}

if (pages.length === 0) {
  throw new Error('No examples found. Make the site first, with "bun run site"');
}

/** Runs in the browser. Gives what went wrong, and how many examples there were. */
async function tryAll(pages: string[]): Promise<{ count: number; problems: string[] }> {
  const problems: string[] = [];
  let count = 0;

  const until = async (isDone: () => boolean, what: string, seconds = 20): Promise<void> => {
    const end = Date.now() + seconds * 1000;

    while (!isDone()) {
      if (Date.now() > end) {
        throw new Error(`${what} takes too long`);
      }

      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };

  const openPage = async (address: string): Promise<Element[]> => {
    const frame = document.createElement("iframe");

    frame.src = address;
    document.body.append(frame);
    await until(
      () => frame.contentDocument?.querySelector(".tools") !== null && frame.contentWindow !== null,
      address,
    );

    return [...frame.contentDocument!.querySelectorAll(".example")];
  };

  const partsOf = (example: Element) => {
    const result = example.nextElementSibling!;
    const textOf = (name: string) => result.querySelector(name)!.textContent;

    return {
      input: example.querySelector("textarea")!,
      run: example.querySelector<HTMLButtonElement>(".tools button")!,
      status: () => textOf(".status"),
      problem: () => result.querySelector(".problem")?.textContent,
      isShown: () => !result.querySelector<HTMLElement>(".view")!.hidden,
      files: () => textOf(".files"),
      log: () => textOf(".log"),
    };
  };

  const change = (input: HTMLTextAreaElement, code: string) => {
    input.value = code;
    input.dispatchEvent(new Event("input"));
  };

  const check = (isRight: boolean | undefined, what: string) => {
    if (!isRight) {
      problems.push(what);
    }
  };

  /**
   * The text that people change lies on the colored one. The lines of the colored one were once higher, so that people
   * saw their cursor and what they selected in another line.
   */
  const checkLayers = (example: Element, name: string) => {
    const input = example.querySelector("textarea")!;
    const colored = example.querySelector<HTMLElement>(".editor pre")!;

    // Only as large as their text
    input.style.cssText = "padding: 0; width: 0; min-width: 0; height: 0";
    colored.style.cssText = "padding: 0; width: max-content; align-self: start";

    const { width, height } = colored.getBoundingClientRect();
    const sizes = `${input.scrollWidth} × ${input.scrollHeight} and ${width} × ${height}`;
    // Browsers round the size of the input
    const isSame =
      Math.abs(input.scrollWidth - width) < 2 && Math.abs(input.scrollHeight - height) < 2;

    input.style.cssText = "";
    colored.style.cssText = "";
    check(isSame, `${name}: the text and its colors have different sizes, ${sizes}`);
  };

  /** One after the other, as people do it */
  const runPage = async (address: string) => {
    for (const example of await openPage(address)) {
      const { input, run, status, problem, files, log } = partsOf(example);
      const name = `${address}: ${input.value.split("\n", 1)[0]}`;

      checkLayers(example, name);
      count++;
      run.click();
      await until(() => status() === "" || problem() !== undefined, name);
      check(problem() === undefined, `${name}: ${problem()}`);
      check(files() !== "" || log() !== "", `${name}: nothing to see`);
    }
  };

  /** Mistakes, and programs that do not end */
  const changeExample = async () => {
    const examples = await openPage(pages.find(page => page.includes("drawing"))!);
    const [example] = examples;
    const { input, problem, files, log } = partsOf(example);

    change(input, 'k.drawEllipse(page, { x: 90, y: 90, radius: 9 });\nconsole.log("round", [1]);');
    await until(() => log() === "round [1]", "A change");
    check(files().includes("example.pdf"), "There is no file after a change");

    change(input, 'console.log("<img src=x>");');
    await until(() => log() === "<img src=x>", "HTML in a text");
    check(!example.querySelector("img"), "What somebody writes becomes HTML");

    change(input, "const a = 1;\nnothing();");
    await until(() => problem() !== undefined, "A mistake");
    check(problem()?.includes("in line 2 of the example"), `A mistake says: ${problem()}`);
    check(files().includes("example.pdf"), "The last file is gone after a mistake");

    change(input, "const a = ;");
    await until(() => problem()?.startsWith("SyntaxError") === true, "A mistake in the language");

    change(input, "for (;;);");
    await until(() => partsOf(example).status() === "Running …", "A program without an end");
    change(input, 'console.log("again");');
    await until(() => log() === "again", "A change of a program without an end");

    change(input, "for (;;);");
    await until(() => problem()?.startsWith("Stopped") === true, "Stopping a program");

    // The invoice, which is a whole program. Kradat adds no end to it that writes a PDF file
    const whole = partsOf(examples[examples.length - 1]);

    whole.run.click();
    await until(() => whole.files().includes("invoice.pdf"), "The invoice");
    change(whole.input, 'import { writeFileSync } from "node:fs";\nwriteFileSync("a.txt", "a");');
    await until(() => whole.files().includes("a.txt"), "Another file");
    check(!whole.isShown(), "The PDF file of an older program is still there");
  };

  await Promise.all(
    [...pages.map(runPage), changeExample()].map(work =>
      work.catch(error => problems.push(String(error))),
    ),
  );

  return { count, problems };
}

const waiting = new Map<string, (result: string) => void>();

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const { pathname, search } = new URL(request.url);

    if (pathname === "/test") {
      const script = `(${String(tryAll)})(${JSON.stringify(pages)}).then(
        result => JSON.stringify(result), error => JSON.stringify({ count: 0, problems: [String(error)] }),
      ).then(body => fetch("/done" + location.search, { method: "POST", body }));`;

      return new Response(
        `<!doctype html><meta charset="utf-8"><body><script type="module">${script}</script>`,
        { headers: { "content-type": "text/html" } },
      );
    }

    if (pathname === "/done") {
      waiting.get(decodeURIComponent(search.slice(1)))?.(await request.text());

      return new Response();
    }

    const file = Bun.file(join(site, decodeURIComponent(pathname)));

    return (await file.exists()) ? new Response(file) : new Response("", { status: 404 });
  },
});

async function testBrowser(name: string): Promise<string> {
  const open = installed.get(name);

  if (!open) {
    return "It is not on this computer";
  }

  const folder = join(profiles, name);
  const { promise, resolve } = Promise.withResolvers<string>();

  waiting.set(name, resolve);
  await mkdir(folder);

  const stop = await open(`${server.url.href}test?${name}`, folder);
  const timer = setTimeout(() => resolve(""), TIMEOUT);
  const answer = await promise;

  clearTimeout(timer);

  const errors = await stop();

  if (!answer) {
    return `No answer\n${errors}`;
  }

  const { count, problems } = JSON.parse(answer) as { count: number; problems: string[] };

  return problems.length > 0 ? problems.join("\n") : count > 0 ? "" : "There were no examples";
}

/** Windows keeps the files of a browser for some seconds after it has stopped. */
async function removeProfiles(tries = 20): Promise<void> {
  try {
    await rm(profiles, { recursive: true, force: true });
  } catch (error) {
    if (tries === 0) {
      console.warn(`${profiles} is still there: ${String(error)}`);
    } else {
      await Bun.sleep(500);
      await removeProfiles(tries - 1);
    }
  }
}

const profiles = await mkdtemp(join(tmpdir(), "kradat-site-"));
const installed = await findBrowsers();
const names = process.argv.length > 2 ? process.argv.slice(2) : [...installed.keys()];

try {
  await Promise.all(
    names.map(async name => {
      const problem = await testBrowser(name).catch(String);

      console.log(problem ? `✗ ${name}\n${problem}\n` : `✓ ${name}`);
      process.exitCode = problem ? 1 : process.exitCode;
    }),
  );
} finally {
  await server.stop(true);
  await removeProfiles();
}
