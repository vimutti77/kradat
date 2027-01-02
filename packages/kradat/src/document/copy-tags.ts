/** Copies the tags of pages from one document to another (ISO 32000-1, 14.7). */

import {
  attributeSetsOf,
  isStandardType,
  kidsOf,
  MAX_MARK,
  type PdfTag,
  type TagTree,
} from "../graphics/tags";
import type { ObjectCopier } from "../syntax/copy";
import { sameValue } from "../syntax/store";
import {
  deref,
  type DictEntries,
  type PdfArray,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import type { PageCopy } from "./copy-annotations";
import { placeTags } from "./order-tags";
import type { TagPlaces } from "./tag-places";
import { divideRows, inOrder, ROW_GROUPS, rowsOf } from "./tag-tables";

/** What an element says about itself. The rest is about other elements, which can stay behind */
const OWN_KEYS = new Set([
  "T",
  "Lang",
  "Alt",
  "ActualText",
  "E",
  "AF",
  "Phoneme",
  "PhoneticAlphabet",
]);

/** Whose attributes they are: those of a standard, or of a program */
const OWNER = ["O", "NS"];

/** A page with its copy, and its number in the document that it comes from */
interface NumberedCopy extends PageCopy {
  number: number;
}

interface TagSource {
  places: TagPlaces;
  /** The one of the document */
  language: string | undefined;
}

interface TagTarget {
  tree: TagTree;
  language: string | undefined;
  /** With the copies, which have their place already */
  pages: ReadonlyArray<{ readonly dict: PdfDict }>;
}

/**
 * Copy the tags of pages that were put into another document, from its page `at` on. They come after
 * those of the page in front of them.
 */
export function copyTags(
  copies: readonly NumberedCopy[],
  source: TagSource,
  target: TagTarget,
  copier: ObjectCopier,
  at: number,
): void {
  const known = kidsOf(target.tree.root.dict).length;
  let run: PageCopy[] = [];
  let last = -1;

  for (const copy of copies) {
    // Tags keep the order that they had, but not where the pages have another one, or come again
    if (copy.number <= last) {
      new TagCopier(run, source, target, copier).copy();
      run = [];
    }

    run.push(copy);
    last = copy.number;
  }

  new TagCopier(run, source, target, copier).copy();

  const { tree, pages } = target;
  const kids = kidsOf(tree.root.dict);

  if (at + copies.length < pages.length) {
    tree.setKids(tree.root.dict, kids.slice(0, known));
    placeTags(tree, pages, kids.slice(known), at, at + copies.length);
  }
}

/** Copies the tags of some pages, each of them once. */
class TagCopier {
  private readonly pages: Map<PdfDict, PageParts>;
  /** The elements that have something on these pages, and where in them it is */
  private readonly wanted: ReadonlyMap<PdfDict, ReadonlySet<number>>;
  /** What the names of elements became */
  private readonly names = new Map<string, string>();
  /** Attributes that have names of elements */
  private readonly references: PdfDict[] = [];
  /** The cells of rows that need some from above, which stay behind with their own row */
  private readonly cells = new Map<PdfDict, PdfDict[]>();
  /** How many rows a cell takes, if some of them stay behind */
  private readonly heights = new Map<PdfDict, number>();

  constructor(
    pages: readonly PageCopy[],
    private readonly source: TagSource,
    private readonly target: TagTarget,
    private readonly copier: ObjectCopier,
  ) {
    const { tree } = source.places;

    this.pages = new Map(
      pages.map(page => [page.from, new PageParts(page, tree, target.tree, copier)]),
    );
    this.wanted = source.places.on(this.pages.keys());
  }

  copy(): void {
    const { source, target } = this;
    const { root } = target.tree;
    const top = source.places.tree.dict;
    let above = root;

    for (const element of this.partsOf(top).map(toDict)) {
      if (!element) {
        continue;
      }

      const isDocument = this.typeOf(element) === "Document";
      const language = (isDocument ? element.text("Lang") : undefined) ?? source.language;

      if (!language || language === target.language) {
        above = root;
      } else if (above === root || above.dict.text("Lang") !== language) {
        above = root.addElement("Part", { Lang: PdfString.ofText(language) });
      }

      // There is a document already for what is in this one
      if (isDocument) {
        this.fill(element, above);
      } else {
        this.copyElement(element, above);
      }
    }

    this.finishReferences();
  }

  private typeOf(element: PdfDict): string | undefined {
    return this.source.places.tree.typeOf(element);
  }

  /** What is in an element, without what belongs only to other pages. */
  private partsOf(element: PdfDict): PdfValue[] {
    const { places } = this.source;
    const cells = this.cells.get(element);

    if (cells) {
      return cells;
    }

    const kids = kidsOf(element);
    const type = this.typeOf(element);
    const wanted = this.wanted.get(element) ?? new Set<number>();

    // A row needs all of its cells, also those that are on another page
    if (type === "TR") {
      return kids.filter((kid, i) => wanted.has(i) || places.isAt(toDict(kid)!, element, i));
    }

    // Cells can go on in rows that have none of their own
    const all = new Set([...wanted, ...(ROW_GROUPS.has(type) ? places.emptyIn(element) : [])]);

    return [...all].sort((a, b) => a - b).map(i => kids[i]);
  }

  /** Find out what the cells become that take several rows, if only some of these rows come along. */
  private divideCells(table: PdfDict): void {
    const { places } = this.source;
    const before = places.table(table);

    if (before.tall.length === 0) {
      return;
    }

    const { heights, added } = divideRows(
      rowsOf(table, places.tree, element => this.partsOf(element)),
      before,
    );

    heights.forEach((height, cell) => this.heights.set(cell, height));

    for (const [row, cells] of added) {
      const own = this.partsOf(row).flatMap(part => toDict(part) ?? []);

      this.cells.set(row, inOrder([...own, ...cells], before));
    }
  }

  private copyElement(from: PdfDict, above: PdfTag): void {
    const { copier, target } = this;
    const { tree } = target;
    const entries: DictEntries = { A: this.attributesOf(from) };
    const id = from.text("ID");
    const own = from.name("S") ?? "Span";
    const known = this.typeOf(from);
    // Names that a program made up mean nothing in another document. Those of a namespace do, but
    // only programs that know PDF 2.0 look there
    const isOwn =
      from.has("NS") && (known === undefined || isStandardType(own) || tree.addRole(own, known));

    // Rows need all of their cells, also those on pages that do not come along. What these cells say stays there
    const isEmpty = this.source.places.isOnOthers(from, this.wanted);

    for (const [key, value] of from.entries()) {
      if (OWN_KEYS.has(key) && (key === "Lang" || !isEmpty)) {
        entries[key] = copier.copy(value);
      }
    }

    if (isOwn) {
      entries.NS = tree.addNamespace(copier.copy(from.raw("NS")!));
    }

    const tag = above.addElement(isOwn ? own : (known ?? own), entries);

    if (id !== undefined) {
      const name = tree.addName(id, tag.ref);

      this.names.set(id, name);
      tag.dict.set("ID", PdfString.ofText(name));
    }

    if (known === "Table") {
      this.divideCells(from);
    }

    this.fill(from, tag);
  }

  private fill(from: PdfDict, to: PdfTag): void {
    for (const part of this.partsOf(from)) {
      const dict = toDict(part);

      if (dict?.has("S")) {
        this.copyElement(dict, to);
      } else {
        // Only elements can be directly in the tree
        this.pages
          .get((dict?.dict("Pg") ?? from.dict("Pg"))!)
          ?.add(part, to.dict === this.target.tree.dict ? to.addElement("P") : to);
      }
    }
  }

  /** The attributes of an element, with those of its classes, which stay behind (14.7.5). */
  private attributesOf(element: PdfDict): PdfValue | undefined {
    const { own, ofClasses } = attributeSetsOf(element, this.source.places.tree.dict);
    const height = this.heights.get(element);
    const list = own.map(set => this.copier.copy(set));

    for (const from of ofClasses) {
      // What the element says itself counts more than what its classes say
      const same = own.filter(set =>
        OWNER.every(key => sameValue(from.raw(key) ?? null, set.raw(key) ?? null)),
      );
      const entries = from.entries().filter(([key]) => !same.some(set => set.has(key)));

      if (entries.length > 0) {
        const set = new PdfDict();

        for (const [key, value] of from.entries()) {
          if (OWNER.includes(key) || entries.some(([wanted]) => wanted === key)) {
            set.set(key, this.copier.copy(value));
          }
        }

        list.push(set);
      }
    }

    for (const set of list) {
      if (height !== undefined && set.has("RowSpan")) {
        set.set("RowSpan", height === 1 ? undefined : height);
      }
    }

    this.references.push(...list.filter(set => set.has("Headers")));

    return list.length > 1 ? list : list[0];
  }

  /** Let cells name the titles of their rows and columns as they are called now (14.8.5.7). */
  private finishReferences(): void {
    for (const attributes of this.references) {
      const headers = [attributes.get("Headers") ?? null].flat().flatMap(item => {
        const id = deref(item);
        const name = id instanceof PdfString ? this.names.get(id.text) : undefined;

        return name === undefined ? [] : [PdfString.ofText(name)];
      });

      attributes.set("Headers", headers.length > 0 ? headers : undefined);
    }
  }
}

/** Whether an object on a page leads to tags, for its parts or as a whole */
const hasTags = (dict: PdfDict): boolean => dict.has("StructParents") || dict.has("StructParent");

/** Puts the parts of a page into tags, and says on the page which tags these are (14.7.4). */
class PageParts {
  /** The tags of the parts, by what they were in: a page and an object on it can share a list */
  private readonly lists = new Map<PdfArray | PdfDict, { number: number; tags: PdfArray }>();
  /** The page, and the objects on it that have parts in tags */
  private readonly owners = new Set<PdfDict>();
  private lazyAnnotations: Map<PdfDict, PdfValue> | undefined;
  /** What stands for objects that another page has already, if this is a second copy of a page */
  private ownObjects: Map<PdfValue, PdfRef | undefined> | undefined;

  constructor(
    private readonly page: PageCopy,
    private readonly source: TagTree,
    private readonly target: TagTree,
    private readonly copier: ObjectCopier,
  ) {}

  add(kid: PdfValue, to: PdfTag): void {
    const { page } = this;
    const part = toDict(kid);

    if (part?.has("Obj")) {
      this.addObject(part, to);

      return;
    }

    const number = part ? part.number("MCID") : deref(kid);
    // The object that it is in, if it is not in the page itself
    const old = part?.raw("Stm");
    const from = toDict(old);
    const owner = old instanceof PdfRef ? this.ownCopyOf(old) : undefined;
    const copy = toDict(owner);

    if (!isMark(number) || (old && !copy)) {
      return;
    }

    const ofPage = this.listFor(page.from, page.dict);
    const list = from && copy ? this.listFor(from, copy) : ofPage;

    if (!this.target.setParent(list, number, to.ref)) {
      return;
    }

    // PDF.js takes the numbers in an object for those of the page. So it has to find them there, and the page cannot give
    // this one to something new
    if (list !== ofPage && (ofPage[number] ?? null) === null) {
      this.target.setParent(ofPage, number, to.ref);
    }

    if (!to.dict.has("Pg")) {
      to.dict.set("Pg", page.ref);
    }

    to.push(
      !owner && to.dict.raw("Pg") === page.ref
        ? number
        : new PdfDict({ Type: PdfName.of("MCR"), Pg: page.ref, Stm: owner, MCID: number }),
    );
  }

  /** What stands for an object with tags in it. No two pages can share one (14.7.4.4). */
  private ownCopyOf(old: PdfRef): PdfValue | undefined {
    const copy = this.copier.copyOf(old);
    const dict = toDict(copy);

    if (dict && hasTags(dict) && !this.owners.has(dict) && !this.ownObjects) {
      this.ownObjects = new Map();
      this.divideObjects(this.page.dict, this.ownObjects);
    }

    return this.ownObjects?.get(copy ?? null) ?? copy;
  }

  /** Give a page, or an object on it, objects of its own if they have tags. */
  private divideObjects(owner: PdfDict, copies: Map<PdfValue, PdfRef | undefined>): boolean {
    const resources = owner.dict("Resources");
    const objects = resources?.dict("XObject")?.clone();
    let isChanged = false;

    for (const [name, ref] of objects?.entries() ?? []) {
      const object = deref(ref);

      if (!copies.has(ref) && object instanceof PdfStream) {
        const dict = object.dict.clone();

        // Damaged files can have objects that contain themselves
        copies.set(ref, undefined);

        if (this.divideObjects(dict, copies) || hasTags(dict)) {
          dict.delete("StructParents");
          dict.delete("StructParent");
          copies.set(ref, this.copier.to.add(new PdfStream(dict, object.data)));
        }
      }

      const copy = copies.get(ref);

      if (copy) {
        objects!.set(name, copy);
        isChanged = true;
      }
    }

    if (isChanged) {
      owner.set("Resources", resources!.clone().set("XObject", objects));
    }

    return isChanged;
  }

  /** Put a link, a field, a comment or a picture into a tag (14.7.4.3). */
  private addObject(part: PdfDict, to: PdfTag): void {
    const { annotations, copier, page, target } = this;
    const old = part.raw("Obj");
    const from = deref(old);
    const copy =
      from instanceof PdfDict
        ? annotations.get(from)
        : from instanceof PdfStream && old instanceof PdfRef
          ? this.ownCopyOf(old)
          : undefined;
    const dict = toDict(copy);

    if (copy) {
      to.push(new PdfDict({ Type: PdfName.of("OBJR"), Pg: page.ref, Obj: copy }));
    }

    if (dict) {
      dict.set("StructParent", target.addParents(to.ref));
      this.owners.add(dict);
    }
  }

  /** What stands for the annotations of the page. */
  private get annotations(): Map<PdfDict, PdfValue> {
    if (!this.lazyAnnotations) {
      const { dict, from } = this.page;
      const copies = dict.array("Annots") ?? [];

      this.lazyAnnotations = new Map(
        (from.array("Annots") ?? [])
          .map(deref)
          .filter(annotation => annotation instanceof PdfDict)
          .map((annotation, i) => [annotation, copies[i]]),
      );
    }

    return this.lazyAnnotations;
  }

  private listFor(from: PdfDict, to: PdfDict): PdfArray {
    const known = this.source.knownParentsOf(from);
    const key = known ?? from;
    let list = this.lists.get(key);

    if (!list) {
      const tags: PdfArray = [];

      if (known) {
        this.target.expect(known);
      }

      list = { number: this.target.addParents(tags), tags };
      this.lists.set(key, list);
    }

    to.set("StructParents", list.number);
    this.owners.add(to);

    return list.tags;
  }
}

/** Whether a value can be the number of a part. That of damaged files can be anything. */
const isMark = (value: PdfValue | undefined): value is number =>
  Number.isInteger(value) && Number(value) >= 0 && Number(value) < MAX_MARK;
