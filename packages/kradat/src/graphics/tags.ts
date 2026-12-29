/**
 * Tags say what the parts of a page are: a title, a paragraph, a cell of a table. Screen readers need
 * them, and programs that show the text in another way (ISO 32000-1, 14.7 and 14.8).
 */

import { PdfError } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import {
  deref,
  type DictEntries,
  type PdfArray,
  PdfDict,
  PdfName,
  PdfRef,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import type { ContentWriter } from "./content";
import type { Pending } from "./context";
import { type Box, boxAround, boxFromArray, boxToArray, Matrix } from "./matrix";

/** The names are those of HTML. `label` is what stands in front of an item of a list. */
export type TagName =
  | "section"
  | "div"
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "h5"
  | "h6"
  | "p"
  | "blockquote"
  | "ul"
  | "ol"
  | "li"
  | "label"
  | "table"
  | "caption"
  | "thead"
  | "tbody"
  | "tfoot"
  | "tr"
  | "th"
  | "td"
  | "figure"
  | "span"
  | "a"
  | "code";

/** A tag with more than its name. */
export interface TagOptions {
  name: TagName;
  /** The language, if it is not the one of the document, such as `th` */
  language?: string;
  /** For `th`: what it is the title of. Defaults to `column` */
  scope?: "column" | "row";
  /** For `th` and `td`: how many columns they take. Defaults to 1 */
  colSpan?: number;
  /** For `th` and `td`: how many rows they take. Defaults to 1 */
  rowSpan?: number;
}

/**
 * What a drawing is. An `artifact` is something that screen readers leave out, such as a line or
 * the number of the page. Use a `PdfTag` for what is drawn in several parts, or on several pages.
 */
export type Tag = TagName | "artifact" | TagOptions | PdfTag;

export interface TaggedOptions {
  /** What it is for screen readers. Only documents with tags have that */
  tag?: Tag;
  /** What a picture shows, in words. Without it, screen readers leave the picture out */
  alt?: string;
}

/** What is drawn: text, a picture, a shape, or several things together */
export type DrawingKind = "text" | "picture" | "shape" | "group";

interface Kind {
  /** Its name in PDF files (14.8.4) */
  type: string;
  /** The only tags that it can be in. Others can be everywhere but in those of `STRICT` */
  inside?: readonly TagName[];
  /** What text in it is, if it cannot have text of its own */
  text?: TagName;
}

const LISTS = ["ul", "ol"] as const;
const ROWS = ["table", "thead", "tbody", "tfoot"] as const;

const KINDS: Record<TagName, Kind> = {
  section: { type: "Sect", text: "p" },
  div: { type: "Div", text: "p" },
  h1: { type: "H1" },
  h2: { type: "H2" },
  h3: { type: "H3" },
  h4: { type: "H4" },
  h5: { type: "H5" },
  h6: { type: "H6" },
  p: { type: "P" },
  blockquote: { type: "BlockQuote", text: "p" },
  ul: { type: "L", text: "li" },
  ol: { type: "L", text: "li" },
  li: { type: "LI", inside: LISTS },
  label: { type: "Lbl", inside: ["li"] },
  table: { type: "Table", text: "p" },
  caption: { type: "Caption", inside: ["table", ...LISTS] },
  thead: { type: "THead", inside: ["table"], text: "p" },
  tbody: { type: "TBody", inside: ["table"], text: "p" },
  tfoot: { type: "TFoot", inside: ["table"], text: "p" },
  tr: { type: "TR", inside: ROWS, text: "td" },
  th: { type: "TH", inside: ["tr"] },
  td: { type: "TD", inside: ["tr"] },
  figure: { type: "Figure" },
  span: { type: "Span" },
  a: { type: "Link" },
  code: { type: "Code" },
};

/** What has only the tags that name it in `inside` */
const STRICT: ReadonlySet<TagName | undefined> = new Set<TagName>([...LISTS, ...ROWS, "tr"]);

/**
 * More parts than any page has. The numbers of damaged files can be much higher, and each of those
 * below takes space in a list.
 */
export const MAX_MARK = 1_000_000;

/** Entries that say what is there in other words, or in a file (14.9). PDF 2.0 has two of them */
export const WORDS = ["AF", "ActualText", "Alt", "E", "Phoneme"];
/** Elements that are nothing without their annotation */
const FOR_ANNOTATIONS = new Set(["Annot", "Form", "Link"]);

/** A part of the structure of a document. */
export class PdfTag {
  /** What an item of a list says, without its label (14.8.4.3.3) */
  private lazyBody: PdfTag | undefined;

  /** @internal */
  constructor(
    /** @internal */
    readonly tree: TagTree,
    /** The object of the tag, for what this class does not cover */
    readonly dict: PdfDict,
    readonly ref: PdfRef,
    /** Undefined for the document itself */
    readonly name?: TagName,
  ) {}

  /** Add a tag inside of this one, behind those that it has. */
  add(tag: TagName | TagOptions): PdfTag {
    const options = typeof tag === "string" ? { name: tag } : tag;
    const { name, language: lang } = options;

    if (!Object.hasOwn(KINDS, name)) {
      throw new PdfError("invalid-use", `There is no tag "${name}"`);
    }

    if (this.name === "li" && name !== "label") {
      return this.body.add(options);
    }

    const { type, inside } = KINDS[name];

    if (inside && !inside.some(other => other === this.name)) {
      const names = inside.map(other => `"${other}"`).join(" or ");

      throw new PdfError("invalid-use", `The tag "${name}" has to be in ${names}`);
    }

    if (!inside) {
      this.checkContent(`The tag "${name}"`);
    }

    const Lang = lang === undefined ? undefined : PdfString.ofText(lang);

    return this.addElement(type, { Lang, A: attributesOf(options) }, name);
  }

  /** @internal Add an element for an annotation that is in this tag. */
  forAnnotation(type: string): PdfTag {
    if (type === "Link") {
      return this.name === "a" ? this : this.add("a");
    }

    if (this.name === "li") {
      return this.body.forAnnotation(type);
    }

    this.checkContent("An annotation");

    return this.addElement(type === "Widget" ? "Form" : "Annot");
  }

  /** @internal Add an element of a type for which callers have no name. */
  addElement(type: string, entries: DictEntries = {}, name?: TagName): PdfTag {
    const { objects } = this.tree;
    const dict = new PdfDict({
      Type: PdfName.of("StructElem"),
      S: PdfName.of(type),
      P: this.ref,
      ...entries,
    });
    const ref = objects.add(dict);

    this.push(ref);

    return new PdfTag(this.tree, dict, ref, name);
  }

  /** @internal The tag for something that is drawn in this one. Undefined for decoration. */
  tagFor({ tag, alt }: TaggedOptions, kind: DrawingKind): PdfTag | undefined {
    if (tag === "artifact") {
      return undefined;
    }

    const own =
      tag instanceof PdfTag
        ? this.tree.own(tag)
        : tag !== undefined || alt !== undefined
          ? this.add(tag ?? "figure")
          : undefined;

    // Pictures and lines say nothing without words
    if (!own && (kind === "picture" || kind === "shape") && this.name !== "figure") {
      return undefined;
    }

    const result = own ?? this;

    if (alt !== undefined) {
      result.dict.set("Alt", PdfString.ofText(alt));
    }

    return kind === "text" ? result.forText : result;
  }

  /** @internal Add what the element is made of: other elements, and parts of pages (14.7.2) */
  push(kid: PdfValue): void {
    const { dict, tree } = this;
    const kids = dict.get("K");

    if (Array.isArray(kids)) {
      kids.push(kid);
    } else {
      dict.set("K", kids === undefined ? [kid] : [dict.raw("K")!, kid]);
    }

    tree.restore(this);
  }

  private checkContent(what: string): void {
    if (STRICT.has(this.name)) {
      throw new PdfError("invalid-use", `${what} cannot be directly in "${this.name}"`);
    }
  }

  /** The tag for text that is drawn in this one */
  private get forText(): PdfTag {
    if (this.name === "li") {
      return this.body;
    }

    const text = this.name ? KINDS[this.name].text : this === this.tree.root ? "p" : undefined;

    return text ? this.add(text).forText : this;
  }

  private get body(): PdfTag {
    return (this.lazyBody ??= this.addElement("LBody"));
  }
}

/** What only some tags have (14.8.5) */
function attributesOf(options: TagOptions): PdfDict | undefined {
  const { name, scope = "column", colSpan = 1, rowSpan = 1 } = options;

  if (name === "ul" || name === "ol") {
    return new PdfDict({
      O: PdfName.of("List"),
      ListNumbering: PdfName.of(name === "ul" ? "Disc" : "Decimal"),
    });
  }

  if (name !== "th" && (name !== "td" || (colSpan === 1 && rowSpan === 1))) {
    return undefined;
  }

  return new PdfDict({
    O: PdfName.of("Table"),
    Scope: name === "th" ? PdfName.of(scope === "row" ? "Row" : "Column") : undefined,
    ColSpan: colSpan === 1 ? undefined : colSpan,
    RowSpan: rowSpan === 1 ? undefined : rowSpan,
  });
}

/** Marks the parts of a page that have a tag, or those of an object on it (14.7.4.2). */
export class TaggedContent {
  /** From the units of the page to those of the file */
  matrix = Matrix.identity;
  /** The elements that the numbers of the parts lead to */
  private lazyParents: PdfArray | undefined;
  /** What elements have for the parts of an object */
  private readonly parts: Array<{ tag: PdfTag; part: PdfDict; number: number }> = [];
  private readonly objects: TaggedContent[] = [];

  /**
   * @param page The page, and the first number that its content does not use yet
   * @param above For the content of an object: what it is drawn in
   */
  constructor(
    private readonly tree: TagTree,
    private readonly page: { ref: PdfRef; dict: PdfDict; next: number },
    private readonly above?: TaggedContent,
  ) {}

  /** For the content of an object that is drawn here, and nowhere else. */
  inside(): TaggedContent {
    const inside = new TaggedContent(this.tree, this.page, this);

    inside.matrix = this.matrix;
    this.objects.push(inside);

    return inside;
  }

  /** Begin a part, which ends with `EMC`. Without a tag, screen readers leave it out. */
  begin(out: ContentWriter, tag: PdfTag | undefined, box: Box): void {
    if (!tag) {
      out.op("BMC", "/Artifact");

      return;
    }

    out
      .value(tag.dict.raw("S") ?? PdfName.of("Span"))
      .value(new PdfDict({ MCID: this.add(tag) }))
      .op("BDC");

    if (tag.name === "figure") {
      this.cover(tag, box);
    }
  }

  /** Say which object the parts are in, now that it is there. */
  finish(ref: PdfRef, dict: PdfDict): void {
    if (this.parts.length > 0) {
      dict.set("StructParents", this.tree.addParents(this.parents));
    }

    for (const { part } of this.parts) {
      part.set("Stm", ref);
    }
  }

  /** Forget the parts of an object that is not drawn after all. */
  discard(): void {
    for (const { tag, part, number } of this.parts) {
      tag.dict.set(
        "K",
        kidsOf(tag.dict).filter(kid => kid !== part),
      );
      this.parents[number] = null;
    }

    this.objects.forEach(object => object.discard());
  }

  /**
   * Those of the page. Its objects could have a list and numbers of their own, but PDF.js looks only
   * at the list of the page, and takes the numbers for those of the page.
   */
  private get parents(): PdfArray {
    const { above, page, tree } = this;

    return (this.lazyParents ??= above ? above.parents : tree.parentsOf(page.dict, page.next));
  }

  /** Give a number to a part that belongs to a tag. */
  private add(tag: PdfTag): number {
    const { page, above } = this;
    const number = this.parents.push(tag.ref) - 1;

    if (!tag.dict.has("Pg")) {
      tag.dict.set("Pg", page.ref);
    }

    if (!above && tag.dict.raw("Pg") === page.ref) {
      tag.push(number);
    } else {
      const part = new PdfDict({ Type: PdfName.of("MCR"), Pg: page.ref, MCID: number });

      tag.push(part);

      if (above) {
        this.parts.push({ tag, part, number });
      }
    }

    return number;
  }

  /** Say where a picture is, which it needs if it is on one page (14.8.5.4.3). */
  private cover({ dict }: PdfTag, box: Box): void {
    const layout = dict.dict("A") ?? new PdfDict({ O: PdfName.of("Layout") });
    const known = boxFromArray(layout.numbers("BBox"));
    const added = this.matrix.applyToBox(box);

    if (dict.raw("Pg") === this.page.ref) {
      layout.set(
        "BBox",
        boxToArray(known ? boxAround([...corners(known), ...corners(added)]) : added),
      );
      dict.set("A", layout);
    } else {
      dict.delete("A");
    }
  }
}

const corners = ({ x, y, width, height }: Box) => [
  { x, y },
  { x: x + width, y: y + height },
];

/** The structure of a document. */
export class TagTree implements Pending {
  private lazyRoot: PdfTag | undefined;
  /** What the numbers of pages, objects and annotations lead to (14.7.4.4) */
  private lazyNumbers: Map<number, PdfValue> | undefined;
  private nextNumber = 0;
  private readonly parentTree = new PdfDict();
  /** Whether pages or annotations were removed that elements can still have */
  private isOutdated = false;
  /** Elements that are no longer in the tree, because nothing was left of them */
  private readonly gone = new Set<PdfDict>();
  /** Parts that were taken out of pages and objects, by their numbers, and objects that are gone */
  private readonly lost = new Map<PdfDict, Set<number> | "all">();
  /** Objects that are not on some pages anymore */
  private readonly away = new Map<PdfDict, Set<PdfDict>>();

  constructor(
    readonly objects: ObjectStore,
    private readonly dict: PdfDict,
    private readonly changed: (item: Pending) => void,
  ) {}

  /** What everything else is in. */
  get root(): PdfTag {
    if (!this.lazyRoot) {
      const { dict, objects } = this;
      const known = kidsOf(dict)
        .map(toDict)
        .find(kid => kid?.name("S") === "Document");
      const refOf = (value: PdfDict) => objects.refOf(value) ?? objects.add(value);

      this.lazyRoot = known
        ? new PdfTag(this, known, refOf(known))
        : new PdfTag(this, dict, refOf(dict)).addElement("Document");
    }

    return this.lazyRoot;
  }

  /** Make sure that a tag belongs to this document. */
  own(tag: PdfTag): PdfTag {
    if (tag.tree !== this) {
      throw new PdfError("foreign-object", "The tag belongs to another document");
    }

    return tag;
  }

  /** The list of elements for a page, for numbers from `next` on. */
  parentsOf(page: PdfDict, next: number): PdfArray {
    const known = deref(this.numbers.get(page.number("StructParents") ?? -1));
    const parents = Array.isArray(known) ? known : [];

    if (parents !== known) {
      page.set("StructParents", this.addParents(parents));
    }

    while (parents.length < next) {
      parents.push(null);
    }

    this.changed(this);

    return parents;
  }

  /** Add a list of elements, or the element of an annotation. Gives the number for it. */
  addParents(parents: PdfArray | PdfRef): number {
    const { numbers, objects } = this;
    const number = this.nextNumber++;

    numbers.set(
      number,
      Array.isArray(parents) ? (objects.refOf(parents) ?? objects.add(parents)) : parents,
    );
    this.changed(this);

    return number;
  }

  /** Give an annotation of a page its place among the tags (14.7.4.3). */
  addAnnotation(
    annotation: PdfDict,
    page: { ref: PdfRef; dict: PdfDict },
    above: PdfTag = this.root,
  ): void {
    const { objects } = this;
    const tag = above.forAnnotation(annotation.name("Subtype") ?? "");

    tag.push(
      new PdfDict({
        Type: PdfName.of("OBJR"),
        Pg: page.ref,
        Obj: objects.refOf(annotation) ?? objects.add(annotation),
      }),
    );
    annotation.set("StructParent", this.addParents(tag.ref));

    // The tab key goes through them in the order of the tags
    if (!page.dict.has("Tabs")) {
      page.dict.set("Tabs", PdfName.of("S"));
    }
  }

  /** The tag of an annotation. If it has none, it gets one. */
  tagOf(annotation: PdfDict): PdfTag {
    const dict = toDict(this.numbers.get(annotation.number("StructParent") ?? -1));

    return dict
      ? new PdfTag(this, dict, this.objects.refOf(dict) ?? this.objects.add(dict))
      : this.root.forAnnotation(annotation.name("Subtype") ?? "");
  }

  /** Forget parts of a page or of an object that are gone, or the whole object. */
  lose(owner: PdfDict, numbers: ReadonlySet<number> | "all"): void {
    const known = this.lost.get(owner);

    this.lost.set(
      owner,
      numbers === "all" || known === "all" ? "all" : new Set([...(known ?? []), ...numbers]),
    );
    this.removed();
  }

  /** The elements for the parts of a page or of an object, in the order of their numbers. */
  private knownParentsOf(owner: PdfDict): PdfArray | undefined {
    const parents = deref(this.numbers.get(owner.number("StructParents") ?? -1));

    return Array.isArray(parents) ? parents : undefined;
  }

  /** Forget the words for parts of a page or of an object, and for everything that they are in. */
  forgetWords(owner: PdfDict, numbers: readonly number[]): void {
    const parents = this.knownParentsOf(owner) ?? [];

    this.forgetWordsOf(numbers.map(number => toDict(parents[number])));
  }

  /** Another object is on a page now in the place of one, or nothing. The old one can still be on others. */
  replaceObject(object: PdfDict, page: PdfDict, heir: PdfRef | undefined): void {
    const { numbers } = this;
    const parents = this.knownParentsOf(object);
    const single = numbers.get(object.number("StructParent") ?? -1);
    const elements = [...new Set([...(parents ?? []), single].map(toDict))].filter(
      element => element !== undefined,
    );
    const next = toDict(heir);

    if (elements.length === 0) {
      return;
    }

    if (single !== undefined) {
      this.forgetWordsOf(elements);
    }

    if (!heir || !next) {
      this.away.set(object, (this.away.get(object) ?? new Set()).add(page));
      this.removed();

      return;
    }

    if (parents) {
      next.set("StructParents", this.addParents([...parents]));
    } else if (single instanceof PdfRef) {
      next.set("StructParent", this.addParents(single));
    }

    for (const element of elements) {
      element.set(
        "K",
        kidsOf(element).map(kid => {
          const part = toDict(kid);
          const key = part?.has("Obj") ? "Obj" : "Stm";

          return part &&
            !part.has("S") &&
            toDict(part.get(key)) === object &&
            toDict(part.raw("Pg") ?? element.raw("Pg")) === page
            ? part.clone().set(key, heir)
            : kid;
        }),
      );
    }

    this.changed(this);
  }

  private forgetWordsOf(elements: ReadonlyArray<PdfDict | undefined>): void {
    const seen = new Set<PdfDict>();

    for (let element of elements) {
      for (; element && !seen.has(element); element = element.dict("P")) {
        seen.add(element);
        [...WORDS, "T"].forEach(key => element?.delete(key));
      }
    }
  }

  /** Remember that a page or an annotation is gone. */
  removed(): void {
    this.isOutdated = true;
    this.changed(this);
  }

  /** Put a tag back that lost all that it had, and now has something again. */
  restore({ dict, ref }: PdfTag): void {
    const parent = dict.dict("P");

    if (this.gone.delete(dict) && parent) {
      new PdfTag(this, parent, dict.ref("P") ?? this.objects.add(parent)).push(ref);
    }
  }

  /** Bring the objects of the document up to date. */
  write(): void {
    const { dict, numbers, objects } = this;

    if (this.isOutdated) {
      this.isOutdated = false;
      this.tidy(dict, new Set());
      this.forgetGone();
    }

    if (dict.dict("ParentTree") !== this.parentTree) {
      dict.set("ParentTree", objects.add(this.parentTree));
    }

    this.parentTree.set("Nums", [...numbers].sort(([a], [b]) => a - b).flat());
    dict.set("ParentTreeNextKey", this.nextNumber);
  }

  private get numbers(): Map<number, PdfValue> {
    if (!this.lazyNumbers) {
      this.lazyNumbers = new Map(numbersIn(this.dict.dict("ParentTree")));
      this.nextNumber = this.dict.number("ParentTreeNextKey") ?? 0;

      for (const number of this.lazyNumbers.keys()) {
        this.nextNumber = Math.max(this.nextNumber, number + 1);
      }
    }

    return this.lazyNumbers;
  }

  /**
   * Take away what was on pages that are gone, and annotations that are gone. Says why the element
   * itself has to go, if nothing is left of it. A cell stays if only the field in it is gone.
   */
  private tidy(element: PdfDict, seen: Set<PdfDict>): "page" | "annotation" | undefined {
    const page = element.raw("Pg");
    const kids = kidsOf(element);
    let isPageGone = false;

    seen.add(element);

    const left = kids.filter(kid => {
      const dict = toDict(kid);

      if (dict?.has("S")) {
        // Damaged files can have elements that contain themselves
        const reason = seen.has(dict) ? undefined : this.tidy(dict, seen);

        // Everything that is added later goes into the root
        if (!reason || dict === this.lazyRoot?.dict) {
          return true;
        }

        isPageGone ||= reason === "page";
        this.gone.add(dict);

        return false;
      }

      const place = dict?.raw("Pg") ?? page;

      if ((place !== undefined && !toDict(place)) || this.isLost(kid, toDict(place))) {
        isPageGone = true;

        return false;
      }

      return dict?.name("Type") !== "OBJR" || dict.get("Obj") !== undefined;
    });

    if (left.length < kids.length) {
      element.set("K", left);
    }

    if (page !== undefined && !toDict(page)) {
      element.delete("Pg");
    }

    return left.length === kids.length || hasContent(left)
      ? undefined
      : isPageGone
        ? "page"
        : FOR_ANNOTATIONS.has(element.name("S") ?? "")
          ? "annotation"
          : undefined;
  }

  /** Whether a part was taken out of its page, or out of the object that it is in. */
  private isLost(part: PdfValue, page: PdfDict | undefined): boolean {
    const dict = toDict(part);
    const owner = toDict(dict?.get("Obj") ?? dict?.get("Stm")) ?? page;
    const lost = owner && this.lost.get(owner);
    const number = dict ? dict.number("MCID") : deref(part);

    return (
      lost === "all" ||
      (typeof number === "number" && lost?.has(number) === true) ||
      (owner !== undefined && page !== undefined && this.away.get(owner)?.has(page) === true)
    );
  }

  /** Let no number lead to elements that are gone. */
  private forgetGone(): void {
    const isGone = (value: PdfValue): boolean => {
      const dict = toDict(value);

      return !dict || this.gone.has(dict);
    };

    for (const [number, value] of this.numbers) {
      const target = deref(value);

      if (Array.isArray(target) ? target.every(isGone) : isGone(target)) {
        this.numbers.delete(number);
      } else if (Array.isArray(target)) {
        target.forEach((item, i) => {
          if (isGone(item)) {
            target[i] = null;
          }
        });
      }
    }
  }
}

/** What is in an element. A single thing needs no list. */
function kidsOf(element: PdfDict): PdfArray {
  const kids = element.get("K");

  return Array.isArray(kids) ? kids : kids === undefined ? [] : [element.raw("K") ?? null];
}

/** Whether there is anything but empty elements. */
function hasContent(kids: PdfArray): boolean {
  const waiting = [...kids];
  const seen = new Set<PdfDict>();

  for (let kid = waiting.pop(); kid !== undefined; kid = waiting.pop()) {
    const dict = toDict(kid);

    if (!dict?.has("S")) {
      return true;
    }

    if (!seen.has(dict)) {
      seen.add(dict);
      waiting.push(...kidsOf(dict));
    }
  }

  return false;
}

/** The entries of a number tree (7.9.7). */
function numbersIn(tree: PdfDict | undefined): Array<[number, PdfValue]> {
  const entries: Array<[number, PdfValue]> = [];
  const nodes = new Set(tree ? [tree] : []);

  for (const node of nodes) {
    const numbers = node.array("Nums") ?? [];

    for (let i = 0; i + 1 < numbers.length; i += 2) {
      const number = deref(numbers[i]);

      if (typeof number === "number") {
        entries.push([number, numbers[i + 1]]);
      }
    }

    for (const kid of node.array("Kids") ?? []) {
      const dict = toDict(kid);

      if (dict) {
        nodes.add(dict);
      }
    }
  }

  return entries;
}
