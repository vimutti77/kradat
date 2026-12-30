/** What the examples show before somebody runs them, so that it is there at once, and also without JavaScript. */

import { dirname, join } from "node:path";

import { drawPages } from "./pages.ts";
import type { Example } from "./program.ts";
import { runExample } from "./run.ts";

/** What the canvas of PDF.js can do here, but not in browsers */
interface Canvas {
  toBuffer(type: "image/webp" | "image/png", quality?: number): Uint8Array;
}

export const encode = (
  canvas: HTMLCanvasElement,
  type: "image/webp" | "image/png",
  quality?: number,
): Uint8Array => (canvas as unknown as Canvas).toBuffer(type, quality);

export const pdfjs = dirname(Bun.resolveSync("pdfjs-dist/package.json", import.meta.dir));
export const fonts = `${join(pdfjs, "standard_fonts").replaceAll("\\", "/")}/`;

export interface Result {
  html: string;
  /** The pictures, with their names in `html` */
  files: Map<string, Uint8Array>;
}

/**
 * @param description Of the picture, for people who do not see it
 * @param placeOf Gives the address of a picture for its name
 */
export async function resultOf(
  example: Example,
  description: string | undefined,
  placeOf: (name: string) => string,
): Promise<Result> {
  const { files: written, logs } = await runExample(example);
  const files = new Map<string, Uint8Array>();
  const pictures: string[] = [];
  let note: string | undefined;

  /** The name changes with the content, so that browsers take no older one */
  const add = (content: Uint8Array, type: string): string => {
    const name = `${Bun.hash(content).toString(36)}.${type}`;

    files.set(name, content);

    return Bun.escapeHTML(placeOf(name));
  };

  for (const [name, data] of written) {
    if (name.endsWith(".pdf")) {
      const drawn = await drawPages(data, { fonts });

      note = drawn.note;

      for (const [i, { canvas, width, height }] of drawn.pages.entries()) {
        const picture = encode(canvas, "image/webp", 90);
        const alt = Bun.escapeHTML((i === 0 && description) || `Page ${i + 1} of ${name}`);

        pictures.push(
          `<img src="${add(picture, "webp")}" width="${width}" height="${height}" alt="${alt}" loading="lazy">`,
        );
      }
    } else if (name.endsWith(".png")) {
      pictures.push(`<img src="${add(data, "png")}" alt="${Bun.escapeHTML(name)}" loading="lazy">`);
    }
  }

  const html = [
    pictures.length > 0 && `<div class="pages">${pictures.join("")}</div>`,
    note && `<p class="note">${Bun.escapeHTML(note)}</p>`,
    logs.length > 0 && `<pre class="log">${Bun.escapeHTML(logs.join("\n"))}</pre>`,
  ];

  return { html: `<div class="result">${html.filter(Boolean).join("")}</div>`, files };
}
