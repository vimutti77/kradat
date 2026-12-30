/** Runs the examples without a browser: for what the site shows from the start, and for the tests. */

import * as kradat from "kradat";

import { makeFiles } from "./files.ts";
import { lineOf } from "./inspect.ts";
import { type Example, joinProgram, programOf } from "./program.ts";

/** The names that examples can import. */
export const names = { kradat: Object.keys(kradat), "node:fs": ["readFileSync", "writeFileSync"] };

/** Those that the site has as well */
const given = makeFiles();

export interface Outcome {
  /** What the program writes, in this order */
  files: Map<string, Uint8Array>;
  /** The lines in the console */
  logs: string[];
}

export async function runExample(example: Example): Promise<Outcome> {
  const files = new Map<string, Uint8Array>();
  const logs: string[] = [];
  const log = (...values: unknown[]) => void logs.push(lineOf(values));
  const modules: Record<string, object> = {
    kradat,
    "node:fs": {
      readFileSync: (name: string) => {
        if (!Object.hasOwn(given, name)) {
          throw new Error(`The site has no file ${name}`);
        }

        return given[name];
      },
      writeFileSync: (name: string, data: Uint8Array) => files.set(name, data),
    },
  };
  // Functions cannot have imports. In a module, they come before everything else, wherever they are
  const imports: string[] = [];
  const rest = joinProgram(programOf(example, names), example.code).replace(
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

  return { files, logs };
}
