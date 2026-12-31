/**
 * Makes web pages of the documentation: `bun run site`
 *
 * They go into the folder "output/site", which `.github/workflows/site.yml` puts on GitHub Pages. A link to
 * something that does not exist is an error, and so is something public that no comment explains.
 */

import { $ } from "bun";
import { cp, mkdir, rm } from "node:fs/promises";
import { join, posix } from "node:path";

import { iconOf } from "./buttons.ts";
import { makeFiles } from "./examples/files.ts";
import { examplesOf } from "./examples/program.ts";
import { pdfjs, resultOf } from "./examples/results.ts";
import { highlight } from "./highlight.ts";
import { Reference, referencePages } from "./reference.ts";
import { sectionsOf } from "./sections.ts";
import { shareImage, size as shareSize } from "./share.ts";
import { wrongWordsOf } from "./writing.ts";

const root = join(import.meta.dir, "../..");
const output = join(root, "output/site");
const repository = "https://github.com/vimutti77/kradat";
const address = "https://vimutti77.github.io/kradat/";
/** Shows Google Search Console whose site this is. It asks again from time to time, so this has to stay */
const googleVerification = "rC9L2yR_fUfjYTUsq5chgiNgrnkox_0vEJX313D1TLY";

interface Page {
  /** The file in the repository. Pages that are made from the code have none, but are called as if they had */
  source: string;
  /** The file on the site. The front page has none, because its address ends with the folder */
  path: string;
  /** In the list of pages */
  name: string;
  /** The part of the list of pages that it is in. People can close these parts */
  group?: string;
  /** For search engines, in the words that people search for. The heading of the page is shorter */
  title: string;
  description: string;
}

/** The part of the list is a folder in the address as well. A page with the same name is the start of it. */
const doc = (
  group: string | undefined,
  id: string,
  name: string,
  title: string,
  description: string,
): Page => ({
  source: `docs/${id}.md`,
  path: (group ? `${group.toLowerCase()}/${id}.html` : `${id}.html`).replace(
    /^(\w+)\/\1\.html$/,
    "$1/",
  ),
  name,
  group,
  title: `${title} – Kradat`,
  description,
});

const pages: Page[] = [
  {
    source: "README.md",
    path: "",
    name: "Overview",
    title: "Kradat – PDF library for TypeScript, in Bun, Node.js and browsers",
    description:
      "Read, edit, create, fill in, sign and protect PDF documents with TypeScript. The same code runs in Bun, Node.js and browsers, without dependencies.",
  },
  doc(
    undefined,
    "get-started",
    "Get started",
    "Make your first PDF file with Bun, Node.js or a browser",
    "Install Kradat, make a PDF file with a few lines of code, and change it, step by step.",
  ),
  doc(
    "Guides",
    "documents",
    "Documents and pages",
    "Open, merge, split and protect PDF files in TypeScript",
    "How to open, save, merge and split PDF files, protect them with a password, and add bookmarks and attachments, in Bun, Node.js and browsers.",
  ),
  doc(
    "Guides",
    "drawing",
    "Drawing",
    "Create PDF files in TypeScript, with text, fonts and images",
    "How to create a PDF file, or draw on one: text in many languages, fonts, images, shapes, watermarks, and an invoice with a table.",
  ),
  doc(
    "Guides",
    "reading-text",
    "Reading text",
    "Extract and find text in PDF files with TypeScript",
    "How to extract the text and the images of a PDF file, and find words with their positions on the page, in Bun, Node.js and browsers.",
  ),
  doc(
    "Guides",
    "annotations",
    "Links and comments",
    "Add links, highlights and comments to PDF files in TypeScript",
    "How to add links, highlights, notes and stamps to a PDF file, and how to read, change, remove and flatten them.",
  ),
  doc(
    "Guides",
    "forms",
    "Forms",
    "Fill in, create and flatten PDF forms in TypeScript",
    "How to fill in a PDF form with code, read its fields, add fields and buttons, and flatten them, in Bun, Node.js and browsers.",
  ),
  doc(
    "Guides",
    "accessibility",
    "Tags for screen readers",
    "Make accessible PDF files with tags in TypeScript",
    "How to make a PDF file that screen readers can read: tags for headings, lists, tables and links, alternative text for pictures, reading order, and a check for PDF/UA.",
  ),
  doc(
    "Guides",
    "signatures",
    "Signatures",
    "Sign PDF files and check their signatures in TypeScript",
    "How to sign a PDF file with a certificate from a P12 file, a cloud service or a card, add a timestamp, and check who signed a file.",
  ),
  doc(
    "Guides",
    "pdf-a",
    "PDF/A",
    "Make PDF/A documents and Factur-X invoices in TypeScript",
    "How to make a PDF/A file for archives with code, attach the XML of an invoice such as Factur-X, ZUGFeRD or the e-Tax invoice of Thailand, and convert existing files.",
  ),
  doc(
    "Guides",
    "performance",
    "Performance",
    "Make PDF files faster and smaller in TypeScript",
    "How to make Kradat faster and PDF files smaller: images, stamps, merging, saving, Web Workers, and WebAssembly with a Content Security Policy.",
  ),
  doc(
    "API",
    "api",
    "At a glance",
    "API",
    "Everything that Kradat has, on one page: documents, pages, drawing, text, forms, fonts, images, signatures and plugins.",
  ),
  ...referencePages.map(({ id, name, title, description }) => ({
    source: `api/${id}.md`,
    path: `api/${id}.html`,
    name,
    group: "API",
    title: `${title} – Kradat`,
    description,
  })),
  doc(
    undefined,
    "roadmap",
    "Roadmap",
    "Roadmap",
    "What Kradat can do already, and what comes next.",
  ),
];

