/** Runs the examples that people can try on the site, as the whole programs that the site makes of them. */

import * as sign from "@kradat/sign";
import * as standards from "@kradat/standards";
import * as svg from "@kradat/svg";
import { describe, expect, it } from "bun:test";
import * as kradat from "kradat";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { makeFiles } from "../../../scripts/site/examples/files.ts";
import {
  examplesOf,
  joinProgram,
  programOf,
  withImports,
} from "../../../scripts/site/examples/program.ts";

const packages: Record<string, object> = {
  kradat,
  "@kradat/sign": sign,
  "@kradat/standards": standards,
  "@kradat/svg": svg,
};
const names = {
  ...Object.fromEntries(Object.entries(packages).map(([name, all]) => [name, Object.keys(all)])),
  "node:fs": ["readFileSync", "writeFileSync"],
};
const files = makeFiles();
const guides = [
  "README.md",
  ...readdirSync("docs")
    .filter(file => file.endsWith(".md"))
    .map(file => join("docs", file)),
];

/** Run a program with the files of the site, and give what it writes and logs. */
async function run(program: string) {
  const written = new Map<string, Uint8Array>();
  const logged: unknown[][] = [];
  const log = (...values: unknown[]) => void logged.push(values);
  const modules: Record<string, object> = {
    ...packages,
    "node:fs": {
      readFileSync: (name: string) => files[name] ?? readFileSync(name),
      writeFileSync: (name: string, data: Uint8Array) => written.set(name, data),
    },
  };
  // Functions cannot have imports. In a module, they come before everything else, wherever they are
  const imports: string[] = [];
  const rest = program.replace(
    /^import (?:\* as )?(\w+|\{[^}]*\}) from ("[^"]+");$/gm,
    (_, names: string, from: string) => {
      imports.push(`const ${names} = modules[${from}];`);

      return "";
    },
  );
  const body = [...imports, rest].join("\n");

  // The examples are ours, and are not files that could be imported
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  await new Function("modules", "console", `"use strict"; return (async () => { ${body} })()`)(
    modules,
    { log, warn: log },
  );

  return { written, logged };
}

for (const file of guides) {
  const examples = examplesOf(readFileSync(file, "utf8"));

  if (!examples.some(({ setups }) => setups)) {
    continue;
  }

  describe(file.replaceAll("\\", "/"), () => {
    for (const { code, setups } of examples) {
      if (!setups) {
        continue;
      }

      it(code.split("\n", 1)[0], async () => {
        const { written, logged } = await run(
          joinProgram(programOf({ code, setups }, names), code),
        );

        // Otherwise, people would press "Run" and see nothing
        expect(written.size + logged.length).toBeGreaterThan(0);

        for (const [name, data] of written) {
          if (name.endsWith(".pdf")) {
            // One of them has a password
            const pdf = kradat.loadPdf(data, { password: "to open it" });

            expect(pdf.pages.length).toBeGreaterThan(0);
          }
        }
      });
    }
  });
}

describe("programs of examples", () => {
  const example = { code: 'k.drawText(page, { text: "Hi", x: 1, y: 1 });', setups: ["page"] };

  it("import what they use, also after a change", () => {
    const { before, after } = programOf(example, names, "k.drawLine(page, line);");

    expect(before).toBe(
      'import * as k from "kradat";\nimport { writeFileSync } from "node:fs";\n\n' +
        "const pdf = k.createPdf();\nconst page = k.addPage(pdf);",
    );
    expect(after).toBe('writeFileSync("example.pdf", k.savePdf(pdf));');
  });

  it("import names too, if somebody writes them without the k", () => {
    expect(programOf({ code: "", setups: ["pdf"] }, names, "addPage(pdf);").before).toBe(
      'import * as k from "kradat";\nimport { addPage } from "kradat";\n' +
        'import { writeFileSync } from "node:fs";\n\nconst pdf = k.createPdf();',
    );
  });

  it("import nothing that is only in a text or a comment, or there already", () => {
    const whole = 'import * as k from "kradat";\nk.createPdf();';

    expect(programOf({ code: whole, setups: [] }, names).before).toBe("");

    const code = [
      'import { addPage } from "kradat";',
      "// drawLine()",
      'const redact = "drawText()" + `${drawPath} drawImage`;',
    ].join("\n");

    expect(programOf({ code, setups: [] }, names).before).toBe(
      'import { drawPath } from "kradat";',
    );
  });

  it("take packages from other places", () => {
    const code = 'import { a } from "kradat";\nconst text = \'import { b } from "kradat"\';\n';

    expect(withImports(code, { kradat: "/kradat.js" })).toBe(code.replace("kradat", "/kradat.js"));
  });

  it("have only words that are known", () => {
    expect(() => examplesOf("```ts try=pages\na\n```")).toThrow('"pages"');
    expect(() => examplesOf("```ts run\na\n```")).toThrow('"run"');
    expect(examplesOf("```ts\na\n```\n\n```ts try\nb\n```")).toEqual([
      { code: "a" },
      { code: "b", setups: [] },
    ]);
  });
});
