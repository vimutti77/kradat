/**
 * Puts the word list of thai-break into a module, because browsers cannot read it from a file.
 *
 * Run it after an update of thai-break: `bun run --filter @kradat/plugin-thai-break build:words`
 */

import { dirname, join } from "node:path";

const manifest = Bun.resolveSync("thai-break/package.json", import.meta.dir);
const { version } = await Bun.file(manifest).json();
const words = await Bun.file(join(dirname(manifest), "dist/data/words.dawg")).bytes();

await Bun.write(
  join(import.meta.dir, "../src/words.generated.ts"),
  `// Written by scripts/build-words.ts from thai-break ${version}. The word list is in the public domain.
// With its type, so that the declarations do not have all of it again
export const WORDS: string =
  "${words.toBase64()}";
`,
);

console.log(`${words.length} bytes of words from thai-break ${version}`);
