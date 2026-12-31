/** Finds out which resources content uses (ISO 32000-1, 7.8.3). */

import { readContent } from "../graphics/read-content";
import { resourcesOf } from "../graphics/walk-content";
import { decodeStream } from "../syntax/filters";
import { deref, PdfDict, PdfName, PdfStream, type PdfValue, toDict } from "../syntax/values";
import { contentStreams, joinContent } from "./page-content";

/** The resources that operators refer to by a name */
const KIND_OF = new Map([
  ["BDC", "Properties"],
  ["cs", "ColorSpace"],
  ["CS", "ColorSpace"],
  ["Do", "XObject"],
  ["DP", "Properties"],
  ["gs", "ExtGState"],
  ["sc", "Pattern"],
  ["SC", "Pattern"],
  ["scn", "Pattern"],
  ["SCN", "Pattern"],
  ["sh", "Shading"],
  ["Tf", "Font"],
]);
const KINDS = [...new Set(KIND_OF.values())];
/** What all colors of a kind mean. They are used without their names (8.6.5.6) */
const DEFAULT_SPACES = ["DefaultGray", "DefaultRGB", "DefaultCMYK"];

/** Names of resources, by their kind */
type Names = ReadonlyMap<string, ReadonlySet<string>>;

/** What a page, an object or a font draws with its resources */
export interface Drawing {
  content: Uint8Array;
  /** Annotations and glyphs, which can use the resources of what they are on */
  parts?: readonly PdfStream[];
}

/** Resources without those that a drawing does not use, which would stay in the file. */
export function usedResources({ content, parts = [] }: Drawing, resources: PdfDict): PdfDict {
  const used = resources.clone();
  const names = findNames(
    [
      { names: namesIn(content), resources },
      ...parts.map(part => ({
        names: namesOf(part),
        resources: resourcesOf(part.dict, resources),
      })),
    ],
    resources,
  );

  for (const kind of KINDS) {
    const list = resources.dict(kind);
    const left = new PdfDict();

    for (const name of [
      ...(names.get(kind) ?? []),
      ...(kind === "ColorSpace" ? DEFAULT_SPACES : []),
    ]) {
      left.set(name, list?.raw(name));
    }

    used.set(kind, left.size > 0 ? left : undefined);
  }

  return used;
}

/** What a page, an object or a font draws with its resources. Undefined if nobody knows. */
export function drawingOf(dict: PdfDict, stream?: PdfStream): Drawing | undefined {
  const streams = [...(stream ? [stream] : []), ...contentStreams(dict)];
  const parts = [...looksOn(dict), ...glyphsOf(dict)];

  return streams.length + parts.length > 0
    ? { content: joinContent(streams.map(part => decodeStream(part).data)), parts }
    : undefined;
}

/** All drawings of the annotations on a page, also those for other states (12.5.5). */
export const looksOn = (page: PdfDict): PdfStream[] =>
  (page.array("Annots") ?? [])
    .flatMap(item => toDict(item)?.dict("AP")?.entries() ?? [])
    .flatMap(([, value]) => {
      const look = deref(value);

      return look instanceof PdfDict ? look.entries().map(([, state]) => deref(state)) : [look];
    })
    .filter(look => look instanceof PdfStream);

/**
 * The resources that a page uses. Many programs write one list for all pages, with the images of all of them. If only
 * some pages are copied, the images of the others must not come along.
 *
 * @param resources Its own ones, or those from above
 */
export const resourcesOn = (page: PdfDict, resources: PdfDict): PdfDict =>
  usedResources(drawingOf(page) ?? NOTHING, resources);

/** The drawing of a page without content */
export const NOTHING: Drawing = { content: new Uint8Array(0) };

/** The same for what pages draw: forms, patterns and fonts, which can have the list of all pages as well. */
export function withUsedResources(value: PdfDict | PdfStream): PdfDict | PdfStream {
  const [dict, stream] = value instanceof PdfStream ? [value.dict, value] : [value];
  const resources = dict.dict("Resources");
  const drawing = resources && drawingOf(dict, stream);

  if (!drawing) {
    return value;
  }

  const copy = dict.clone().set("Resources", usedResources(drawing, resources));

  return stream ? new PdfStream(copy, stream.data) : copy;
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

export const shapeOf = (state: PdfValue | undefined): PdfStream | undefined =>
  toDict(state)?.dict("SMask")?.stream("G");

/** A drawing that names are looked for in, with what they mean there */
interface Place {
  names: Names;
  resources: PdfDict;
}

/** Find the names that drawings use of a list, also in the forms, patterns and glyphs that they draw. */
function findNames(places: Place[], list: PdfDict): Names {
  const found = new Map<string, Set<string>>(KINDS.map(kind => [kind, new Set()]));
  /** For each object, the resources that it was drawn with. Most have all of them themselves */
  const seen = new Map<PdfDict, PdfDict[]>();

  // It grows on the way
  for (const { names, resources } of places) {
    for (const [kind, all] of names) {
      const entries = resources.dict(kind);
      const isListed = entries !== undefined && entries === list.dict(kind);

      for (const name of all) {
        const value = entries?.get(name);

        if (isListed && entries.has(name)) {
          found.get(kind)?.add(name);
        }

        for (const { stream, outer } of drawnWith(kind, value ?? null, resources)) {
          const inner = resourcesOf(stream.dict, outer);
          const known = seen.get(stream.dict) ?? [];

          if (!known.some(other => KINDS.every(key => other.dict(key) === inner.dict(key)))) {
            seen.set(stream.dict, [...known, inner]);
            places.push({ names: namesOf(stream), resources: inner });
          }
        }
      }
    }
  }

  return found;
}

/** The content that a resource draws, with the resources around it. */
function drawnWith(
  kind: string,
  value: PdfValue,
  outer: PdfDict,
): Array<{ stream: PdfStream; outer: PdfDict }> {
  const object = deref(value);

  switch (kind) {
    case "XObject":
    case "Pattern":
      return object instanceof PdfStream && object.dict.name("Subtype") !== "Image"
        ? [{ stream: object, outer }]
        : [];
    case "ExtGState": {
      const stream = shapeOf(object);

      return stream ? [{ stream, outer }] : [];
    }
    case "Font": {
      const font = toDict(object);

      return font
        ? glyphsOf(font).map(stream => ({ stream, outer: resourcesOf(font, outer) }))
        : [];
    }
    default:
      return [];
  }
}

/** The drawings for the glyphs of a font of type 3. */
const glyphsOf = (font: PdfDict): PdfStream[] =>
  (font.dict("CharProcs")?.entries() ?? [])
    .map(([, glyph]) => deref(glyph))
    .filter(glyph => glyph instanceof PdfStream);

/** Many pages can draw the same large object, such as their background */
const known = new WeakMap<Uint8Array, Names>();

function namesOf(stream: PdfStream): Names {
  const names = known.get(stream.data) ?? namesIn(decodeStream(stream).data);

  known.set(stream.data, names);

  return names;
}

function namesIn(content: Uint8Array): Names {
  const names = new Map<string, Set<string>>();

  readContent(content, (operator, operands) => {
    const last = operands.at(-1);
    // Images inside of the content can have a color space of the page
    const isImage = last instanceof PdfStream;
    const kind = isImage ? "ColorSpace" : KIND_OF.get(operator);
    const name = isImage ? last.dict.get("ColorSpace") : operator === "Tf" ? operands[0] : last;

    if (kind && name instanceof PdfName) {
      const known = names.get(kind) ?? new Set();

      names.set(kind, known.add(name.text));
    }
  });

  return names;
}
