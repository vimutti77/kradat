/** Name trees: sorted maps from strings to objects (ISO 32000-1, 7.9.6). */

import type { ObjectStore } from "./store";
import { deref, PdfDict, PdfName, PdfString, type PdfValue, toDict } from "./values";

/** Entries in one node */
const NODE_SIZE = 64;
/** Damaged files can have nodes that contain themselves */
const MAX_DEPTH = 32;

/** All entries, by the text of their names. The first one counts if there are several. */
export function readNameTree(root: PdfDict | undefined): Map<string, PdfValue> {
  const entries = new Map<string, PdfValue>();

  for (const [name, value] of nameTreeEntries(root)) {
    if (!entries.has(name)) {
      entries.set(name, value);
    }
  }

  return entries;
}

/** All entries, also several with the same name, which damaged files have. */
export function* nameTreeEntries(root: PdfDict | undefined): Generator<[string, PdfValue]> {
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

      if (name instanceof PdfString || name instanceof PdfName) {
        yield [name.text, names[i + 1]];
      }
    }

    for (const kid of node.array("Kids") ?? []) {
      const value = deref(kid);

      if (value instanceof PdfDict) {
        queue.push(value);
      }
    }
  }
}

/**
 * The entry with a name. If the tree is in order, this does not read all of it: books can have
 * thousands of links, and as many names that they lead to.
 *
 * @param readAll Gives all entries, if the tree is in no order. For those who look for several names
 */
export const findInNameTree = (
  root: PdfDict | undefined,
  name: PdfString,
  readAll = () => readNameTree(root),
): PdfValue | undefined => search(root, name.bytes) ?? readAll().get(name.text);

function search(root: PdfDict | undefined, name: Uint8Array): PdfValue | undefined {
  let node = root;

  for (let depth = 0; node && depth < MAX_DEPTH; depth++) {
    const names = node.array("Names");

    if (names) {
      const i = 2 * firstIndex(names.length >> 1, at => !(order(names[2 * at], name) < 0));

      return order(names[i], name) === 0 ? names[i + 1] : undefined;
    }

    const kids = node.array("Kids") ?? [];
    const last = (kid: PdfValue) => toDict(kid)?.array("Limits")?.[1];

    // The first one that does not end before the name
    node = toDict(kids[firstIndex(kids.length, at => !(order(last(kids[at]), name) < 0))]);
  }

  return undefined;
}

/** The first number for which something is true, if it is so for all numbers after it, too. */
export function firstIndex(count: number, isTrue: (index: number) => boolean): number {
  let low = 0;
  let high = count;

  while (low < high) {
    const middle = (low + high) >> 1;

    if (isTrue(middle)) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }

  return low;
}

/** Negative if a value comes before a name, and `NaN` if it is no name. */
function order(value: PdfValue | undefined, name: Uint8Array): number {
  const other = deref(value);

  return other instanceof PdfString ? compareBytes(other.bytes, name) : NaN;
}

/**
 * Remove entries by their values. All others stay as they are, also with names that are no text, which `writeNameTree()`
 * would write in another way.
 *
 * @returns Whether anything is left
 */
export function removeFromNameTree(
  node: PdfDict,
  isGone: (value: PdfValue) => boolean,
  depth = 0,
): boolean {
  const names = node.array("Names");
  const kids = node.array("Kids");
  const left = names?.filter((_, i) => !isGone(names[i | 1] ?? null));
  // Damaged files can have nodes that contain themselves
  const leftKids = kids?.filter(kid => {
    const dict = toDict(kid);

    return !dict || depth > MAX_DEPTH || removeFromNameTree(dict, isGone, depth + 1);
  });

  if (left && left.length !== names?.length) {
    node.set("Names", left);
  }

  if (leftKids && leftKids.length !== kids?.length) {
    node.set("Kids", leftKids);
  }

  // The first and the last name. A node above has them from those below it
  if (node.has("Limits")) {
    const [first, last] = [leftKids?.[0], leftKids?.at(-1)].map(
      (kid, i) => toDict(kid)?.array("Limits")?.[i],
    );
    const limits = left && left.length > 0 ? [left[0], left[left.length - 2]] : [first, last];

    if (limits.every(limit => limit !== undefined)) {
      node.set("Limits", limits);
    }
  }

  return (left?.length ?? 0) > 0 || (leftKids?.length ?? 0) > 0;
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
