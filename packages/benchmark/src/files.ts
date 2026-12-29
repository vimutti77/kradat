/** Makes the files that the cases start with. */

import { makePng, makeTrueType } from "@kradat/test-utils";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { deflateSync } from "node:zlib";

import { makeForm, writePages, writeSecret } from "./libraries/pdfkit";
import { ARABIC, HEBREW, PAGES, THAI } from "./libraries/tasks";

/** A picture with colors and transparency that change from one pixel to the next. */
function makePhoto(): Uint8Array {
  const size = 512;
  // Each row begins with how it is filtered: not at all
  const pixels = Uint8Array.from({ length: size * (size * 4 + 1) }, (_, i) => {
    const [row, at] = [Math.floor(i / (size * 4 + 1)), i % (size * 4 + 1)];

    return at === 0 ? 0 : (row * at) >> 6;
  });

  return makePng({ width: size, height: size, bits: 8, type: 6, data: deflateSync(pixels) });
}

/** A font with these letters, and 2000 others that make it as large as fonts are. */
function makeFont(letters: ReadonlySet<string>): Uint8Array {
  const others = Array.from({ length: 2000 }, (_, i) => String.fromCodePoint(0x4e00 + i));

  return makeTrueType([
    { width: 500 },
    ...[...letters, ...others].map(chars => ({
      chars,
      width: /\p{M}/u.test(chars) ? 0 : 500,
      box: [50, 0, 450, 700] as [number, number, number, number],
    })),
  ]);
}

/**
 * The files that every library starts with.
 *
 * PDFKit makes the documents. It cannot open any, so none of those that do gets its own files.
 */
export async function makeSharedFiles(): Promise<Record<string, Uint8Array>> {
  const { resolve } = createRequire(import.meta.url);
  const font = new Uint8Array(
    await readFile(resolve("pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf")),
  );
  const chapters = await Promise.all(
    Array.from({ length: 10 }, async (_, i) => [
      `chapter-${i}.pdf`,
      await writePages(PAGES.slice(i * 10, (i + 1) * 10), font),
    ]),
  );

  return {
    "liberation.ttf": font,
    "letters.ttf": makeFont(new Set(THAI + HEBREW + ARABIC)),
    "photo.png": makePhoto(),
    "report.pdf": await writePages(PAGES, font),
    "article.pdf": await writePages(PAGES.slice(0, 20), font),
    "secret.pdf": await writeSecret(PAGES.slice(0, 10), font),
    "form.pdf": await makeForm(),
    ...Object.fromEntries(chapters),
  };
}