/**
 * GitHub Pages shows it for all addresses that do not exist, also for those in folders. So its links need to know where
 * the site is.
 */
const missing: Page = {
  source: "404.md",
  path: "404.html",
  name: "Page not found",
  title: "Page not found – Kradat",
  description: "There is no page with this address.",
};

/** Addresses that were on the web before, and where they lead to now. */
const moved = new Map([
  ["reference/api.html", "api/"],
  ["reference/roadmap.html", "roadmap.html"],
]);

const pageOf = new Map(pages.map(page => [page.source, page]));
const problems: string[] = [];

for (const file of new Bun.Glob("docs/*.md").scanSync(root)) {
  const source = file.replaceAll("\\", "/");

  if (!pageOf.has(source)) {
    problems.push(`${source} needs a title and a description in scripts/site/build.ts`);
  }
}

// Files of an older build would be read as well
for (const dist of new Bun.Glob("packages/*/dist").scanSync({ cwd: root, onlyFiles: false })) {
  await rm(join(root, dist), { recursive: true, force: true });
}

await $`bun run build`.cwd(root).quiet();

const reference = await Reference.read();

async function htmlOf(source: string): Promise<string> {
  const page = referencePages.find(({ id }) => source === `api/${id}.md`);

  if (page) {
    return reference.render(page);
  }

  const markdown = await Bun.file(join(root, source)).text();
  const html = await withExamples(
    source,
    markdown,
    Bun.markdown.html(markdown, { headings: true }),
  );

  if (source !== "docs/api.md") {
    return html;
  }

  return html.replace(
    /<h[23] id="([^"]+)">|<tr>([^]*?)<\/tr>/g,
    (part, id?: string, row?: string) => {
      inputsOf = id === undefined ? inputsOf : INPUTS[id];

      return row === undefined ? part : `<tr>${withDetails(row, inputsOf)}</tr>`;
    },
  );
}

/** The tables of docs/api.md that are about the inner names of a function or a type, by their headings */
const INPUTS: Record<string, string | undefined> = {
  "options-for-text": "drawText",
  "options-for-tables": "drawTable",
  "cells-of-a-table": "TableCell",
};
let inputsOf: string | undefined;

/**
 * Lets the names in a row of docs/api.md lead to their details: a function, a property, and the options that a function
 * has. What the code does not have is a problem, and so is a property that can be changed without the sign for it.
 *
 * @param owner What the first column has the inner names of, if it is about these
 */
