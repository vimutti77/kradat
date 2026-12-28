/** Name trees: sorted maps from strings to objects (ISO 32000-1, 7.9.6). */

import type { ObjectStore } from "../syntax/store";
import { deref, PdfDict, PdfString, type PdfValue } from "../syntax/values";

/** Entries in one node */
const NODE_SIZE = 64;

/** All entries, by the text of their names. The first one counts if there are several. */
export function readNameTree(root: PdfDict | undefined): Map<string, PdfValue> {
  const entries = new Map<string, PdfValue>();
  const seen = new Set<PdfDict>();
  const queue = root ? [root] : [];

  for (let node = queue.shift(); node; node = queue.shift()) {
    if (seen.has(node)) {
      continue;
    }

    seen.add(node);

    const names = node.array("Names") ?? [];

    for (let i = 0; i + 1 < names.length; i += 2) {
      const name = deref(names[i]);

      if (name instanceof PdfString && !entries.has(name.text)) {
        entries.set(name.text, names[i + 1]);
      }
    }

    for (const kid of node.array("Kids") ?? []) {
      const value = deref(kid);

      if (value instanceof PdfDict) {
        queue.push(value);
      }
    }
  }

  return entries;
}

/** Make a tree. Gives undefined if there is nothing to put into it. */
export function writeNameTree(
  objects: ObjectStore,
  entries: ReadonlyMap<string, PdfValue>,
): PdfDict | undefined {
  // Sorted by their bytes
  const sorted = [...entries]
    .map(([name, value]) => ({ name: PdfString.ofText(name), value }))
    .toSorted((a, b) => compareBytes(a.name.bytes, b.name.bytes));

  if (sorted.length === 0) {
    return undefined;
  }

  if (sorted.length <= NODE_SIZE) {
    return new PdfDict({ Names: sorted.flatMap(({ name, value }) => [name, value]) });
  }

  let nodes: PdfDict[] = [];

  for (let i = 0; i < sorted.length; i += NODE_SIZE) {
    const part = sorted.slice(i, i + NODE_SIZE);

    nodes.push(
      new PdfDict({
        Limits: [part[0].name, part[part.length - 1].name],
        Names: part.flatMap(({ name, value }) => [name, value]),
      }),
    );
  }

  while (nodes.length > NODE_SIZE) {
    const parents: PdfDict[] = [];

    for (let i = 0; i < nodes.length; i += NODE_SIZE) {
      const part = nodes.slice(i, i + NODE_SIZE);
      const [first] = part[0].array("Limits") ?? [];
      const [, last] = part[part.length - 1].array("Limits") ?? [];

      parents.push(
        new PdfDict({ Limits: [first, last], Kids: part.map(node => objects.add(node)) }),
      );
    }

    nodes = parents;
  }

  return new PdfDict({ Kids: nodes.map(node => objects.add(node)) });
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);

  for (let i = 0; i < length; i++) {
    if (a[i] !== b[i]) {
      return a[i] - b[i];
    }
  }

  return a.length - b.length;
}
