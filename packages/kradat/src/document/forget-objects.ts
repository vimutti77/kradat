/** Removes what a page does not draw anymore from all lists that others draw with (ISO 32000-1, 7.8.3). */

import { decodeStream } from "../syntax/filters";
import type { ObjectStore } from "../syntax/store";
import { deref, PdfDict, PdfStream, type PdfValue, toDict } from "../syntax/values";
import type { DocumentContext } from "./context";
import { joinContent } from "./page-content";
import type { PageTree } from "./page-tree";
import { drawnBy, maskOf, usedResources } from "./used-resources";

interface Options {
  gone: ReadonlySet<PdfDict>;
  objects: ObjectStore;
  tree: PageTree;
}

/** Small pictures of pages, which can show what is gone now */
const THUMBNAILS = { name: "xmp:Thumbnails", kind: "Alt" } as const;

/** Remove what programs know of the document besides its pages. */
export function forgetCopies({ info, objects }: DocumentContext): void {
  // They keep the original in it, with all of it, and open that instead (14.5)
  objects.trailer.dict("Root")?.delete("PieceInfo");

  if (info.getXmp(THUMBNAILS) !== undefined) {
    info.changeXmp(xmp => xmp.set(THUMBNAILS, undefined));
  }
}

/** The kinds of resources that can show something, or say what it is */
const KINDS = ["XObject", "Pattern", "ExtGState", "Properties", "Font"];

/**
 * Programs often have one list of everything, for all pages, forms, patterns, fonts and comments. What was only drawn
 * in one place, and is not anymore, must not stay in the file because of that.
 */
export function forgetObjects({ gone, objects, tree }: Options): void {
  tree.divideResources();

  /** What has something in a list, or draws with one */
  const users = new Map<PdfDict, PdfDict[]>();
  const owners: Array<{ dict: PdfDict; stream: PdfStream | undefined }> = [];
  const link = (user: PdfDict, value: PdfValue | undefined): void => {
    const object = toDict(value);
    const known = object && users.get(object);

    if (known) {
      known.push(user);
    } else if (object) {
      users.set(object, [user]);
    }
  };
  const linkList = (user: PdfDict, list: PdfDict): void => {
    if (!users.has(list)) {
      KINDS.forEach(kind => entriesOf(list, kind).forEach(([, value]) => link(list, value)));
    }

    link(user, list);
  };

  for (const number of objects.numbers()) {
    eachDict(objects.get(number), (dict, stream) => {
      const lists = [dict.dict("Resources"), dict.dict("DR")].filter(list => list !== undefined);

      if (lists.length > 0) {
        owners.push({ dict, stream });
        lists.forEach(list => linkList(dict, list));
      }

      // A graphics state can have a shape that makes things transparent
      link(dict, dict.dict("SMask")?.get("G"));
      entriesOf(dict, "CharProcs").forEach(([, glyph]) => link(dict, glyph));
    });
  }

  // Everything from which one gets to something that is gone. The set grows on the way
  const leading = new Set(gone);

  for (const object of leading) {
    users.get(object)?.forEach(user => leading.add(user));
  }

  /** Lists for which nobody knows what is used. They wait until those of the others are ready */
  const unknown: Array<[owner: PdfDict, key: string, list: PdfDict]> = [];

  for (const { dict, stream } of owners) {
    const [resources, defaults] = [dict.dict("Resources"), dict.dict("DR")];

    if (resources && leading.has(resources)) {
      const content = contentOf(dict, stream);

      if (content) {
        dict.set("Resources", usedResources(content, resources));
      } else {
        unknown.push([dict, "Resources", resources]);
      }
    }

    if (defaults && leading.has(defaults)) {
      unknown.push([dict, "DR", defaults]);
    }
  }

  unknown.forEach(([dict, key, list]) => dict.set(key, without(list, gone)));
}

/** What a page, an object or a font draws with its resources. Undefined if nobody knows. */
function contentOf(dict: PdfDict, stream: PdfStream | undefined): Uint8Array | undefined {
  const contents = dict.get("Contents");
  const parts = [
    stream,
    ...(Array.isArray(contents) ? contents : [contents]),
    ...entriesOf(dict, "CharProcs").map(([, glyph]) => glyph),
  ]
    .map(deref)
    .filter(part => part instanceof PdfStream);

  return parts.length > 0 ? joinContent(parts.map(part => decodeStream(part).data)) : undefined;
}

/** A list without these objects, and without what draws them. */
function without(resources: PdfDict, gone: ReadonlySet<PdfDict>): PdfDict {
  const left = resources.clone();

  for (const kind of KINDS) {
    const entries = entriesOf(resources, kind).filter(([, value]) => {
      const parts = [toDict(value), maskOf(value)].filter(part => part !== undefined);

      return [...parts, ...drawnBy(parts)].every(part => !gone.has(part));
    });

    left.set(kind, entries.length > 0 ? new PdfDict(Object.fromEntries(entries)) : undefined);
  }

  return left;
}

const entriesOf = (dict: PdfDict, key: string): Array<[string, PdfValue]> =>
  dict.dict(key)?.entries() ?? [];

/** Go through a value and everything that is written inside of it, but not where it refers to. */
export function eachDict(
  value: PdfValue,
  visit: (dict: PdfDict, stream: PdfStream | undefined) => void,
  stream?: PdfStream,
): void {
  if (value instanceof PdfStream) {
    eachDict(value.dict, visit, value);
  } else if (Array.isArray(value)) {
    value.forEach(item => eachDict(item, visit));
  } else if (value instanceof PdfDict) {
    value.entries().forEach(([, item]) => eachDict(item, visit));
    visit(value, stream);
  }
}
