/** The tree that holds the pages (ISO 32000-1, 7.7.3). */

import type { ObjectStore } from "../syntax/store";
import { deref, isName, PdfDict, PdfName, PdfRef, type PdfValue } from "../syntax/values";
import { PAGE_SIZES } from "./page-size";

/** Entries that a page takes from the nodes above it if it has none itself */
const INHERITABLE = ["Resources", "MediaBox", "CropBox", "Rotate"];

/** A page, and what it takes from the nodes above */
export interface PageEntry {
  ref: PdfRef;
  dict: PdfDict;
  inherited: PdfDict;
}

/** A level of the tree that is being read */
interface Level {
  kids: PdfValue[];
  next: number;
  inherited: PdfDict;
  dict: PdfDict;
}

export class PageTree {
  readonly entries: PageEntry[] = [];
  /** Whether the tree can be changed in place. A damaged one is made anew instead */
  private sound = true;
  /** Where each page is. It is only made when something asks, and again after a change */
  private places: Map<PdfRef, number> | undefined;

  constructor(
    private readonly store: ObjectStore,
    private readonly catalog: PdfDict,
  ) {
    this.read();
  }

  /**
   * Where the page with a reference is, or undefined. If a damaged file has it twice, that is the first one.
   * Books have thousands of links and bookmarks that lead to as many pages.
   */
  indexOf(ref: PdfRef): number | undefined {
    if (!this.places) {
      this.places = new Map();

      for (const [index, entry] of this.entries.entries()) {
        if (!this.places.has(entry.ref)) {
          this.places.set(entry.ref, index);
        }
      }
    }

    return this.places.get(ref);
  }

  /** Add a page in front of the one that is now at this index. */
  insert(entry: PageEntry, index: number): void {
    this.places = undefined;

    const { ref, dict } = entry;
    // The new page goes next to one that is there already
    const neighbor = this.entries.at(index === 0 ? 0 : index - 1);
    const parent = (this.sound && neighbor?.dict.dict("Parent")) || this.root();
    const kids = parent.array("Kids") ?? [];
    // Most pages are added at the end, so this looks there first
    const at = neighbor && this.sound ? kids.lastIndexOf(neighbor.ref) + (index === 0 ? 0 : 1) : 0;

    this.entries.splice(index, 0, entry);

    if (!this.sound) {
      this.rebuild();

      return;
    }

    kids.splice(at, 0, ref);
    parent.set("Kids", kids);
    dict.set("Parent", this.store.refOf(parent));
    this.shield(dict, parent);
    this.count(parent, 1);
  }

  remove(index: number): PageEntry {
    this.places = undefined;

    const [entry] = this.entries.splice(index, 1);

    this.settle(entry);

    if (!this.sound) {
      this.rebuild();

      return entry;
    }

    let parent = entry.dict.dict("Parent");
    let child = entry.ref;

    this.count(parent, -1);

    // Take away nodes that are empty now, too
    while (parent) {
      const kids = parent.array("Kids") ?? [];

      kids.splice(kids.indexOf(child), 1);

      const ref = this.store.refOf(parent);
      const above = parent.dict("Parent");

      if (kids.length > 0 || !above || !ref) {
        break;
      }

      child = ref;
      parent = above;
    }

    entry.dict.delete("Parent");

    return entry;
  }

  /** Make a damaged tree anew, for files that are written anew. */
  repair(): void {
    if (!this.sound) {
      this.rebuild();
    }
  }

  /** Put what a page takes from above into the page itself. */
  settle(entry: PageEntry): void {
    for (const [key, value] of entry.inherited.entries()) {
      if (!entry.dict.has(key)) {
        entry.dict.set(key, value);
      }
    }

    entry.inherited = new PdfDict();
  }

  /** Give each page the resources that it takes from above, so that they can differ. */
  divideResources(): void {
    const seen = new Set<PdfDict>();

    for (const entry of this.entries) {
      this.settle(entry);

      for (let node = entry.dict.dict("Parent"); node && !seen.has(node);) {
        seen.add(node);
        node.delete("Resources");
        node = node.dict("Parent");
      }
    }
  }

  private root(): PdfDict {
    let root = this.catalog.dict("Pages");

    if (!root) {
      root = new PdfDict({ Type: PdfName.of("Pages"), Kids: [], Count: 0 });
      this.catalog.set("Pages", this.store.add(root));
    }

    return root;
  }

