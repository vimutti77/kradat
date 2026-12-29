/** Finds out which resources content uses (ISO 32000-1, 7.8.3). */

import { readContent } from "../graphics/read-content";
import { decodeStream } from "../syntax/filters";
import { deref, PdfDict, PdfName, PdfStream } from "../syntax/values";

/** The resources that content refers to by a name */
const KINDS = ["ExtGState", "ColorSpace", "Pattern", "Shading", "XObject", "Font", "Properties"];

/** Resources without those that the content does not use, which would stay in the file. */
export function usedResources(content: Uint8Array, resources: PdfDict): PdfDict {
  const names = new Set<string>();
  const used = resources.clone();

  collectNames(content, resources, names, new Set());

  for (const kind of KINDS) {
    const entries = resources.dict(kind)?.clone();

    for (const name of entries?.keys() ?? []) {
      if (!names.has(name)) {
        entries?.delete(name);
      }
    }

    used.set(kind, entries && entries.size > 0 ? entries : undefined);
  }

  return used;
}

function collectNames(
  content: Uint8Array,
  resources: PdfDict,
  names: Set<string>,
  seen: Set<PdfDict>,
): void {
  const own = new Set<string>();

  readContent(content, (_, operands) => {
    for (const operand of operands) {
      // Images inside of the content can have a color space of the page
      const name = operand instanceof PdfStream ? operand.dict.get("ColorSpace") : operand;

      if (name instanceof PdfName) {
        own.add(name.text);
      }
    }
  });

  for (const name of own) {
    names.add(name);

    // In old files, objects and glyphs without resources use those of the page (7.8.3)
    for (const stream of [
      resources.dict("XObject")?.stream(name),
      ...glyphsOf(resources.dict("Font")?.dict(name)),
    ]) {
      if (stream && !stream.dict.has("Resources") && !seen.has(stream.dict)) {
        seen.add(stream.dict);

        if (stream.dict.name("Subtype") !== "Image") {
          collectNames(decodeStream(stream).data, resources, names, seen);
        }
      }
    }
  }
}

/** The drawings for the glyphs of a font of type 3 that has no resources of its own. */
const glyphsOf = (font: PdfDict | undefined): PdfStream[] =>
  font?.has("Resources")
    ? []
    : (font?.dict("CharProcs")?.entries() ?? [])
        .map(([, glyph]) => deref(glyph))
        .filter(glyph => glyph instanceof PdfStream);
