/** Finding names in trees, also in damaged ones. */

import { describe, expect, it } from "bun:test";

import { findInNameTree, readNameTree, writeNameTree } from "./name-tree";
import { ObjectStore } from "./store";
import { PdfDict, PdfString, type PdfValue } from "./values";

const text = (value: string): PdfString => PdfString.ofText(value);

/** A node with these names, each with its place in the list as the value */
const leaf = (names: readonly string[], limits?: readonly string[]): PdfDict =>
  new PdfDict({
    Limits: limits?.map(text),
    Names: names.flatMap((name, i): PdfValue[] => [text(name), i]),
  });

describe("names", () => {
  it("are found at all places of a tree", () => {
    const names = Array.from({ length: 5000 }, (_, i) => `ชื่อ ${i}`);
    const tree = writeNameTree(ObjectStore.create(), new Map(names.map((name, i) => [name, i])));

    expect(readNameTree(tree).size).toBe(5000);
    expect(names.every((name, i) => findInNameTree(tree, text(name)) === i)).toBe(true);

    for (const other of ["", "a", "ชื่อ", "ชื่อ 5000", "ฮ"]) {
      expect(findInNameTree(tree, text(other))).toBeUndefined();
    }
  });

  it("are found in trees that are not in order", () => {
    const find = (tree: PdfDict | undefined, name: string) => findInNameTree(tree, text(name));

    expect(find(leaf(["c", "a", "b"]), "a")).toBe(1);
    expect(find(leaf(["c", "a", "b"]), "c")).toBe(0);
    expect(find(undefined, "a")).toBeUndefined();
    expect(find(new PdfDict(), "a")).toBeUndefined();

    // Wrong limits, none, and a node that contains itself
    const tree = new PdfDict();

    tree.set("Kids", [leaf(["a", "b"], ["x", "x"]), leaf(["c"]), tree, null, leaf(["d"], [])]);
    expect(["a", "b", "c", "d", "e"].map(name => find(tree, name))).toEqual([
      ...[0, 1, 0, 0, undefined],
    ]);

    // The same name in another encoding
    const wide = new PdfString(new Uint8Array([0xfe, 0xff, 0, 0x61]));

    expect(findInNameTree(leaf(["a"]), wide)).toBe(0);
  });
});
