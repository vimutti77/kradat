/** Reads from the code what people can import, for tests that go through all of it. */

import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

import { type Declaration, readDeclarations, Types } from "../../../scripts/site/declarations.ts";

interface PublicTypes {
  known: Declaration[];
  setters: Array<{ name: string; type: string }>;
  /** Functions, with one for each way to call them */
  functions: Declaration[];
  types: Types;
}

/** A statement at the start of a line, with its comment */
const STATEMENT =
  /^(?=\/\*\*|(?:import|export|declare|const|let|function|async|abstract|class|interface|type)\b)/m;

/** Everything that callers see: types, the properties that they can set, and functions. */
export function readTypes(): PublicTypes {
  const known: Declaration[] = [];
  const others: Declaration[] = [];
  const setters: PublicTypes["setters"] = [];
  const functions: Declaration[] = [];

  for (const folder of readdirSync("packages")) {
    const source = join("packages", folder, "src");

    if (!JSON.parse(readFileSync(join("packages", folder, "package.json"), "utf8")).version) {
      continue;
    }

    const index = readFileSync(join(source, "index.ts"), "utf8");
    /** Where each exported name comes from. Other files can have the same name for something else */
    const homes = new Map(
      [...index.matchAll(/^export (?:type )?\{([^}]*)\}(?: from "([^"]+)")?/gm)].flatMap(
        ([, names, from = "./index"]) =>
          names
            .split(",")
            .map(item => [item.replace("type ", "").trim(), posix.join(from)] as const),
      ),
    );
    const files = readdirSync(source, { recursive: true, encoding: "utf8" })
      .map(file => file.replaceAll("\\", "/"))
      .filter(file => /(?<!\.test|\.generated)\.ts$/.test(file));

    for (const file of files) {
      const home = file.replace(/\.ts$/, "");
      const code = readFileSync(join(source, file), "utf8").replaceAll("\r\n", "\n");

      for (const statement of code.split(STATEMENT)) {
        const [, kind, name] =
          /^export (?:abstract )?(class|interface|type|function|const) (\w+)/.exec(
            statement.replace(/^export async /, "export "),
          ) ?? [];
        const isKnown = home === "index" || homes.get(name) === home;

        if (kind === "class") {
          for (const [, member, type] of statement.matchAll(/^ {2}set (\w+)\(\w+: ([^)]+)\)/gm)) {
            setters.push(...(isKnown ? [{ name: `${name}.${member}`, type }] : []));
          }
        } else if (/^(?:export )?(?:interface|type) \w/.test(statement)) {
          (isKnown ? known : others).push(...readDeclarations(statement));
        } else if (isKnown && /^export (?:async )?(?:function|const) \w/.test(statement)) {
          functions.push(
            ...readDeclarations(statement.replace(/^export async /, "export ")).filter(
              ({ signature }) => signature,
            ),
          );
        }
      }
    }
  }

  return { known, setters, functions, types: new Types(known, others) };
}
