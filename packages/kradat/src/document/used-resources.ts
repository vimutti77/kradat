/** Finds out which resources content uses (ISO 32000-1, 7.8.3). */

import { readContent } from "../graphics/read-content";
import { decodeStream } from "../syntax/filters";
import { deref, PdfDict, PdfName, PdfStream, type PdfValue, toDict } from "../syntax/values";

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

/** All objects that others can draw, or draw with, also those in each other: forms, images, patterns and masks. */
export function drawnBy(owners: Iterable<PdfDict>): Set<PdfDict> {
  const drawn = new Set<PdfDict>();
  const add = (owner: PdfDict): void => {
    const resources = owner.dict("Resources");
    const objects = ["XObject", "Pattern"].flatMap(kind => resources?.dict(kind)?.entries() ?? []);
    const states = resources?.dict("ExtGState")?.entries() ?? [];

    for (const object of [
      ...objects.map(([, value]) => toDict(value)),
      ...states.map(([, state]) => maskOf(state)),
    ]) {
      if (object) {
        drawn.add(object);
      }
    }
  };

  for (const owner of owners) {
    add(owner);
  }

  // The set grows on the way
  drawn.forEach(add);

  return drawn;
}

/** The drawing that makes things transparent, if a graphics state has one (11.6.5.2). */
export const maskOf = (state: PdfValue | undefined): PdfDict | undefined => shapeOf(state)?.dict;

const shapeOf = (state: PdfValue | undefined): PdfStream | undefined =>
  toDict(state)?.dict("SMask")?.stream("G");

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
      resources.dict("Pattern")?.stream(name),
      shapeOf(resources.dict("ExtGState")?.get(name)),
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