function withDetails(row: string, owner: string | undefined): string {
  const [first, ...others] = row.split(/(?<=<\/td>)/);
  const [, subject = ""] = /^\s*<td><code>([^<]+)<\/code>/.exec(first) ?? [];
  const call = /^\w+\(/.test(subject) ? unescape(subject) : undefined;
  const linkedTo = (link: string | undefined, code: string): string =>
    link ? `<a href="../api/${link}">${code}</a>` : code;

  const start = first.replace(
    /<code>([^<]+)<\/code>( ✎)?/g,
    (all: string, name: string, sign: string | undefined) => {
      const code = `<code>${name}</code>`;

      if (owner) {
        const link = reference.linkForInput(owner, name);

        if (!link) {
          problems.push(`docs/api.md has the option ${name} of ${owner}, but the code does not`);
        }

        return linkedTo(link, code);
      }

      const path = unescape(name);
      const changer = reference.linkForChange(path);

      if (Boolean(changer) !== Boolean(sign)) {
        problems.push(
          `docs/api.md says that ${path} can${sign ? "" : "not"} be changed, but the code does not`,
        );
      }

      return (
        linkedTo(reference.linkFor(path), code) + (changer ? ` ${linkedTo(changer, "✎")}` : "")
      );
    },
  );

  return [
    start,
    ...others.map(cell => {
      // "Options: `password`, …" names only what the function has. Other names can be about anything
      const [, options = ""] = /\bOptions?: ([^]*?)(?:\. |<\/td>)/.exec(cell) ?? [];

      return call
        ? cell.replace(
            /(<a [^]*?<\/a>)|(except )?<code>(\w+)<\/code>/g,
            (code: string, link: string | undefined, not: string | undefined, name: string) => {
              const details = link || not ? undefined : reference.linkForInput(call, name);

              if (!link && !not && !details && options.includes(code)) {
                problems.push(
                  `docs/api.md has the option ${name} for ${call}, but the code does not`,
                );
              }

              return linkedTo(details, code);
            },
          )
        : cell;
    }),
  ].join("");
}

/** What the examples show from the start, for the comments that `withExamples()` leaves */
const results = new Map<string, string>();
/** The pictures of the results */
const pictures = new Map<string, Uint8Array>();

/** Marks the examples that people can try, for `examples/client.ts`. */
async function withExamples(source: string, markdown: string, html: string): Promise<string> {
  const examples = examplesOf(markdown);
  const { path } = pageOf.get(source)!;
  // The picture behind an example is there for GitHub, and shows its result as well
  const codes =
    /(<pre><code class="language-ts">[^]*?<\/pre>)(?:\s*(?:<p>)?<img [^>]*alt="([^"]*)"[^>]*>(?:<\/p>)?)?/g;
  const parts: string[] = [];
  let index = 0;
  let end = 0;

  for (const match of html.matchAll(codes)) {
    const [all, code, description] = match;
    const example = examples[index++];

    if (!example?.setups) {
      continue;
    }

    const comment = `<!--result of ${source} ${index}-->`;
    const result = await resultOf(example, description && unescape(description), name =>
      linkTo(`examples/${name}`, { path }),
    );

    results.set(comment, result.html);
    result.files.forEach((content, name) => pictures.set(name, content));
    parts.push(
      html.slice(end, match.index),
      `<div class="example" data-setups="${example.setups.join(",")}">${comment}${code}</div>`,
    );
    end = match.index + all.length;
  }

  if (index !== examples.length) {
    problems.push(
      `${source} has ${index} examples as a web page, but ${examples.length} as a file`,
    );
  }

  return [...parts, html.slice(end)].join("");
}

