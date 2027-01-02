/**
 * Writes `packages/kradat/src/fonts/big5.generated.ts`: the characters of Big5 that Node.js does not know. Most of them
 * are from Hong Kong. Browsers and Bun have them all, so bundles for browsers leave the file out: see `browser` in
 * `package.json`.
 *
 * Usage: bun scripts/build-big5.ts
 */

const url = "https://encoding.spec.whatwg.org/index-big5.txt";
const TARGET = new URL("../packages/kradat/src/fonts/big5.generated.ts", import.meta.url);

/** How many codes begin with the same byte */
const ROW = 157;
const codeOf = (pointer: number): number => {
  const column = pointer % ROW;

  return ((Math.floor(pointer / ROW) + 0x81) << 8) | (column + (column < 63 ? 0x40 : 0x62));
};

const characters = new Map<number, string>(
  [...(await (await fetch(url)).text()).matchAll(/^\s*(\d+)\t0x([0-9A-F]+)\t/gm)].map(
    ([, pointer, character]) => [
      Number(pointer),
      String.fromCodePoint(Number.parseInt(character, 16)),
    ],
  ),
);

if (characters.size !== 18_590) {
  throw new Error(`Not what the standard says: ${characters.size} characters`);
}

// Only the text of the standard has these, because they are two characters each
for (const [pointer, text] of [
  ...[[1133, "\u00ca\u0304"] as const, [1135, "\u00ca\u030c"] as const],
  ...[[1164, "\u00ea\u0304"] as const, [1166, "\u00ea\u030c"] as const],
]) {
  characters.set(pointer, text);
}

/** Whether Node.js knows it. It has the code page 950 of Windows, which gives the others to private use */
const isKnown = (code: number): boolean =>
  code >= 0xa140 &&
  code < 0xf9fe &&
  !(code >= 0xa3c0 && code <= 0xa3e0) &&
  !(code >= 0xc6a1 && code <= 0xc8fe);

const runs: string[] = [];
let count = 0;
let last = -1;

for (const pointer of [...characters.keys()].toSorted((a, b) => a - b)) {
  const code = codeOf(pointer);

  if (isKnown(code)) {
    continue;
  }

  if (pointer !== last + 1) {
    runs.push(code.toString(16));
  }

  runs[runs.length - 1] += characters.get(pointer);
  last = pointer;
  count++;
}

const lines = runs
  .join(" ")
  .match(/.{1,100}/gsu)!
  .map(line => `  ${JSON.stringify(line)}`);

await Bun.write(
  TARGET,
  `// Written by scripts/build-big5.ts from ${url}
// The code of the first character, and all that follow. Some are two characters: a letter with its mark
export const BIG5_LATER: string =
${lines.join(" +\n")};
`,
);

console.log(`${count} characters in ${runs.length} runs`);
