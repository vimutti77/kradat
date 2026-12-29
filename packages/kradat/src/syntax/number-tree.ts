/** Number trees: sorted maps from whole numbers to objects (ISO 32000-1, 7.9.7). */

import { deref, PdfDict, type PdfValue } from "./values";

/** Go through all entries. In damaged files, they can come in any order, and more than once. */
export function visitNumberTree(
  root: PdfDict | undefined,
  visit: (number: number, value: PdfValue) => void,
): void {
  // What is added while going through the nodes comes last, and each node counts only once
  const nodes = new Set(root ? [root] : []);

  for (const node of nodes) {
    const entries = node.array("Nums") ?? [];

    for (let i = 0; i + 1 < entries.length; i += 2) {
      const number = deref(entries[i]);

      if (typeof number === "number" && Number.isInteger(number)) {
        visit(number, entries[i + 1]);
      }
    }

    for (const kid of node.array("Kids") ?? []) {
      const value = deref(kid);

      if (value instanceof PdfDict) {
        nodes.add(value);
      }
    }
  }
}

/** Make a tree of a single node, from entries in order. */
export const writeNumberTree = (
  entries: ReadonlyArray<readonly [number: number, value: PdfValue]>,
): PdfDict => new PdfDict({ Nums: entries.flat() });