const contents = new Map(
  await Promise.all(
    pages.map(async ({ source }) => {
      const html = await htmlOf(source);
      const ids = new Set([...html.matchAll(/<\w+ id="([^"]+)"/g)].map(([, id]) => id));

      return [source, { html, ids }] as const;
    }),
  ),
);

contents.set(missing.source, {
  html: `<h1>Page not found</h1>
<p>There is no page with this address. Look for it in the menu or with the search, or begin with the
<a href="README.md">overview</a>.</p>`,
  ids: new Set(),
});

problems.push(...reference.problems);

// `docs.test.ts` checks the other pages
for (const page of referencePages) {
  // Comments are between two tags here, and examples can say what they want
  const text = reference
    .render(page)
    .replace(/<pre[^]*?<\/pre>/g, "")
    .replace(/<[^>]+>/g, " ");

  problems.push(
    ...wrongWordsOf(text).map(
      word => `A comment on the page ${page.id} says "${word}". AGENTS.md has a better word`,
    ),
  );
}

/** The address of a file of the site, as seen from a page. That way, the site works in every folder. */
function linkTo(path: string, { path: from }: Pick<Page, "path">): string {
  return (from.includes("/") ? "../" : "") + path || "./";
}

/** The file behind an address of the site, as a link in the repository. The readmes lead to the site. */
function withoutAddress(link: string, source: string): string {
  const [path, id] = link.slice(address.length).split("#", 2);
  const page = pages.find(page => page.path === path);

  if (!page) {
    problems.push(`${source} has a link to ${link}, but the site has no such page`);
    return link;
  }

  return posix.relative(posix.dirname(source), page.source) + (id ? `#${id}` : "");
}

/** Where a link of the repository leads to on the site. */
async function resolveLink(link: string, from: Pick<Page, "source" | "path">): Promise<string> {
  const { source } = from;

  if (link.startsWith(address)) {
    link = withoutAddress(link, source);
  }

  if (/^https?:/.test(link)) {
    return link;
  }

  const [path, id] = link.split("#", 2);
  const target = path ? posix.join(posix.dirname(source), path) : source;
  const page = pageOf.get(target);

  if (!page && !(await Bun.file(join(root, target)).exists())) {
    problems.push(`${source} has a link to ${link}, which does not exist`);
  } else if (page && id && !contents.get(target)?.ids.has(id)) {
    problems.push(`${source} has a link to ${link}, but there is no such heading`);
  }

  if (target.startsWith("docs/images/")) {
    return linkTo(target.slice("docs/".length), from);
  }

  const hash = id ? `#${id}` : "";

  if (!page) {
    return `${repository}/blob/main/${target}${hash}`;
  }

  return path ? `${linkTo(page.path, from)}${hash}` : hash;
}

function unescape(html: string): string {
  return html
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
}

async function contentOf(page: Page): Promise<string> {
  const html = contents
    .get(page.source)!
    .html.replace(
      /(<code class="language-ts">)([^]*?)(<\/code>)/g,
      (_, start: string, code: string, end: string) => start + highlight(unescape(code)) + end,
    )
    // The badges of the readme. The top of each page has these links already, and nothing comes from other sites
    .replace(/<p>(?:<a [^>]*><img [^>]*><\/a>\s*)+<\/p>\n/, "")
    // Wide tables scroll on their own, and not the whole page
    .replaceAll("<table>", '<div class="table"><table>')
    .replaceAll("</table>", "</table></div>");

  const linked = await new HTMLRewriter()
    .on("a[href]", {
      async element(link) {
        link.setAttribute("href", await resolveLink(link.getAttribute("href")!, page));
      },
    })
    .on("img[src]", {
      async element(image) {
        image.setAttribute("src", await resolveLink(image.getAttribute("src")!, page));
      },
    })
    .transform(new Response(html))
    .text();

  return linked.replace(/<!--result of [^>]*-->/g, comment => results.get(comment)!);
}

interface Heading {
  level: number;
  link: string;
}

/** The parts of a page and their parts. */
function headingsOf({ source }: Page): Heading[] {
  const headings = [
    ...contents.get(source)!.html.matchAll(/<h([23]) id="([^"]+)"><a [^>]*>(.*?)<\/a><\/h\1>/g),
  ].map(([, level, id, title]) => ({
    level: Number(level),
    id,
    // The name of a function is enough, without what it takes
    title: title.replace(/^(<code>[^(]+\().*(\)<\/code>)$/, "$1$2"),
  }));

  return (
    headings
      // A function that can be called in two ways has two headings
      .filter(({ title }, i) => title !== headings[i - 1]?.title)
      .map(({ level, id, title }) => ({ level, link: `<a href="#${id}">${title}</a>` }))
  );
}

/** Where there is little room, the menu and the contents lie on the page. People can also touch the page beside them. */
const closeButton = (id: string): string =>
  `<button type="button" class="close" popovertarget="${id}" popovertargetaction="hide" title="Close" aria-label="Close">${iconOf("cross")}</button>`;

/** What is on a page, beside it. `page.ts` marks there where somebody is. */
function contentsOf(page: Page): string {
  const headings = headingsOf(page);

  if (headings.length < 2) {
    return "";
  }

  const items = headings.map(
    ({ level, link }) => `<li${level === 3 ? ' class="part"' : ""}>${link}</li>`,
  );

  return `<nav class="contents" id="page-contents" aria-label="On this page" popover>
${closeButton("page-contents")}
<p>On this page</p>
<ul>
${items.join("\n")}
</ul>
</nav>`;
}

/** The list of pages, with the parts of the one that is open. */
function navigationOf(page: Page): string {
  const itemOf = (other: Page): string => {
    const link = `<a href="${linkTo(other.path, page)}"${other === page ? ' aria-current="page"' : ""}>${other.name}</a>`;

    if (other !== page || !page.path) {
      return `<li>${link}</li>`;
    }

    // Where there is no room for `contentsOf()`
    const parts = headingsOf(page)
      .filter(({ level }) => level === 2)
      .map(({ link }) => `<li>${link}</li>`);

    return `<li>${link}<ul>${parts.join("")}</ul></li>`;
  };

  const parts: Array<{ group?: string; items: string[] }> = [];

  for (const other of pages) {
    // Pages without a part can be in front of the parts, and behind them
    if (parts.length === 0 || parts[parts.length - 1].group !== other.group) {
      parts.push({ group: other.group, items: [] });
    }

    parts[parts.length - 1].items.push(itemOf(other));
  }

  return parts
    .map(({ group, items }) => {
      const list = `<ul>\n${items.join("\n")}\n</ul>`;

      return group ? `<details open>\n<summary>${group}</summary>\n${list}\n</details>` : list;
    })
    .join("\n");
}

/** The pages before and after this one, in the order of the menu. */
function neighborsOf(page: Page): string {
  const index = pages.indexOf(page);

  if (index < 0) {
    return "";
  }

  const linkOf = (other: Page | undefined, rel: "prev" | "next"): string => {
    if (!other) {
      return "";
    }

    // Guides and parts of the API have the same names
    const name =
      other.group && other.group !== page.group ? `${other.group} › ${other.name}` : other.name;
    const label = rel === "prev" ? `${iconOf("previous")}Previous` : `Next${iconOf("next")}`;

    return `<a rel="${rel}" href="${linkTo(other.path, page)}"><span>${label}</span>${name}</a>`;
  };

  return `<nav class="neighbors" aria-label="Previous and next page">
${linkOf(pages[index - 1], "prev")}
${linkOf(pages[index + 1], "next")}
</nav>`;
}

/** Keeps the parts of the list closed that somebody has closed, also on the next page. */
const rememberClosed = `<script>
for (const group of document.querySelectorAll(".menu details")) {
  const summary = group.querySelector("summary");
  const key = "kradat closed " + summary.textContent;

  group.open = !localStorage.getItem(key);
  // This comes before the change
  summary.addEventListener("click", () =>
    group.open ? localStorage.setItem(key, "yes") : localStorage.removeItem(key),
  );
}
</script>`;

/**
 * Makes files for browsers. Gives them, and the name of the file for each source. A new content has a new name, so that
 * browsers take no older one.
 */
async function bundle(entrypoints: string[], define: Record<string, string>) {
  const { outputs, metafile } = await Bun.build({
    entrypoints,
    define,
    ...{ target: "browser", splitting: true, minify: true, metafile: true },
    naming: { entry: "[name]-[hash].[ext]" },
  });
  const files = await Promise.all(
    outputs.map(
      async output =>
        [posix.basename(output.path.replaceAll("\\", "/")), await output.text()] as const,
    ),
  );
  const names = new Map(
    Object.entries(metafile!.outputs).flatMap(([path, { entryPoint }]) =>
      entryPoint ? [[join(process.cwd(), entryPoint), posix.basename(path)]] : [],
    ),
  );

  return { files, names };
}

/** The examples that people can try: the packages, what runs them, and the files that they open. */
async function buildExamples(): Promise<{
  files: Map<string, Uint8Array | string>;
  client: string;
}> {
  const folder = join(import.meta.dir, "examples");
  const files = new Map<string, Uint8Array | string>([...Object.entries(makeFiles()), ...pictures]);
  const sources = new Map<string, string>();

  /** PDF.js needs these only if somebody runs an example */
  const addPdfjs = async (): Promise<{ worker: string; fonts: string }> => {
    const worker = await Bun.file(join(pdfjs, "legacy/build/pdf.worker.min.mjs")).text();
    const name = `pdfjs-${Bun.hash(worker).toString(36)}.js`;

    files.set(name, worker);

    for (const font of new Bun.Glob("*").scanSync(join(pdfjs, "standard_fonts"))) {
      files.set(`fonts/${font}`, await Bun.file(join(pdfjs, "standard_fonts", font)).bytes());
    }

    return { worker: name, fonts: "fonts/" };
  };

  for (const manifest of new Bun.Glob("packages/*/package.json").scanSync(root)) {
    const { name, version } = await Bun.file(join(root, manifest)).json();

    if (version) {
      sources.set(name, join(root, manifest, "../src/index.ts"));
    }
  }

  sources.set("node:fs", join(folder, "fs.ts"));

  const worker = join(folder, "worker.ts");
  const client = join(folder, "client.ts");
  const { files: programs, names } = await bundle([...sources.values(), worker], {
    // Mistakes are errors here, and not only warnings
    "process.env.NODE_ENV": '"development"',
  });
  const packages = Object.fromEntries(
    await Promise.all(
      [...sources].map(async ([name, source]) => [
        name,
        { file: names.get(source), names: Object.keys(await import(source)) },
      ]),
    ),
  );
  const clients = await bundle([client], {
    PACKAGES: JSON.stringify(packages),
    WORKER: JSON.stringify(names.get(worker)),
    PDFJS: JSON.stringify(await addPdfjs()),
  });

  for (const [name, content] of [...programs, ...clients.files]) {
    files.set(name, content);
  }

  // The packages contain data of others, who want to be named. The fonts have their own files
  const notices = [...new Bun.Glob("packages/*/NOTICE").scanSync(root)].sort();
  const texts = [
    ...["LICENSE.md", ...notices].map(file => join(root, file)),
    join(pdfjs, "LICENSE"),
  ].map(file => Bun.file(file).text());

  files.set("LICENSE.txt", (await Promise.all(texts)).join("\n\n"));

  return { files, client: clients.names.get(client)! };
}

const examples = await buildExamples();

/** What all pages can do, with the texts that people can search. */
async function buildPageScript(): Promise<{
  files: Array<readonly [string, string]>;
  name: string;
}> {
  const script = join(import.meta.dir, "page.ts");
  const sections = JSON.stringify(
    pages.flatMap(({ source, path, name, group }) =>
      sectionsOf(contents.get(source)!.html, { path, page: group ? `${group} › ${name}` : name }),
    ),
  );
  const list = `search-${Bun.hash(sections).toString(36)}.json`;
  const { files, names } = await bundle([script], { SECTIONS: JSON.stringify(list) });

  return { files: [...files, [list, sections]], name: names.get(script)! };
}

const pageScript = await buildPageScript();

/**
 * From GitHub: https://github.com/primer/octicons. It has to stay as it is, in black or white:
 * https://brand.github.com/foundations/logo
 *
 * npm gives its logo only to those who ask, so the link to it has a word:
 * https://docs.npmjs.com/policies/logos-and-usage
 */
const githubLogo = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M10.226 17.284c-2.965-.36-5.054-2.493-5.054-5.256 0-1.123.404-2.336 1.078-3.144-.292-.741-.247-2.314.09-2.965.898-.112 2.111.36 2.83 1.01.853-.269 1.752-.404 2.853-.404 1.1 0 1.999.135 2.807.382.696-.629 1.932-1.1 2.83-.988.315.606.36 2.179.067 2.942.72.854 1.101 2 1.101 3.167 0 2.763-2.089 4.852-5.098 5.234.763.494 1.28 1.572 1.28 2.807v2.336c0 .674.561 1.056 1.235.786 4.066-1.55 7.255-5.615 7.255-10.646C23.5 6.188 18.334 1 11.978 1 5.62 1 .5 6.188.5 12.545c0 4.986 3.167 9.12 7.435 10.669.606.225 1.19-.18 1.19-.786V20.63a2.9 2.9 0 0 1-1.078.224c-1.483 0-2.359-.808-2.987-2.313-.247-.607-.517-.966-1.034-1.033-.27-.023-.359-.135-.359-.27 0-.27.45-.471.898-.471.652 0 1.213.404 1.797 1.235.45.651.921.943 1.483.943.561 0 .92-.202 1.437-.719.382-.381.674-.718.944-.943"/></svg>`;

/** The pictures for links to the pages, with their names on the site. */
const shareImages = new Map(
  await Promise.all(
    pages.map(async page => {
      const image = await shareImage({
        title: page.title.replace(/^Kradat – | – Kradat$/, ""),
        description: page.description,
      });

      // Others keep it for long, so a new one needs a new name
      return [page, { name: `share/${Bun.hash(image).toString(36)}.png`, image }] as const;
    }),
  ),
);

/** What search engines and social networks want to know. */
function metaOf(page: Page): string {
  const title = Bun.escapeHTML(page.title);
  const description = Bun.escapeHTML(page.description);
  const share = shareImages.get(page);

  if (!share) {
    return `<base href="${new URL(address).pathname}">
<meta name="robots" content="noindex">`;
  }

  return `<meta name="description" content="${description}">
<link rel="canonical" href="${address}${page.path}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Kradat">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${address}${page.path}">
<meta property="og:image" content="${address}${share.name}">
<meta property="og:image:width" content="${shareSize.width * 2}">
<meta property="og:image:height" content="${shareSize.height * 2}">
<meta property="og:image:alt" content="${title}">
<meta name="twitter:card" content="summary_large_image">
<meta name="google-site-verification" content="${googleVerification}">`;
}

async function render(page: Page): Promise<string> {
  const pageContents = contentsOf(page);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${Bun.escapeHTML(page.title)}</title>
${metaOf(page)}
<meta name="color-scheme" content="light dark">
<link rel="icon" href="${linkTo("icon.svg", page)}">
<link rel="stylesheet" href="${linkTo("style.css", page)}">
<script type="module" src="${linkTo(pageScript.name, page)}"></script>${
    contents.get(page.source)!.html.includes('<div class="example"')
      ? `\n<script type="module" src="${linkTo(`examples/${examples.client}`, page)}"></script>`
      : ""
  }
</head>
<body>
<header>
<a class="home" href="${linkTo("", page)}"><img src="${linkTo("icon.svg", page)}" width="24" height="24" alt="">Kradat</a>
<button type="button" class="open" popovertarget="site-menu">${iconOf("menu")}Menu</button>${
    pageContents &&
    `\n<button type="button" class="open" popovertarget="page-contents">${iconOf("contents")}On this page</button>`
  }
<button type="button" class="search" aria-label="Search">${iconOf("search")}<span>Search</span><kbd></kbd></button>
<a href="https://www.npmjs.com/package/kradat">npm</a>
<a class="github" href="${repository}" title="GitHub" aria-label="GitHub">${githubLogo}</a>
</header>
<div class="page">
<nav class="menu" id="site-menu" aria-label="Pages" popover>
${closeButton("site-menu")}
${navigationOf(page)}
</nav>
${rememberClosed}
<main>
${await contentOf(page)}
${neighborsOf(page)}
</main>
${pageContents}
</div>
</body>
</html>
`;
}

const files = await Promise.all(
  [...pages, missing].map(async page => ({
    name: page.path.replace(/(^|\/)$/, "$1index.html"),
    html: await render(page),
  })),
);

// These are not on the site, but on npm, and lead to the site
for (const file of new Bun.Glob("packages/*/README.md").scanSync(root)) {
  const html = Bun.markdown.html(await Bun.file(join(root, file)).text());

  for (const [, link] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    await resolveLink(link, { source: file.replaceAll("\\", "/"), path: "" });
  }
}

if (problems.length > 0) {
  throw new Error(problems.join("\n"));
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(join(root, "docs/images"), join(output, "images"), { recursive: true });
await Promise.all(
  ["style.css", "icon.svg"].map(name => cp(join(import.meta.dir, name), join(output, name))),
);
await Promise.all(files.map(({ name, html }) => Bun.write(join(output, name), html)));
await Promise.all([
  ...[...examples.files].map(([name, content]) =>
    Bun.write(join(output, "examples", name), content),
  ),
  ...[...shareImages.values()].map(({ name, image }) => Bun.write(join(output, name), image)),
  ...pageScript.files.map(([name, content]) => Bun.write(join(output, name), content)),
]);
// GitHub Pages cannot do this in another way. Search engines take it as well
await Promise.all(
  [...moved].map(([from, to]) =>
    Bun.write(
      join(output, from),
      `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Kradat</title>
<link rel="canonical" href="${address}${to}">
<meta http-equiv="refresh" content="0; url=../${to}">
</head>
<body><a href="../${to}">This page has moved</a></body>
</html>
`,
    ),
  ),
);
await Bun.write(
  join(output, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map(({ path }) => `<url><loc>${address}${path}</loc></url>`).join("\n")}
</urlset>
`,
);

console.log(`output/site  ${files.length} pages`);
