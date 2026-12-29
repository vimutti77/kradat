/** The content of a page: what it has already, and what is drawn on it. */

import type { DrawingTarget } from "../graphics/canvas";
import { ContentWriter, Resources } from "../graphics/content";
import type { DrawingContext } from "../graphics/context";
import type { Matrix } from "../graphics/matrix";
import { readContent } from "../graphics/read-content";
import { ByteBuffer } from "../syntax/bytes";
import { decodeStream } from "../syntax/filters";
import { deref, PdfDict, PdfName, PdfStream, type PdfValue } from "../syntax/values";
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

/** Drawings that go in front of the content of a page, and behind it. */
export class PageContent {
  private readonly front: Side;
  private readonly back: Side;
  /** Goes up with every drawing */
  revision = 0;
  /** What makes the content that was there leave no traces */
  private readonly guard: Guard;

  constructor(
    entry: PageEntry,
    private readonly context: DrawingContext,
  ) {
    const { dict } = entry;
    const old = dict.get("Contents");
    const streams = (Array.isArray(old) ? old : [dict.raw("Contents") ?? null]).filter(
      (item: PdfValue) => deref(item) instanceof PdfStream,
    );

    this.guard =
      streams.length > 0
        ? guardFor(pageContent(dict))
        : { before: "", after: "", names: new Set() };

    const resources = ownResources(entry);

    dict.set("Resources", resources);

    const names = new Resources(resources, this.guard.names);

    this.front = new Side(names);
    this.back = new Side(names);
    dict.set("Contents", [
      context.objects.add(this.back.stream),
      ...streams,
      context.objects.add(this.front.stream),
    ]);
  }

  /** Where to draw, with positions that a matrix turns into those of the file. */
  target(side: "front" | "back", matrix: Matrix): DrawingTarget {
    this.context.changed(this);
    this.revision++;

    return this[side].target(matrix);
  }

  write(): void {
    this.back.write("", this.guard.before);
    this.front.write(this.guard.after, "");
  }
}

/** The stream in front of the old content, or behind it. */
class Side {
  readonly stream = new PdfStream(new PdfDict(), new Uint8Array(0));
  private readonly out = new ContentWriter();
  private matrix: Matrix | undefined;

  constructor(private readonly resources: Resources) {}

  target(matrix: Matrix): DrawingTarget {
    const { out, resources } = this;
    const last = this.matrix?.toArray();

    // The page can be turned or cropped between two drawings
    if (!last || matrix.toArray().some((value, i) => value !== last[i])) {
      if (last) {
        out.op("Q");
      }

      out.op("q").transform(matrix);
      this.matrix = matrix;
    }

    return { out, resources };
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

interface Guard {
  before: string;
  after: string;
  /** What the content refers to. A damaged file does not always have all of it */
  names: Set<string>;
}

/** Operators that begin something, and what ends it */
const PAIRS: Record<string, string> = { q: "Q", BT: "ET", BMC: "EMC", BDC: "EMC" };

/**
 * What to put around content so that it changes nothing for what comes after it. Much content
 * leaves its own coordinates, and some does not close what it opens, or closes too much.
 */
function guardFor(content: Uint8Array): Guard {
  const open: string[] = [];
  const names = new Set<string>();
  let missing = 0;

  readContent(content, (operator, operands) => {
    const end = PAIRS[operator];

    for (const operand of operands) {
      if (operand instanceof PdfName) {
        names.add(operand.text);
      }
    }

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
  };
}