  private read(): void {
    // Documents can have no pages. But if the tree is damaged, they can be there anyway
    const isEmpty = this.catalog.dict("Pages")?.array("Kids")?.length === 0;
    const root = this.root();

    if (!root.has("Kids") && isPage(root)) {
      // The catalog names a page instead of the tree
      this.addEntry(this.catalog.raw("Pages") ?? null, root, new PdfDict());
      this.sound = false;

      return;
    }

    const seen = new Set<PdfDict>([root]);
    const levels: Level[] = [this.level(root, new PdfDict())];

    for (let level = levels.at(-1); level; level = levels.at(-1)) {
      if (level.next === level.kids.length) {
        levels.pop();
        continue;
      }

      const raw = level.kids[level.next++];
      const dict = deref(raw);

      if (!(dict instanceof PdfDict) || seen.has(dict) || !(raw instanceof PdfRef)) {
        // Nothing, a circle, or a page that is there twice
        this.sound = false;
      }

      if (!(dict instanceof PdfDict)) {
        continue;
      }

      if (dict.dict("Parent") !== level.dict) {
        this.sound = false;
      }

      if (dict.has("Kids") && !isName(dict.raw("Type"), "Page")) {
        if (!seen.has(dict)) {
          seen.add(dict);
          levels.push(this.level(dict, level.inherited));
        }
      } else {
        seen.add(dict);
        this.addEntry(raw, dict, level.inherited);
      }
    }

    if (this.entries.length === 0 && !isEmpty) {
      this.findLost();
    }

    this.sound &&= root.number("Count") === this.entries.length;
  }

  /** Find the pages that the tree does not lead to. */
  private findLost(): void {
    for (const num of this.store.numbers()) {
      const dict = this.store.get(num);

      if (dict instanceof PdfDict && isName(dict.raw("Type"), "Page")) {
        const above: PdfDict[] = [];

        for (let node = dict.dict("Parent"); node && !above.includes(node);) {
          above.push(node);
          node = node.dict("Parent");
        }

        this.addEntry(
          this.store.ref(num),
          dict,
          above.reduceRight(
            (inherited, node) => this.level(node, inherited).inherited,
            new PdfDict(),
          ),
        );
        this.sound = false;
      }
    }
  }

  private level(dict: PdfDict, above: PdfDict): Level {
    const inherited = above.clone();

    for (const key of INHERITABLE) {
      if (dict.get(key) !== undefined) {
        inherited.set(key, dict.raw(key));
      }
    }

    return { kids: [...(dict.array("Kids") ?? [])], next: 0, inherited, dict };
  }

  private addEntry(raw: PdfValue, dict: PdfDict, inherited: PdfDict): void {
    const known = this.store.refOf(dict);
    // Not that of a stream whose dictionary looks like a page
    const ref = known ?? (deref(raw) === dict && raw instanceof PdfRef ? raw : undefined);

    this.entries.push({ ref: ref ?? this.store.add(dict), dict, inherited });
  }

  /** Keep a new page from taking entries that were not meant for it. */
  private shield(page: PdfDict, parent: PdfDict): void {
    const nodes = new Set<PdfDict>();

    for (let node: PdfDict | undefined = parent; node && !nodes.has(node);) {
      nodes.add(node);
      node = node.dict("Parent");
    }

    // Damaged files can have a page without a size, which viewers show with the most common one
    if (
      !page.has("MediaBox") &&
      [...nodes].some(node => node.has("MediaBox") || node.has("CropBox"))
    ) {
      page.set("MediaBox", [0, 0, ...PAGE_SIZES.letter]);
    }

    for (const node of nodes) {
      if (node.has("Rotate") && !page.has("Rotate")) {
        page.set("Rotate", 0);
      }

      if (node.has("CropBox") && !page.has("CropBox")) {
        page.set("CropBox", page.raw("MediaBox"));
      }

      if (node.has("Resources") && !page.has("Resources")) {
        page.set("Resources", new PdfDict());
      }
    }
  }

  private count(from: PdfDict | undefined, change: number): void {
    const seen = new Set<PdfDict>();

    for (let node = from; node && !seen.has(node); node = node.dict("Parent")) {
      seen.add(node);
      node.set("Count", (node.number("Count") ?? 0) + change);
    }
  }

  /** Make a new tree with a single level. */
  private rebuild(): void {
    const seen = new Set<PdfDict>();
    const root = new PdfDict({ Type: PdfName.of("Pages") });
    const rootRef = this.store.add(root);

    // Pages that are there twice get references of their own
    this.places = undefined;

    for (const entry of this.entries) {
      this.settle(entry);

      if (seen.has(entry.dict)) {
        entry.dict = entry.dict.clone();
        entry.ref = this.store.add(entry.dict);
      }

      seen.add(entry.dict);
      entry.dict.set("Type", PdfName.of("Page")).set("Parent", rootRef);
    }

    root.set(
      "Kids",
      this.entries.map(({ ref }) => ref),
    );
    root.set("Count", this.entries.length);
    this.catalog.set("Pages", rootRef);
    this.sound = true;
  }
}

/** Whether this looks like a page. Some have no type, or a wrong one. */
const isPage = (dict: PdfDict): boolean =>
  isName(dict.raw("Type"), "Page") || dict.has("Contents") || dict.has("MediaBox");
