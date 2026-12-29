/** Copies the tags of pages from one document to another (ISO 32000-1, 14.7). */

import { kidsOf, MAX_MARK, type PdfTag, standardType, type TagTree } from "../graphics/tags";
import type { ObjectCopier } from "../syntax/copy";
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
import { MAX_DEPTH, type TagPlaces } from "./tag-places";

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
/** Rows are in these */
const ROW_GROUPS = new Set<string | undefined>(["Table", "THead", "TBody", "TFoot"]);
/** What only puts others together, so that something else can come between them */
const GROUPS = new Set<string | undefined>(["Document", "Part", "Art", "Sect", "Div"]);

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

  if (at + copies.length < target.pages.length) {
    moveTags(target, known, at, at + copies.length);
  }
}

/** Copies the tags of some pages, each of them once. */
class TagCopier {
  private readonly pages: Map<PdfDict, PageParts>;
  /** The elements that have something on these pages, and where in them it is */
  private readonly wanted: ReadonlyMap<PdfDict, ReadonlySet<number>>;
  private readonly roles: PdfDict | undefined;
  /** What the names of elements became */
  private readonly names = new Map<string, string>();
  /** Attributes that have names of elements */
  private readonly references: PdfDict[] = [];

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
    this.roles = tree.dict.dict("RoleMap");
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
    return standardType(element, this.roles);
  }

  /** What is in an element, without what belongs only to other pages. */
  private partsOf(element: PdfDict): PdfValue[] {
    const { places } = this.source;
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

  private copyElement(from: PdfDict, above: PdfTag): void {
    const { copier, target } = this;
    const namespace = from.raw("NS");
    const entries: DictEntries = { A: this.attributesOf(from) };
    const id = from.text("ID");

    for (const [key, value] of from.entries()) {
      if (OWN_KEYS.has(key)) {
        entries[key] = copier.copy(value);
      }
    }

    if (namespace) {
      entries.NS = target.tree.addNamespace(copier.copy(namespace));
    }

    // Names that a program made up mean nothing in another document. Those of a namespace do
    const type = (namespace ? undefined : this.typeOf(from)) ?? from.name("S") ?? "Span";
    const tag = above.addElement(type, entries);

    if (id !== undefined) {
      const name = target.tree.addName(id, tag.ref);

      this.names.set(id, name);
      tag.dict.set("ID", PdfString.ofText(name));
    }

    this.fill(from, tag);
  }

  private fill(from: PdfDict, to: PdfTag): void {
    for (const part of this.partsOf(from)) {
      const dict = toDict(part);

      if (dict?.has("S")) {
        this.copyElement(dict, to);
      } else {
        this.pages.get((dict?.dict("Pg") ?? from.dict("Pg"))!)?.add(part, to);
      }
    }
  }

  /** The attributes of an element, with those of its classes, which stay behind (14.7.5). */
  private attributesOf(element: PdfDict): PdfValue | undefined {
    const { copier, source } = this;

    if (!element.has("A") && !element.has("C")) {
      return undefined;
    }

    const classes = source.places.tree.dict.dict("ClassMap");
    const ofClasses = [element.get("C") ?? null]
      .flat()
      .map(deref)
      .map(name => (name instanceof PdfName ? classes?.get(name.text) : undefined));
    const sets = new Map<string, PdfDict>();

    for (const item of [element.get("A"), ...ofClasses].flat()) {
      const from = deref(item);

      if (!(from instanceof PdfDict)) {
        // The number of a version
        continue;
      }

      const owner = from.name("O") ?? "";
      const set = sets.get(owner) ?? new PdfDict();

      sets.set(owner, set);

      for (const [key, value] of from.entries()) {
        // What the element says itself counts more than what its classes say
        if (!set.has(key)) {
          set.set(key, copier.copy(value));
        }
      }
    }

    const list = [...sets.values()];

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
    const owner = old instanceof PdfRef ? this.ownCopyOf(old) : undefined;

    if (!isMark(number) || (old && !owner)) {
      return;
    }

    const ofPage = this.listFor(page.from, page.dict);
    const list = old && owner ? this.listFor(toDict(old)!, toDict(owner)!) : ofPage;

    while (list.length < number) {
      list.push(null);
    }

    list[number] = to.ref;

    if (to !== this.target.root && !to.dict.has("Pg")) {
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

    if (dict?.has("StructParents") && !this.owners.has(dict) && !this.ownObjects) {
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

        if (this.divideObjects(dict, copies) || dict.has("StructParents")) {
          dict.delete("StructParents");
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
          ? copier.copyOf(old)
          : undefined;

    if (copy) {
      to.push(new PdfDict({ Type: PdfName.of("OBJR"), Pg: page.ref, Obj: copy }));
      toDict(copy)?.set("StructParent", target.addParents(to.ref));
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
    const key = this.source.knownParentsOf(from) ?? from;
    let list = this.lists.get(key);

    if (!list) {
      const tags: PdfArray = [];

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

/** Move the tags in the root from `known` on to where their pages are, which are `from` to `to`. */
function moveTags({ tree, pages }: TagTarget, known: number, from: number, to: number): void {
  const { root } = tree;
  const all = kidsOf(root.dict);
  const added = all.slice(known);
  const numbers = new Map(pages.map(({ dict }, i) => [dict, i]));
  let next = new Set<PdfDict>();

  for (let i = to; i < pages.length && next.size === 0; i++) {
    next = withParents(tree.knownParentsOf(pages[i].dict) ?? []);
  }

  if (added.length === 0 || next.size === 0) {
    return;
  }

  let parent = root.dict;
  let kids = all.slice(0, known);
  let index = 0;

  root.dict.set("K", kids);

  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    index = kids.findIndex(kid => next.has(toDict(kid)!));

    const element = toDict(kids[index]);
    const page = element && firstPage(element);

    if (!element) {
      index = kids.length;
      break;
    }

    if (!page || !(numbers.get(page)! < from)) {
      break;
    }

    // It begins before the new pages, and ends behind them
    if (!GROUPS.has(standardType(element, tree.dict.dict("RoleMap")))) {
      index++;
      break;
    }

    parent = element;
    kids = kidsOf(element);
  }

  parent.set("K", [...kids.slice(0, index), ...added, ...kids.slice(index)]);

  for (const element of added.map(toDict)) {
    if (element?.has("S")) {
      element.set("P", tree.objects.refOf(parent) ?? tree.objects.add(parent));
    }
  }
}

/** Elements, and all that they are in. */
function withParents(elements: PdfArray): Set<PdfDict> {
  const found = new Set<PdfDict>();

  for (const item of elements) {
    for (let dict = toDict(item); dict && !found.has(dict); dict = dict.dict("P")) {
      found.add(dict);
    }
  }

  return found;
}

/** The page that an element begins on. */
function firstPage(element: PdfDict, depth = 0): PdfDict | undefined {
  for (const kid of depth < MAX_DEPTH ? kidsOf(element) : []) {
    const dict = toDict(kid);
    const page = dict?.has("S")
      ? firstPage(dict, depth + 1)
      : (dict?.dict("Pg") ?? element.dict("Pg"));

    if (page) {
      return page;
    }
  }

  return undefined;
}
