/**
 * Makes whole programs of the examples in the guides, which leave out what is the same everywhere.
 *
 * "```ts try=page,logo" says that people can try an example on the site, and that it takes `pdf`, `page` and `logo` for
 * granted. "```ts try" is for one that takes nothing for granted. GitHub and npm do not show these words.
 */

import { tokensOf } from "../highlight.ts";

/** What examples can take for granted. The files are those of `files.ts` */
const SETUPS: Record<string, string> = {
  pdf: "const pdf = k.createPdf();",
  page: "const pdf = k.createPdf();\nconst page = k.addPage(pdf);",
  bill: 'const pdf = k.loadPdf(readFileSync("bill.pdf"));',
  billPage: 'const pdf = k.loadPdf(readFileSync("bill.pdf"));\nconst [page] = pdf.pages;',
  file: 'const file = readFileSync("bill.pdf");',
  otherFile: 'const otherFile = readFileSync("prices.pdf");',
  formFile: 'const formFile = readFileSync("form.pdf");',
  logo: 'const logo = readFileSync("logo.png");',
  font: 'const font = "Helvetica";',
  longText: 'const longText = "Please pay within 30 days. Thank you for your order. ".repeat(30);',
  manyRows:
    'const manyRows = Array.from({ length: 100 }, (_, i) => [`Item ${i + 1}`, i + 1, "9.00"]);',
};

/** How all examples import Kradat, as API-DESIGN.md says */
const ALL_OF_KRADAT = 'import * as k from "kradat";';

export interface Example {
  code: string;
  /** The names of `SETUPS` */
  setups: string[];
}

/** The examples of a text in Markdown, in their order. Those that people cannot try have no `setups`. */
export function examplesOf(
  markdown: string,
): Array<Example | { code: string; setups?: undefined }> {
  return [...markdown.matchAll(/^```ts(?: ([^\n]*))?\n(.*?)\n```$/gms)].map(([, words, code]) => {
    if (!words) {
      return { code };
    }

    const [, names = ""] = /^try(?:=([\w,]+))?$/.exec(words) ?? fail(`What does "${words}" mean?`);
    const setups = names.split(",").filter(Boolean);

    for (const name of setups) {
      if (!Object.hasOwn(SETUPS, name)) {
        fail(`No example can take "${name}" for granted`);
      }
    }

    return { code, setups };
  });
}

function fail(message: string): never {
  throw new Error(message);
}

/** The names that a code uses, and a few more, such as those of properties. */
function namesIn(code: string): Set<string> {
  const text = tokensOf(code)
    .map(({ kind, text }) => {
      if (kind === "string") {
        // Only what a template calculates
        return text.startsWith("`") ? [...text.matchAll(/\$\{([^}]*)\}/g)].join(" ") : " ";
      }

      return kind ? " " : text;
    })
    .join("");

  return new Set(text.match(/(?<![.\w$])[A-Za-z_$][\w$]*/g));
}

/** The names that a code has already, so that they cannot be imported once more. */
const ownNamesOf = (code: string): Set<string> =>
  new Set([
    ...[...code.matchAll(/\bimport\s*\{([^}]*)\}/g)].flatMap(([, names]) => names.split(/[\s,]+/)),
    ...[...code.matchAll(/\b(?:const|let|function|class|import\s*\*\s*as)\s+([\w$]+)/g)].map(
      ([, name]) => name,
    ),
  ]);

/** As `bun fmt` writes it. */
function importOf(names: string[], from: string): string {
  const line = `import { ${names.join(", ")} } from "${from}";`;

  return line.length <= 100
    ? line
    : `import {\n${names.map(name => `  ${name},\n`).join("")}} from "${from}";`;
}

export interface Program {
  /** The imports, and what the example takes for granted */
  before: string;
  /** Writes the file, if the example does not do it */
  after: string;
}

/**
 * What an example needs around it to be a whole program for Bun and Node.js.
 *
 * `code` can be different from that of the example, if somebody has changed it: then it can need other imports.
 * `packages` has the names that each package exports, and those of `node:fs`.
 */
export function programOf(
  { code: original, setups }: Example,
  packages: Record<string, readonly string[]>,
  code = original,
): Program {
  const setup = setups.map(name => SETUPS[name]).join("\n");
  const after = endOf(`${setup}\n${original}`);
  const all = `${setup}\n${code}\n${after}`;
  const own = ownNamesOf(all);
  const used = [...namesIn(all)].filter(name => !own.has(name));
  // Somebody who changes an example can also write the names alone
  const named = Object.entries(packages)
    .map(([from, names]) => ({ from, names: used.filter(name => names.includes(name)).sort() }))
    .filter(({ names }) => names.length > 0)
    .map(({ from, names }) => importOf(names, from));

  const imports = [...(used.includes("k") ? [ALL_OF_KRADAT] : []), ...named];

  return { before: [imports.join("\n"), setup].filter(Boolean).join("\n\n"), after };
}

/** The end of a program, which has to write something that people can look at. */
function endOf(code: string): string {
  const own = ownNamesOf(code);

  if (/\bwriteFileSync\(/.test(code)) {
    return "";
  }

  if (own.has("bytes")) {
    return 'writeFileSync("example.pdf", bytes);';
  }

  return own.has("pdf") ? 'writeFileSync("example.pdf", k.savePdf(pdf));' : "";
}

export const joinProgram = ({ before, after }: Program, code: string): string =>
  [before, code, after].filter(Boolean).join("\n\n");

/** Gives other places for the packages that a program imports, such as addresses. */
export function withImports(code: string, places: Record<string, string>): string {
  const tokens = tokensOf(code);
  /** The last one that is no space */
  let previous = "";

  return tokens
    .map(({ kind, text }) => {
      const isPlace = kind === "string" && /(?:^|\W)(?:from|import)$/.test(previous);
      const place = isPlace ? places[text.slice(1, -1)] : undefined;

      previous = text.trim() || previous;

      return place === undefined ? text : JSON.stringify(place);
    })
    .join("");
}
