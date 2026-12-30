/**
 * Writes `packages/kradat/src/fonts/woff2/words.generated.ts`: the dictionary of Brotli out of its standard, and what
 * can be done with the words. Both have to be right to the last byte, so nobody should type them. They never change.
 *
 * Usage: bun scripts/build-brotli-words.ts
 */

import { crc32, deflateSync } from "node:zlib";

const url = "https://www.rfc-editor.org/rfc/rfc7932.txt";
const TARGET = new URL("../packages/kradat/src/fonts/woff2/words.generated.ts", import.meta.url);
// Pages end in the middle of the tables, with the names of the authors and the title
const text = (await (await fetch(url)).text()).replace(
  /\n+Alakuijala & Szabadka .*\n\f?\n*RFC 7932 .*\n/g,
  "\n",
);
const between = (start: string, end: string): string => {
  const from = text.lastIndexOf(start);

  return text.slice(from, text.indexOf(end, from));
};

function check(data: Uint8Array, length: number, sum: number): void {
  if (data.length !== length || crc32(data) !== sum) {
    throw new Error(
      `Not what the standard says: ${data.length} bytes, ${crc32(data).toString(16)}`,
    );
  }
}

const words = Buffer.from(
  [...between("Appendix A.", "Appendix B.").matchAll(/^ +([0-9a-f]{2,64})$/gm)]
    .map(([, line]) => line)
    .join(""),
  "hex",
);

check(words, 122_784, 0x5136cb04);

const kinds = ["Identity", "FermentFirst", "FermentAll"];
const numbers = Array.from({ length: 9 }, (_, i) => i + 1);

kinds.push(...numbers.map(n => `OmitFirst${n}`), ...numbers.map(n => `OmitLast${n}`));

/** The strings are written as in C */
const unquote = (value: string): string =>
  JSON.parse(`"${value.replace(/\\x([0-9a-f]{2})/g, "\\u00$1")}"`);

const changes = [
  ...between("Appendix B.", "Appendix C.").matchAll(
    /^ +\d+ +"((?:[^"\\]|\\.)*)" +(\w+) +"((?:[^"\\]|\\.)*)"$/gm,
  ),
].map(([, before, kind, after]): [string, number, string] => [
  unquote(before),
  kinds.indexOf(kind),
  unquote(after),
]);

check(
  Buffer.from(
    changes
      .map(([before, kind, after]) => `${before}\0${String.fromCharCode(kind)}${after}\0`)
      .join(""),
    "latin1",
  ),
  648,
  0x3d965f81,
);

const packed = deflateSync(words, { level: 9 });

await Bun.write(
  TARGET,
  `// Written by scripts/build-brotli-words.ts from RFC 7932, appendix A and B. See the NOTICE file for its license.

/** The words, one after another, compressed with Deflate */
export const WORDS: string =
  "${packed.toString("base64")}";

/** What comes before a word, how it is changed, and what comes after it */
export const CHANGES: ReadonlyArray<readonly [before: string, kind: number, after: string]> = ${JSON.stringify(changes)};
`,
);

console.log(
  `${words.length} bytes, ${packed.length} when compressed, and ${changes.length} changes`,
);
