/** The content of a page: what it has already, and what is drawn on it. */

import type { DrawingTarget } from "../graphics/canvas";
import { ContentWriter, Resources } from "../graphics/content";
import type { DrawingContext } from "../graphics/context";
import type { Matrix } from "../graphics/matrix";
import { readContent } from "../graphics/read-content";
import { MAX_MARK, TaggedContent } from "../graphics/tags";
import { ascii, ByteBuffer, find } from "../syntax/bytes";
import { decodeStream } from "../syntax/filters";
import type { ObjectStore } from "../syntax/store";
import {
  deref,
  isName,
  PdfDict,
  PdfName,
  type PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import type { PageEntry } from "./page-tree";

/** The streams of a page together, without their filters. */
export const pageContent = (dict: PdfDict): Uint8Array =>
  joinContent(contentStreams(dict).map(stream => decodeStream(stream).data));

export function contentStreams(dict: PdfDict): PdfStream[] {
  const contents = dict.get("Contents");

  return (Array.isArray(contents) ? contents : [contents])
    .map(deref)
    .filter(item => item instanceof PdfStream);
}

/** Parts of one content together, as a copy. A line break is behind each of them. */
export function joinContent(parts: readonly Uint8Array[]): Uint8Array {
  const out = new ByteBuffer();

  for (const part of parts) {
    out.append(part);
    out.push(0x0a);
  }

  return out.finish();
}

/** The resources that the content of a page uses. */
export const pageResources = ({ dict, inherited }: PageEntry): PdfDict =>
  dict.dict("Resources") ?? inherited.dict("Resources") ?? new PdfDict();

/** The same, but with dictionaries of its own, because other pages can share them. */
export function ownResources(entry: PageEntry): PdfDict {
  const resources = pageResources(entry).clone();

  for (const [key, value] of resources.entries()) {
    const names = deref(value);

    if (names instanceof PdfDict) {
      resources.set(key, names.clone());
    }
  }

  return resources;
}

/** What the operands of `BDC` say about a part (14.6.2). */
const propertiesOf = ([, entries]: readonly PdfValue[], resources: PdfDict): PdfDict | undefined =>
  entries instanceof PdfName ? resources.dict("Properties")?.dict(entries.text) : toDict(entries);

/** The number of a part that has a tag, from the operands of `BDC` (14.6.2). */
export const markOf = (operands: readonly PdfValue[], resources: PdfDict): number | undefined =>
  propertiesOf(operands, resources)?.number("MCID");

/** Words about a part, which mean the same in every place (14.9) */
const WORDS = ["ActualText", "Alt", "E", "Lang"];

/**
 * Content without what it says about its parts. In another place, their numbers would lead to the
 * tags of something else, and nothing in a picture can be an artifact.
 */
export function withoutMarks(content: Uint8Array, resources: PdfDict): Uint8Array {
  const out = new ByteBuffer();
  /** Whether each mark that is open is left out */
  const open: boolean[] = [];

  readContent(content, (operator, operands, start, end) => {
    const isEnd = operator === "EMC";
    let isLeftOut = isEnd && (open.pop() ?? false);

    if (operator === "BMC" || operator === "BDC") {
      const properties = operator === "BDC" ? propertiesOf(operands, resources) : undefined;

      if (isName(operands[0], "Artifact")) {
        isLeftOut = true;
      } else if (properties?.has("MCID")) {
        const words = WORDS.map(key => [key, properties.get(key)] as const).filter(
          ([, value]) => value instanceof PdfString,
        );

        isLeftOut = words.length === 0;

        if (!isLeftOut) {
          const mark = new ContentWriter();

          mark
            .value(operands[0])
            .value(new PdfDict(Object.fromEntries(words)))
            .op("BDC");
          out.append(mark.bytes);
          open.push(false);

          return;
        }
      }

      open.push(isLeftOut);
    }

    if (!isLeftOut) {
      out.append(content.subarray(start, end));
    }
  });

  return out.finish();
}

/** How many objects can be in each other. In damaged files, that can be any number */
const MAX_DEPTH = 24;

/**
 * Resources whose objects do not say it either. Groups with an opacity are such objects.
 *
 * @param from The same resources in the document that they come from: copies do not say anymore that
 *   there are numbers in them
 */
export function withoutMarksInside(
  resources: PdfDict,
  from: PdfDict,
  objects: ObjectStore,
  known = new Map<PdfStream, PdfRef | undefined>(),
  depth = 0,
): PdfDict {
  const [names, fromNames] = [resources.dict("XObject"), from.dict("XObject")];
  const changed = new Map<string, PdfRef>();

  for (const name of (depth < MAX_DEPTH && fromNames?.keys()) || []) {
    const [object, source] = [names?.stream(name), fromNames?.stream(name)];

    if (object && source?.dict.name("Subtype") === "Form") {
      if (!known.has(source)) {
        // It can contain itself
        known.set(source, undefined);
        known.set(source, withoutMarksIn(object, source, objects, known, depth + 1));
      }

      const ref = known.get(source);

      if (ref) {
        changed.set(name, ref);
      }
    }
  }

  if (!names || changed.size === 0) {
    return resources;
  }

  const XObject = names.clone();

  changed.forEach((ref, name) => XObject.set(name, ref));

  return resources.clone().set("XObject", XObject);
}

/** The same for one object. Undefined if there is nothing to change. */
function withoutMarksIn(
  object: PdfStream,
  source: PdfStream,
  objects: ObjectStore,
  known: Map<PdfStream, PdfRef | undefined>,
  depth: number,
): PdfRef | undefined {
  const [own, from] = [object, source].map(({ dict }) => dict.dict("Resources") ?? new PdfDict());
  const resources = withoutMarksInside(own, from, objects, known, depth);
  const { data, imageFilter } = decodeStream(source);
  const isMarked =
    !imageFilter &&
    (source.dict.has("StructParents") ||
      // Some have numbers without it
      ["/Artifact", "/MCID"].some(name => find(data, ascii(name)) >= 0) ||
      (from.dict("Properties")?.entries() ?? []).some(([, value]) => toDict(value)?.has("MCID")));

  if (!isMarked && resources === own) {
    return undefined;
  }

  const dict = object.dict.clone().set("Resources", resources);

  if (!isMarked) {
    return objects.add(new PdfStream(dict, object.data));
  }

  ["StructParents", "Filter", "DecodeParms", "Length"].forEach(key => dict.delete(key));

  return objects.add(new PdfStream(dict, withoutMarks(data, from)));
}

/** Drawings that go in front of the content of a page, and behind it. */
export class PageContent {
  private readonly front: Side;
  private readonly back: Side;
  /** Goes up with every drawing */
  revision = 0;
  /** What makes the content that was there leave no traces */
  private readonly guard: Guard;
  private readonly marks: TaggedContent | undefined;
  private readonly names: Resources;
  /** What the page had before, and has now */
  private readonly before: { Contents: PdfValue | undefined; Resources: PdfValue | undefined };
  private readonly contents: PdfValue[];
  /** Whether the page is as it was, because all drawings had a mistake and were left out */
  isUndone = false;

  constructor(
    private readonly entry: PageEntry,
    private readonly context: DrawingContext,
  ) {
    const { dict } = entry;
    const old = dict.get("Contents");
    const streams = (Array.isArray(old) ? old : [dict.raw("Contents") ?? null]).filter(
      (item: PdfValue) => deref(item) instanceof PdfStream,
    );

    const resources = ownResources(entry);

    this.before = { Contents: dict.raw("Contents"), Resources: dict.raw("Resources") };
    this.guard =
      streams.length > 0
        ? guardFor(pageContent(dict), resources)
        : { before: "", after: "", names: new Set(), marks: 0 };

    if (context.tags) {
      const { marks, names } = this.guard;
      const next = Math.max(marks, countMarksInside(names, resources));

      this.marks = new TaggedContent(context.tags, { ...entry, next });
    }

    dict.set("Resources", resources);

    this.names = new Resources(resources, this.guard.names);
    this.front = new Side(this.names);
    this.back = new Side(this.names);
    this.contents = [
      context.objects.add(this.back.stream),
      ...streams,
      context.objects.add(this.front.stream),
    ];
    dict.set("Contents", this.contents);
  }

  /** Whether the page has another list of resources now, because something was removed from it. */
  get isReplaced(): boolean {
    return this.entry.dict.dict("Resources") !== this.names.dict;
  }

  /** Where to draw, with positions that a matrix turns into those of the file. */
  target(side: "front" | "back", matrix: Matrix): DrawingTarget {
    this.context.changed(this);
    this.revision++;

    if (this.marks) {
      this.marks.matrix = matrix;
    }

    return { ...this[side].target(matrix), marks: this.marks };
  }

  write(): void {
    const { before, entry, guard, names } = this;
    const { dict } = entry;
    const isDrawn = this.back.isDrawn || this.front.isDrawn;

    // Otherwise, a drawing that was left out would still be a change, such as for signatures. Callers have the dictionary
    // as well, and can have changed it
    if (!isDrawn && dict.raw("Contents") === this.contents && !names.isChanged) {
      dict.set("Contents", before.Contents).set("Resources", before.Resources);
      this.isUndone = true;

      return;
    }

    this.back.write("", guard.before);
    this.front.write(guard.after, "");
  }
}

/** The stream in front of the old content, or behind it. */
class Side {
  readonly stream = new PdfStream(new PdfDict(), new Uint8Array(0));
  private readonly out = new ContentWriter();
  private matrix: Matrix | undefined;
  /** How much of it only says where the drawings are */
  private around = 0;

  constructor(private readonly resources: Resources) {}

  /** Whether there is a drawing. */
  get isDrawn(): boolean {
    return this.out.length > this.around;
  }

  target(matrix: Matrix): DrawingTarget {
    const { out, resources } = this;
    const last = this.matrix?.toArray();

    // The page can be turned or cropped between two drawings
    if (!last || matrix.toArray().some((value, i) => value !== last[i])) {
      const { length } = out;

      if (last) {
        out.op("Q");
      }

      out.op("q").transform(matrix);
      this.matrix = matrix;
      this.around += out.length - length;
    }

    return { out, resources, matrix };
  }

  write(before: string, after: string): void {
    const end = this.matrix ? "Q\n" : "";

    this.stream.setData(
      new ContentWriter()
        .raw(before)
        .raw(this.out.bytes)
        .raw(end + after).bytes,
    );
  }
}

/** One more than the number of the part that an operator begins, or 0. */
function marksWith(operator: string, operands: readonly PdfValue[], resources: PdfDict): number {
  const mark = operator === "BDC" ? (markOf(operands, resources) ?? -1) : -1;

  return mark < MAX_MARK ? mark + 1 : 0;
}

/**
 * One more than the highest number of a part that has a tag, also in the objects that the content draws. They can have
 * numbers of their own, but PDF.js takes all of them for those of the page.
 */
export function countMarks(content: Uint8Array, resources: PdfDict): number {
  const { marks, names } = contentsOf(content, resources);

  return Math.max(marks, countMarksInside(names, resources));
}

/** The same for only the objects with these names. */
function countMarksInside(names: Iterable<string>, resources: PdfDict): number {
  const forms = new Map<PdfStream, PdfDict>();
  let highest = 0;

  const add = (drawn: Iterable<string>, from: PdfDict): void => {
    for (const name of drawn) {
      const form = from.dict("XObject")?.stream(name);

      if (form?.dict.name("Subtype") === "Form" && !forms.has(form)) {
        forms.set(form, form.dict.dict("Resources") ?? from);
      }
    }
  };

  add(names, resources);

  // Those in others come along in the same loop. One can contain itself
  for (const [form, own] of forms) {
    let inside = inForms.get(form.data);

    if (!inside) {
      const { data, imageFilter } = decodeStream(form);

      inside = imageFilter ? { marks: 0, names: [] } : contentsOf(data, own);

      // Without resources of its own, it depends on the page
      if (form.dict.has("Resources")) {
        inForms.set(form.data, inside);
      }
    }

    highest = Math.max(highest, inside.marks);
    add(inside.names, own);
  }

  return highest;
}

interface Contents {
  /** One more than the highest number of a part that has a tag */
  marks: number;
  /** What it draws */
  names: readonly string[];
}

/** What is in objects, by their data. All pages can have the same logo */
const inForms = new WeakMap<Uint8Array, Contents>();

function contentsOf(content: Uint8Array, resources: PdfDict): Contents {
  const names = new Set<string>();
  let marks = 0;

  readContent(content, (operator, operands) => {
    marks = Math.max(marks, marksWith(operator, operands, resources));

    if (operator === "Do" && operands[0] instanceof PdfName) {
      names.add(operands[0].text);
    }
  });

  return { marks, names: [...names] };
}

interface Guard {
  before: string;
  after: string;
  /** What the content refers to. A damaged file does not always have all of it */
  names: Set<string>;
  /** One more than the highest number of a part that has a tag */
  marks: number;
}

/** Operators that begin something, and what ends it */
const PAIRS: Record<string, string> = { q: "Q", BT: "ET", BMC: "EMC", BDC: "EMC" };

/**
 * What to put around content so that it changes nothing for what comes after it. Much content
 * leaves its own coordinates, and some does not close what it opens, or closes too much.
 */
function guardFor(content: Uint8Array, resources: PdfDict): Guard {
  const open: string[] = [];
  const names = new Set<string>();
  let missing = 0;
  let marks = 0;

  readContent(content, (operator, operands) => {
    const end = PAIRS[operator];

    for (const operand of operands) {
      if (operand instanceof PdfName) {
        names.add(operand.text);
      }
    }

    marks = Math.max(marks, marksWith(operator, operands, resources));

    if (end) {
      open.push(end);
    } else if (operator === "Q" || operator === "ET" || operator === "EMC") {
      const at = open.lastIndexOf(operator);

      if (at >= 0) {
        open.splice(at, 1);
      } else if (operator === "Q") {
        missing++;
      }
    }
  });

  return {
    before: "q\n".repeat(missing + 1),
    after: `${[...open.reverse(), "Q"].join("\n")}\n`,
    names,
    marks,
  };
}
