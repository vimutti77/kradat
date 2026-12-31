/**
 * Tags say what the parts of a page are: a title, a paragraph, a cell of a table. Screen readers need
 * them, and programs that show the text in another way (ISO 32000-1, 14.7 and 14.8).
 */

import { PdfError, type Reporter, reportValue, whatIs, wordOf, type Words } from "../syntax/errors";
import { readNameTree, writeNameTree } from "../syntax/name-tree";
import { visitNumberTree } from "../syntax/number-tree";
import { optionsOf } from "../syntax/options";
import type { ObjectStore } from "../syntax/store";
import {
  deref,
  type DictEntries,
  type PdfArray,
  PdfDict,
  PdfName,
  type PdfRef,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import type { ContentWriter } from "./content";
import type { Pending } from "./context";
import { type Box, boxAround, boxFromArray, boxToArray, Matrix } from "./matrix";

/**
 * The names of tags are those of PDF files (14.8.4). `Lbl` is the bullet or number in front of an
 * item of a list, and `TOC` is a table of contents.
 */
export type TagName =
  | "Sect"
  | "Div"
  | "H1"
  | "H2"
  | "H3"
  | "H4"
  | "H5"
  | "H6"
  | "P"
  | "BlockQuote"
  | "TOC"
  | "TOCI"
  | "L"
  | "LI"
  | "Lbl"
  | "LBody"
  | "Table"
  | "Caption"
  | "THead"
  | "TBody"
  | "TFoot"
  | "TR"
  | "TH"
  | "TD"
  | "Figure"
  | "Span"
  | "Reference"
  | "Note"
  | "Link"
  | "Code";

/** The bullets or numbers in front of the items of a list (Table 347) */
export type ListNumbering =
  | "None"
  | "Disc"
  | "Circle"
  | "Square"
  | "Decimal"
  | "UpperRoman"
  | "LowerRoman"
  | "UpperAlpha"
  | "LowerAlpha";

/** A tag with more settings than its name */
export interface TagDetails {
  /** The name of the tag, such as `H1` for a heading */
  name: TagName;
  /** The language of the text, such as `th`. Defaults to the one of the document */
  language?: string;
  /** For `L`: the bullets or numbers of its items. Defaults to `Disc` */
  numbering?: ListNumbering;
  /** For `TH`: whether it is the header of a column, a row, or both. Defaults to `Column` */
  scope?: "Column" | "Row" | "Both";
  /** For `TH` and `TD`: the number of columns that the cell covers. Defaults to 1 */
  colSpan?: number;
  /** For `TH` and `TD`: the number of rows that the cell covers. Defaults to 1 */
  rowSpan?: number;
}

/**
 * The tag of a drawing. Screen readers skip an `Artifact`, such as a line or a page number. To draw
 * one thing in several parts, or on several pages, use a `PdfTag`.
 */
export type Tag = TagName | "Artifact" | TagDetails | PdfTag;

export interface TaggedOptions {
  /**
   * The tag for screen readers. Without it, a text is a paragraph, and a picture needs an `alt`.
   * Lines and areas are decoration. Only documents with tags have this option
   */
  tag?: Tag;
  /**
   * The alternative text: a description of the picture for screen readers. An empty text means that
   * the picture is decoration, and screen readers skip it. Without it, they only say that there is
   * a picture, and the document cannot be PDF/UA, which requires an `alt` for every picture. Lines
   * and areas do not need one, because they are decoration
   */
  alt?: string;
}

/** What is drawn: text, a picture, a shape, or several things together */
export type DrawingKind = "text" | "picture" | "shape" | "group";

interface Kind {
  /** The only tags that it can be in. Others can be everywhere but in those of `STRICT` */
  inside?: readonly TagName[];
  /** What text in it is, if it cannot have text of its own */
  text?: TagName;
  /** For items: what everything is in together, except for what is `besides` it */
  body?: TagName;
  besides?: readonly TagName[];
}

const ROWS = ["Table", "THead", "TBody", "TFoot"] as const;

const KINDS: Record<TagName, Kind> = {
  Sect: { text: "P" },
  Div: { text: "P" },
  H1: {},
  H2: {},
  H3: {},
  H4: {},
  H5: {},
  H6: {},
  P: {},
  BlockQuote: { text: "P" },
  TOC: { text: "TOCI", besides: ["TOC"] },
  TOCI: { inside: ["TOC"], body: "Reference", besides: ["Lbl", "P", "TOC"] },
  L: { text: "LI" },
  LI: { inside: ["L"], body: "LBody", besides: ["Lbl"] },
  Lbl: { inside: ["LI", "TOCI", "Note"] },
  LBody: { inside: ["LI"] },
  Table: { text: "P" },
  Caption: { inside: ["Table", "L", "TOC"] },
  THead: { inside: ["Table"], text: "P" },
  TBody: { inside: ["Table"], text: "P" },
  TFoot: { inside: ["Table"], text: "P" },
  TR: { inside: ROWS, text: "TD" },
  TH: { inside: ["TR"] },
  TD: { inside: ["TR"] },
  Figure: {},
  Span: {},
  Reference: {},
  Note: {},
  Link: {},
  Code: {},
};

/** The types of elements that programs know (14.8.4) */
const TYPES = new Set(
  (
    "Document Part Art Sect Div BlockQuote Caption TOC TOCI Index NonStruct Private P H H1 H2 H3 H4 H5 H6 " +
    "L LI Lbl LBody Table TR TH TD THead TBody TFoot Span Quote Note Reference BibEntry Code Link Annot " +
    "Ruby RB RT RP Warichu WT WP Figure Formula Form"
  ).split(" "),
);

const isTagName = (name: string): name is TagName => Object.hasOwn(KINDS, name);

/** Elements that only have others in them (14.8.4.2), besides those of `KINDS` */
const GROUPS = new Set(["Document", "Part", "Art", "NonStruct", "Private"]);

/** The type of an element for a text that is put into another one, by the type of that */
const textIn = (type = "Document"): string =>
  GROUPS.has(type) ? "P" : (isTagName(type) && KINDS[type].text) || "Span";

/** What has only the tags that name it in `inside` */
const STRICT: ReadonlySet<TagName | undefined> = new Set<TagName>(ROWS);

/** What puts everything else into an item or a cell of its own */
const isListOrRow = (name: TagName | undefined): name is "TOC" | "L" | "TR" =>
  name === "TOC" || name === "L" || name === "TR";

/**
 * More parts than any page has. The numbers of damaged files can be much higher, and each of those
 * below takes space in a list.
 */
export const MAX_MARK = 1_000_000;

/** Entries that say what is there in other words, or in a file (14.9). PDF 2.0 has two of them */
export const WORDS = ["AF", "ActualText", "Alt", "E", "Phoneme"];

/** A part of a page, or of an object that a page draws, which has a tag */
export interface TaggedPart {
  /** The page or the object */
  owner: PdfDict;
  number: number;
  /** What it is a part of. Undefined if a damaged file does not say it */
  element: PdfDict | undefined;
}

/** Elements that are nothing without their annotation */
const FOR_ANNOTATIONS = new Set(["Annot", "Form", "Link"]);

/** Elements that are about one thing, such as a picture */
const WHOLE = new Set([...FOR_ANNOTATIONS, "Figure", "Formula"]);

/** Tags that others have to be beside. Without one of them, those behind it are in the wrong column */
const TABLE_PARTS = new Set(["TD", "TH", "TR", "THead", "TBody", "TFoot"]);

/** Why an element goes: its page is gone, or what it had there, or only its annotation */
type Reason = "page" | "part" | "annotation";

/** A tag of a document, which can contain other tags */
export class PdfTag {
  /** What an item says, without its label (14.8.4.3.3), or where one of a table of contents leads to */
  private lazyBody: PdfTag | undefined;

  /** @internal */
  constructor(
    /** @internal */
    readonly tree: TagTree,
    /** The raw object of the tag, for everything that the functions do not cover */
    readonly dict: PdfDict,
    /** The reference to the raw object */
    readonly ref: PdfRef,
    /** The name of the tag. Undefined for the document itself */
    readonly name?: TagName,
  ) {}

  /** @internal Add an element for an annotation that is in this tag. */
  forAnnotation(type: string): PdfTag {
    if (type === "Link" && this.name === "Link") {
      return this;
    }

    if (this.body) {
      return this.body.forAnnotation(type);
    }

    return isListOrRow(this.name)
      ? addTag(this, KINDS[this.name].text!).forAnnotation(type)
      : this.addElement(type === "Widget" ? "Form" : type === "Link" ? "Link" : "Annot");
  }

  /** @internal Add an element of any type, also of those for which callers have no name. */
  addElement(type: string, entries: DictEntries = {}): PdfTag {
    const { objects } = this.tree;
    const dict = new PdfDict({
      Type: PdfName.of("StructElem"),
      S: PdfName.of(type),
      P: this.ref,
      ...entries,
    });
    const ref = objects.add(dict);

    this.push(ref);

    return new PdfTag(this.tree, dict, ref, isTagName(type) ? type : undefined);
  }

  /** @internal The tag for something that is drawn in this one. Undefined for decoration. */
  tagFor(options: TaggedOptions, kind: DrawingKind): PdfTag | undefined {
    const { alt } = options;
    const tag = this.tree.known(options.tag);

    // An empty text says that a picture is decoration, as in HTML
    if (tag === "Artifact" || (tag === undefined && alt === "" && kind !== "text")) {
      return undefined;
    }

    const own =
      tag instanceof PdfTag
        ? this.tree.own(tag)
        : tag !== undefined || alt || (kind === "picture" && this.needsWords(alt))
          ? addTag(this, tag ?? "Figure")
          : undefined;

    if (!own && this.leavesOut(kind)) {
      return undefined;
    }

    const result = own ?? this;

    if (alt) {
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

  /** @internal Make sure that something can be in it that is no part of a list or a table. */
  checkContent(what: string): void {
    const { name } = this;

    if (STRICT.has(name)) {
      const parts = Object.entries(KINDS).filter(([, { inside }]) => inside?.includes(name!));

      this.tree.misplaced(
        `Only ${listOf(parts.map(([part]) => part))} can be directly in "${name}", and not ${what}`,
      );
    }
  }

  /**
   * Whether somebody forgot to say what a picture shows. If that were decoration, nobody would find
   * out, no person and no program. In a picture, it is a part of that one.
   */
  private needsWords(alt: string | undefined): boolean {
    if (alt !== undefined || !this.tree.context.autoTag) {
      return false;
    }

    // In damaged files, an element can be in itself
    const seen = new Set<PdfDict>();

    for (
      let above: PdfDict | undefined = this.dict;
      above && !seen.has(above);
      above = above.dict("P")
    ) {
      if (above.name("S") === "Figure") {
        return false;
      }

      seen.add(above);
    }

    return true;
  }

  /** Whether something is decoration if nobody says what it is */
  private leavesOut(kind: DrawingKind): boolean {
    return kind === "text"
      ? !this.tree.context.autoTag && this === this.tree.root
      : // Lines say nothing without words
        kind !== "group" && this.name !== "Figure";
  }

  /** The tag for text that is drawn in this one */
  private get forText(): PdfTag {
    if (this.body) {
      return this.body;
    }

    const text = this === this.tree.root ? "P" : this.kind.text;

    return text ? addTag(this, text).forText : this;
  }

  /** @internal */
  get kind(): Kind {
    return this.name ? KINDS[this.name] : {};
  }

  /** @internal What everything in it is in, if it cannot have that itself */
  get body(): PdfTag | undefined {
    const { body } = this.kind;

    return body && (this.lazyBody ??= this.addElement(body));
  }
}

/**
 * Add a tag inside another one, after the tags that it already contains. In a list, a row or a
 * table of contents, tags that do not belong there get their own item or cell. In production, a tag
 * that does not exist is left out, and you get the tag that it would be in.
 *
 * @param tag The name of the tag, or an object with the name and other settings
 */
export function addTag(parent: PdfTag, tag: TagName | TagDetails): PdfTag {
  const options = typeof tag === "string" ? { name: tag } : optionsOf(tag, parent.tree.context);
  const { name, language } = options;

  // Without it, everything is in the one above
  if (!parent.tree.hasTag(name)) {
    return parent;
  }

  const { inside } = KINDS[name];
  const { body, besides } = parent.kind;
  const Lang = language === undefined ? undefined : PdfString.ofText(language);

  if (body && !besides?.includes(name)) {
    if (name !== body) {
      return addTag(parent.body!, options);
    }

    if (Lang) {
      parent.body!.dict.set("Lang", Lang);
    }

    return parent.body!;
  }

  if (!inside && isListOrRow(parent.name) && !besides?.includes(name)) {
    return addTag(addTag(parent, KINDS[parent.name].text!), options);
  }

  const A = attributesOf(options, parent.tree.context);

  if (inside && !inside.some(other => other === parent.name)) {
    parent.tree.misplaced(`The tag "${name}" has to be in ${listOf(inside)}`);
  } else if (!inside) {
    parent.checkContent(`the tag "${name}"`);
  }

  const added = parent.addElement(name, { Lang, A });

  if (name === "Note") {
    // PDF/UA asks for a name, so that what leads to it can say which one it is (ISO 14289-1, 7.9)
    added.dict.set("ID", PdfString.ofText(parent.tree.addName(`Note-${added.ref.num}`, added.ref)));
  }

  return added;
}

/** Names as they are in a sentence */
const listOf = (names: readonly string[]): string =>
  names
    .map(name => `"${name}"`)
    .join(", ")
    .replace(/, ([^,]*)$/, " or $1");

const NUMBERINGS: Words<NonNullable<TagDetails["numbering"]>> = {
  ...{ None: true, Disc: true, Circle: true, Square: true, Decimal: true },
  ...{ UpperRoman: true, LowerRoman: true, UpperAlpha: true, LowerAlpha: true },
};
const SCOPES: Words<NonNullable<TagDetails["scope"]>> = { Column: true, Row: true, Both: true };

/** What only some tags have (14.8.5) */
function attributesOf(options: TagDetails, reporter: Reporter): PdfDict | undefined {
  const { name } = options;

  if (name === "L") {
    const numbering =
      wordOf(NUMBERINGS, options.numbering, "numbering of a list", reporter) ?? "Disc";

    return new PdfDict({ O: PdfName.of("List"), ListNumbering: PdfName.of(numbering) });
  }

  if (name !== "TH" && name !== "TD") {
    return undefined;
  }

  const colSpan = spanOf(options.colSpan, "columns", reporter);
  const rowSpan = spanOf(options.rowSpan, "rows", reporter);

  if (name === "TD" && colSpan === 1 && rowSpan === 1) {
    return undefined;
  }

  return new PdfDict({
    O: PdfName.of("Table"),
    Scope:
      name === "TH"
        ? PdfName.of(wordOf(SCOPES, options.scope, "scope of a cell", reporter) ?? "Column")
        : undefined,
    ColSpan: colSpan === 1 ? undefined : colSpan,
    RowSpan: rowSpan === 1 ? undefined : rowSpan,
  });
}

function spanOf(span: number | undefined, what: string, reporter: Reporter): number {
  if (span === undefined || (Number.isInteger(span) && span >= 1)) {
    return span ?? 1;
  }

  reportValue(reporter, `A cell cannot span ${span} ${what}`, ". Kradat uses 1 instead");

  return 1;
}

/** Marks the parts of a page that have a tag, or those of an object on it (14.7.4.2). */
export class TaggedContent {
  /** From the units of the page to those of the file */
  matrix = Matrix.identity;
  /** The elements that the numbers of the parts lead to */
  private lazyParents: PdfArray | undefined;
  /** What elements have for the parts */
  private readonly parts: Array<{ tag: PdfTag; part: PdfDict | number; number: number }> = [];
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

    if (tag.dict.name("S") === "Figure") {
      this.cover(tag, box);
    }
  }

  /** Say which object the parts are in, now that it is there. */
  finish(ref: PdfRef, dict: PdfDict): void {
    if (this.parts.length > 0) {
      dict.set("StructParents", this.tree.addParents(this.parents));
    }

    for (const { part } of this.parts) {
      if (part instanceof PdfDict) {
        part.set("Stm", ref);
      }
    }
  }

  /** How much there is, to forget what comes after it if it is not drawn after all. */
  get count(): { parts: number; objects: number } {
    return { parts: this.parts.length, objects: this.objects.length };
  }

  /** Forget the parts of something that is not drawn after all. */
  discard({ parts, objects } = { parts: 0, objects: 0 }): void {
    for (const { tag, part, number } of this.parts.splice(parts)) {
      tag.dict.set(
        "K",
        kidsOf(tag.dict).filter(kid => kid !== part),
      );
      this.parents[number] = null;
    }

    this.objects.splice(objects).forEach(object => object.discard());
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

    const part =
      !above && tag.dict.raw("Pg") === page.ref
        ? number
        : new PdfDict({ Type: PdfName.of("MCR"), Pg: page.ref, MCID: number });

    tag.push(part);
    this.parts.push({ tag, part, number });

    return number;
  }

  /** Say where a picture is, which it needs if it is on one page (14.8.5.4.3). */
  private cover({ dict }: PdfTag, box: Box): void {
    const { onManyPages } = this.tree;
    const layout = dict.dict("A") ?? new PdfDict({ O: PdfName.of("Layout") });

    // Files can have something else there, or a list of several things
    if (layout.name("O") !== "Layout" || Array.isArray(dict.get("A"))) {
      return;
    }

    if (dict.raw("Pg") !== this.page.ref) {
      onManyPages.add(dict);
    }

    if (onManyPages.has(dict)) {
      dict.delete("A");

      return;
    }

    const known = boxFromArray(layout.numbers("BBox"));
    const added = this.matrix.applyToBox(box);

    layout.set(
      "BBox",
      boxToArray(known ? boxAround([...corners(known), ...corners(added)]) : added),
    );
    dict.set("A", layout);
  }
}

const corners = ({ x, y, width, height }: Box) => [
  { x, y },
  { x: x + width, y: y + height },
];

/** What the tags need to know of their document */
export interface TagContext {
  readonly objects: ObjectStore;
  /** Whether what is drawn gets a tag also if nobody says which */
  readonly autoTag: boolean;
  changed(item: Pending): void;
  report(error: PdfError, about: readonly string[], outcome?: string): void;
}

interface GoneElement {
  ref?: PdfRef;
  parent?: PdfDict;
  /** What was in its parent, to find its place there again */
  siblings: PdfArray;
}

/** The structure of a document. */
export class TagTree implements Pending {
  readonly objects: ObjectStore;
  /** Pictures with parts on several pages */
  readonly onManyPages = new WeakSet<PdfDict>();
  private lazyRoot: PdfTag | undefined;
  /** What the numbers of pages, objects and annotations lead to (14.7.4.4) */
  private lazyNumbers: Map<number, PdfValue> | undefined;
  private lazyUnlisted: Map<PdfDict, Set<PdfDict>> | undefined;
  private nextNumber = 0;
  /** Elements that have a name of their own (14.7.2) */
  private lazyNames: Map<string, PdfValue> | undefined;
  private hasNewNames = false;
  private readonly parentTree = new PdfDict();
  /** Whether pages or annotations were removed that elements can still have */
  private isOutdated = false;
  /** Keeps tables right when rows go with their page. Only what removes pages brings it, so that apps without it are smaller */
  keepColumns: ((tree: TagTree, elements: Iterable<PdfDict>) => () => void) | undefined;
  /**
   * Elements that are no longer in the tree, because nothing was left of them. The file does not have their objects, because
   * a bookmark or another element can still lead to them (12.3.3), and they say what was there. But a caller can add
   * something to them again
   */
  private readonly gone = new Map<PdfDict, GoneElement>();
  /** Parts that were taken out of pages and objects, by their numbers, and objects that are gone */
  private readonly lost = new Map<PdfDict, Set<number> | "all">();
  /** Objects that are not on some pages anymore */
  private readonly away = new Map<PdfDict, Set<PdfDict>>();
  /** How many places without an element there can still be in the lists for pages */
  private space = MAX_MARK;
  private readonly expected = new WeakSet<PdfArray>();

  constructor(
    readonly context: TagContext,
    readonly dict: PdfDict,
  ) {
    this.objects = context.objects;
  }

  /** What everything else is in. */
  get root(): PdfTag {
    if (!this.lazyRoot) {
      const { dict, objects } = this;
      const known = this.document ?? dict;
      const root = new PdfTag(this, known, objects.refOf(known) ?? objects.add(known));

      // Files of Acrobat have parts without a document around them. What is new goes next to these:
      // in a document of its own, it would be read behind them, wherever its page is
      this.lazyRoot =
        known === dict && elementsIn(dict).length === 0 ? root.addElement("Document") : root;
    }

    return this.lazyRoot;
  }

  /** Change what is in an element. The document has to hear of it, because it remembers where everything is. */
  setKids(element: PdfDict, kids: PdfArray): void {
    element.set("K", kids);
    this.context.changed(this);
  }

  /** The language of all that is in it. Undefined if only the document itself says one, or nothing. */
  get language(): string | undefined {
    return this.document?.text("Lang");
  }

  /** What an element is, by its name in the standard. Undefined if the file does not say it. */
  typeOf(element: PdfDict): string | undefined {
    return standardType(element, this.dict.dict("RoleMap"));
  }

  /** The element that everything is in. */
  private get document(): PdfDict | undefined {
    const [first, ...others] = elementsIn(this.dict);

    return first && others.length === 0 && this.typeOf(first) === "Document" ? first : undefined;
  }

  /** Make sure that a tag belongs to this document. */
  own(tag: PdfTag): PdfTag {
    // Drawings can have the name of one as well, but links and comments cannot
    if (!(tag instanceof PdfTag)) {
      throw new PdfError(
        "invalid-use",
        `The tag has to be one that addTag() returned, and cannot be ${whatIs(tag)}`,
      );
    }

    if (tag.tree !== this) {
      throw new PdfError("foreign-object", "The tag belongs to another document");
    }

    return tag;
  }

  /** A tag, or undefined if there is none with its name, which is as if nobody gave one. */
  known(given: Tag | undefined): Tag | undefined {
    return given === undefined ||
      given === "Artifact" ||
      given instanceof PdfTag ||
      // Without TypeScript, it can be anything
      this.hasTag(typeof given === "object" && given !== null ? given.name : given)
      ? given
      : undefined;
  }

  /** Whether there is a tag with this name. Tells about it if not. */
  hasTag(name: string): name is TagName {
    if (isTagName(name)) {
      return true;
    }

    reportValue(this.context, `There is no tag ${whatIs(name)}`, ". Kradat ignores it");

    return false;
  }

  /** Tell about a tag that is in the wrong place. It stays there if that is no reason to stop. */
  misplaced(message: string): void {
    this.context.report(
      new PdfError("tags", message),
      [message],
      ". Kradat adds it anyway, but screen readers may not understand it",
    );
  }

  /** Make sure that an annotation can have a tag. Do that before anything changes. */
  checkAnnotation(tag: PdfTag): void {
    this.own(tag).checkContent("links, fields or comments");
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

    this.context.changed(this);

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
    this.context.changed(this);

    return number;
  }

  /** The elements for the parts of a page or of an object, in the order of their numbers. */
  knownParentsOf(owner: PdfDict): PdfArray | undefined {
    const parents = deref(this.numbers.get(owner.number("StructParents") ?? -1));

    return Array.isArray(parents) ? parents : undefined;
  }

  /** The element of an annotation, or of an object that is drawn as a part of only one. */
  parentOf(object: PdfDict): PdfValue | undefined {
    return this.numbers.get(object.number("StructParent") ?? -1);
  }

  /** The elements that something on a page belongs to. */
  elementsOn(page: PdfDict): PdfDict[] {
    const annotations = (page.array("Annots") ?? []).map(
      item => this.numbers.get(toDict(item)?.number("StructParent") ?? -1) ?? null,
    );

    const listed = [...(this.knownParentsOf(page) ?? []), ...annotations].flatMap(
      item => toDict(item) ?? [],
    );

    return listed.length > 0 ? listed : [...(this.unlisted.get(page) ?? [])];
  }

  /** Say that a list for a page gets as long as another one, which can have many empty places. */
  expect(parents: PdfArray): void {
    if (!this.expected.has(parents)) {
      this.expected.add(parents);
      this.space += parents.length;
    }
  }

  /**
   * Say in the list for a page which element a part belongs to. Says if there was space: numbers of
   * damaged files can be anything, and all those below take space too.
   */
  setParent(parents: PdfArray, number: number, element: PdfRef): boolean {
    const missing = number - parents.length;

    if (missing > this.space) {
      return false;
    }

    for (let i = 0; i < missing; i++) {
      parents.push(null);
    }

    this.space -= Math.max(missing, 0);

    if (parents[number] === null) {
      this.space++;
    }

    parents[number] = element;

    return true;
  }

  /** Say what a name means that a program made up (14.7.3). Says if it can mean that here. */
  addRole(name: string, type: string): boolean {
    const roles = this.dict.dict("RoleMap") ?? new PdfDict();
    const known = roles.name(name);

    if (known === undefined) {
      roles.set(name, PdfName.of(type));

      if (!this.dict.dict("RoleMap")) {
        this.dict.set("RoleMap", roles);
      }
    }

    return known === undefined || known === type;
  }

  /** Give a name to an element. It gets another one if there is an element with that name. */
  addName(wanted: string, element: PdfRef): string {
    const { names } = this;
    let name = wanted;

    for (let i = 2; names.has(name); i++) {
      name = `${wanted}-${i}`;
    }

    names.set(name, element);
    this.hasNewNames = true;
    this.context.changed(this);

    return name;
  }

  /** List a namespace of PDF 2.0, which says what the names of some elements mean. */
  addNamespace(namespace: PdfValue): PdfValue {
    const known = this.dict.array("Namespaces") ?? [];

    if (!known.includes(namespace)) {
      this.dict.set("Namespaces", [...known, namespace]);
    }

    return namespace;
  }

  /**
   * Give an annotation of a page its place among the tags (14.7.4.3), in a tag for which
   * `checkAnnotation()` was called.
   *
   * @param after The annotation that it is an answer to, to be read right after it
   */
  addAnnotation(
    annotation: PdfDict,
    page: { ref: PdfRef; dict: PdfDict },
    above: PdfTag | undefined,
    after?: PdfDict,
  ): void {
    const { objects } = this;
    const sibling = after && toDict(this.parentOf(after));
    const known = sibling && this.addNextTo(sibling, "Annot");

    if (!known && !above && !this.context.autoTag) {
      return;
    }

    const tag = known ?? (above ?? this.root).forAnnotation(annotation.name("Subtype") ?? "");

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

  /**
   * Add an element for a text that comes in the place of something, to be read where that was. Undefined if
   * nothing says where that is.
   *
   * @param heir What is on the page now instead of the owner of the part, if that is another object
   */
  addInPlaceOf(part: TaggedPart, heir: PdfDict | undefined): PdfTag | undefined {
    const { element } = part;
    const above = element?.dict("P");

    if (!element || !above) {
      return undefined;
    }

    // Pictures and links have nothing next to what they are about
    if (!this.canDivide(element)) {
      return this.addNextTo(element, textIn(this.typeOf(above)));
    }

    const type = textIn(this.typeOf(element));

    return (
      this.addAfter(element, kid => isPartOf(element, kid, part, heir), type) ??
      this.toTag(element).addElement(type)
    );
  }

  /** The element that a part of a page or of an object belongs to. */
  elementOf(owner: PdfDict, number: number): PdfDict | undefined {
    return toDict(this.knownParentsOf(owner)?.[number]);
  }

  /** Whether something new can be read in the middle of what an element has. */
  canDivide(element: PdfDict): boolean {
    return element.dict("P") !== undefined && !WHOLE.has(this.typeOf(element) ?? "");
  }

  /**
   * Say that a part was divided: its element has one more, right behind another one.
   *
   * @param part What is new
   * @param after The one before it, and what is on the page now instead of its owner, if that is another object
   * @param page The page that both are on
   * @param object For a part of an object: that object
   */
  addPart(
    { owner, number, element }: TaggedPart,
    after: { part: TaggedPart; heir: PdfDict | undefined },
    page: { ref: PdfRef; dict: PdfDict },
    object?: PdfRef,
  ): void {
    if (!element) {
      return;
    }

    const { objects } = this;
    const kids = [...kidsOf(element)];
    const at = kids.findIndex(kid => isPartOf(element, kid, after.part, after.heir));
    const kid =
      !object && element.dict("Pg") === page.dict
        ? number
        : new PdfDict({
            Type: PdfName.of("MCR"),
            Pg: page.ref,
            ...(object && { Stm: object }),
            MCID: number,
          });

    kids.splice(at < 0 ? kids.length : at + 1, 0, kid);
    element.set("K", kids);

    // PDF.js looks only at the list of the page, and takes the numbers for those of the page
    const parents = this.parentsOf(page.dict, 0);

    if (object && !this.knownParentsOf(owner)) {
      owner.set("StructParents", this.addParents(parents));
    }

    for (const list of new Set([parents, this.knownParentsOf(owner) ?? parents])) {
      this.setParent(list, number, objects.refOf(element) ?? objects.add(element));
    }
  }

  /** Add an element behind another one. Undefined if nothing says where that is. */
  private addNextTo(sibling: PdfDict, type: string): PdfTag | undefined {
    const parent = sibling.dict("P");

    return parent && this.addAfter(parent, kid => toDict(kid) === sibling, type);
  }

  private addAfter(
    parent: PdfDict,
    isBefore: (kid: PdfValue) => boolean,
    type: string,
  ): PdfTag | undefined {
    const at = kidsOf(parent).findIndex(isBefore);

    if (at < 0) {
      return undefined;
    }

    const tag = this.toTag(parent).addElement(type);
    const kids = parent.array("K")!;

    kids.splice(at + 1, 0, ...kids.splice(-1));

    return tag;
  }

  private toTag(element: PdfDict): PdfTag {
    return new PdfTag(this, element, this.objects.refOf(element) ?? this.objects.add(element));
  }

  /** The tag of an annotation. If it has none, it gets one. */
  tagOf(annotation: PdfDict): PdfTag {
    const dict = toDict(this.parentOf(annotation));

    return dict ? this.toTag(dict) : this.root.forAnnotation(annotation.name("Subtype") ?? "");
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

  /** Remember that an object is not on a page anymore. It can still be on others. */
  leave(object: PdfDict, page: PdfDict): void {
    this.away.set(object, (this.away.get(object) ?? new Set()).add(page));
    this.removed();
  }

  /** Remember that a page or an annotation is gone. */
  removed(): void {
    this.isOutdated = true;
    this.context.changed(this);
  }

  /** Put a tag back that lost all that it had, and now has something again. */
  restore({ dict, ref }: PdfTag): void {
    const { parent, siblings = [] } = this.gone.get(dict) ?? {};

    if (this.gone.delete(dict) && parent) {
      const name = dict.text("ID");

      this.objects.set(ref, dict);

      // Its parent can be gone as well
      new PdfTag(this, parent, dict.ref("P") ?? this.objects.add(parent)).push(ref);

      const others = kidsOf(parent).slice(0, -1);
      // Some files have elements that are no objects of their own
      const index = siblings.findIndex(kid => toDict(kid) === dict);
      const before = siblings.slice(0, index).findLast(kid => others.includes(kid));
      const after = siblings.slice(index).find(kid => others.includes(kid));

      if (before !== undefined) {
        others.splice(others.indexOf(before) + 1, 0, ref);
      } else {
        others.splice(after === undefined ? others.length : others.indexOf(after), 0, ref);
      }

      parent.set("K", others);

      if (name !== undefined) {
        dict.set("ID", PdfString.ofText(this.addName(name, ref)));
      }
    }
  }

  /**
   * What says whether a part of an element was removed. Elements keep it until the document is saved, or somebody reads
   * its tags. To look at all of them each time would take too long, because apps remove hundreds of pages one by one.
   */
  removedParts(): (part: PdfValue, element: PdfDict) => boolean {
    const annotationsOn = new Map<PdfDict, Set<PdfDict | undefined>>();

    return (part, element) => {
      if (!this.isOutdated) {
        return false;
      }

      const dict = toDict(part);
      const place = dict?.raw("Pg") ?? element.raw("Pg");
      const page = toDict(place);

      if (!page || this.isLost(part, page)) {
        return place !== undefined;
      }

      const object = dict?.get("Obj");

      // Pictures are streams, and lose their parts by their numbers
      if (!(object instanceof PdfDict)) {
        return isWithoutObject(dict);
      }

      let annotations = annotationsOn.get(page);

      if (!annotations) {
        annotations = new Set((page.array("Annots") ?? []).map(toDict));
        annotationsOn.set(page, annotations);
      }

      return !annotations.has(object);
    };
  }

  /** Bring the objects of the document up to date. */
  write(): void {
    const { dict, numbers, objects } = this;

    if (this.isOutdated) {
      this.isOutdated = false;
      this.tidy();
      this.forgetGone();
    }

    if (this.hasNewNames) {
      const names = writeNameTree(objects, this.names);

      this.hasNewNames = false;
      dict.set("IDTree", names && objects.add(names));
    }

    if (dict.dict("ParentTree") !== this.parentTree) {
      dict.set("ParentTree", objects.add(this.parentTree));
    }

    this.parentTree.set("Nums", [...numbers].sort(([a], [b]) => a - b).flat());
    dict.set("ParentTreeNextKey", this.nextNumber);
  }

  private get numbers(): Map<number, PdfValue> {
    if (!this.lazyNumbers) {
      const numbers = new Map<number, PdfValue>();

      this.nextNumber = this.dict.number("ParentTreeNextKey") ?? 0;
      visitNumberTree(this.dict.dict("ParentTree"), (number, value) => {
        numbers.set(number, value);
        this.nextNumber = Math.max(this.nextNumber, number + 1);
      });
      this.lazyNumbers = numbers;
    }

    return this.lazyNumbers;
  }

  /**
   * The elements of pages that have no list of them. Some files only have lists for what is drawn on
   * a page, or none at all. What is added later has one, so that it is enough to look once.
   */
  private get unlisted(): Map<PdfDict, Set<PdfDict>> {
    if (!this.lazyUnlisted) {
      this.lazyUnlisted = new Map();

      for (const element of this.elements()) {
        for (const kid of kidsOf(element)) {
          const dict = toDict(kid);
          const page = dict?.has("S") ? undefined : (dict?.dict("Pg") ?? element.dict("Pg"));

          if (page && !this.knownParentsOf(page)) {
            this.lazyUnlisted.set(page, (this.lazyUnlisted.get(page) ?? new Set()).add(element));
          }
        }
      }
    }

    return this.lazyUnlisted;
  }

  /** All elements, each before those in it. */
  private elements(): Set<PdfDict> {
    // Not by recursion: in damaged files, any number of elements can be in each other
    const elements = new Set([this.dict]);

    for (const element of elements) {
      elementsIn(element).forEach(kid => elements.add(kid));
    }

    return elements;
  }

  private get names(): Map<string, PdfValue> {
    return (this.lazyNames ??= readNameTree(this.dict.dict("IDTree")));
  }

  /** Take away what was on pages that are gone, and annotations that are gone. */
  private tidy(): void {
    const reasons = new Map<PdfDict, Reason>();
    const empty = new Set<PdfDict>();
    /** Those that are empty now, but stay for the others beside them */
    const kept = new Set<PdfDict>();
    /** Cells that were on a page that is gone, in a row that goes on to another one */
    const elsewhere = new Set<PdfDict>();
    const refs: PdfRef[] = [];
    const elements = this.elements();
    const finishTables = this.keepColumns?.(this, elements);

    // What is in an element comes behind it
    for (const element of [...elements].reverse()) {
      const reason = this.tidyElement(element, reasons, { empty, kept, elsewhere });

      // Everything that is added later goes into the root, also if nobody asked for it yet
      if (reason && element !== this.dict && element !== this.lazyRoot?.dict) {
        reasons.set(element, reason);

        // What is still in it, such as the cells of a table, has nothing either
        const parts = new Set([element]);

        for (const part of parts) {
          elementsIn(part).forEach(kid => parts.add(kid));
          part.set("K", undefined);

          const ref = this.objects.refOf(part);

          const parent = part.dict("P");

          // Those of the parent come later, so it still has all that was in it
          this.gone.set(part, { ref, parent, siblings: parent ? kidsOf(parent) : [] });
          refs.push(...(ref ? [ref] : []));
        }
      }
    }

    // Not before all of them are found, because they lead to each other
    refs.forEach(ref => this.objects.remove(ref));

    // No element has them anymore. A page without anything begins again with the same numbers
    this.lost.clear();
    this.away.clear();

    for (const cell of elsewhere) {
      [...WORDS, "T"].forEach(key => cell.delete(key));
    }

    finishTables?.();
  }

  /**
   * Do that for one element, after those in it. Says why it has to go itself, if nothing is left of
   * it. A cell stays if only the field in it is gone, or if there is something in other cells.
   */
  private tidyElement(
    element: PdfDict,
    reasons: ReadonlyMap<PdfDict, Reason>,
    { empty, kept, elsewhere }: Record<"empty" | "kept" | "elsewhere", Set<PdfDict>>,
  ): Reason | undefined {
    const page = element.raw("Pg");
    const kids = kidsOf(element);
    let isPageGone = false;
    let isPartGone = false;

    const left = kids.filter(kid => {
      const dict = toDict(kid);

      if (dict?.has("S")) {
        const reason = reasons.get(dict);

        isPageGone ||= reason === "page";
        isPartGone ||= reason === "part";

        return !reason;
      }

      const place = dict?.raw("Pg") ?? page;

      if (place !== undefined && !toDict(place)) {
        isPageGone = true;

        return false;
      }

      if (this.isLost(kid, toDict(place))) {
        isPartGone = true;

        return false;
      }

      return !isWithoutObject(dict);
    });

    if (left.length < kids.length) {
      element.set("K", left);
    }

    if (page !== undefined && !toDict(page)) {
      element.delete("Pg");
    }

    if (
      left.some(kid => {
        const dict = toDict(kid);

        return !dict || !empty.has(dict);
      })
    ) {
      return undefined;
    }

    empty.add(element);

    const type = element.name("S") ?? "";

    if (isPageGone && (type === "TD" || type === "TH")) {
      kept.add(element);
      elsewhere.add(element);

      return undefined;
    }

    const cells = left.map(kid => toDict(kid)!);

    // Such as a row. What is left of it was on that page too, or was always empty
    if (
      isPageGone ||
      (cells.some(cell => elsewhere.has(cell)) &&
        cells.every(cell => elsewhere.has(cell) || !kept.has(cell)))
    ) {
      return "page";
    }

    if (isPartGone || left.some(kid => kept.has(toDict(kid)!))) {
      if (!TABLE_PARTS.has(type)) {
        return "part";
      }

      kept.add(element);

      return undefined;
    }

    return left.length < kids.length && FOR_ANNOTATIONS.has(type) ? "annotation" : undefined;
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

  /** Let no number and no name lead to elements that are gone. */
  private forgetGone(): void {
    const isGone = (value: PdfValue): boolean => {
      const dict = toDict(value);

      return !dict || this.gone.has(dict);
    };

    const lostNames = new Set<string>();

    for (const [name, value] of this.names) {
      if (isGone(value)) {
        this.names.delete(name);
        this.hasNewNames = true;
        lostNames.add(name);
      }
    }

    // Cells name the titles of their rows and columns (14.8.5.7)
    for (const element of lostNames.size > 0 ? this.elements() : []) {
      for (const set of attributeSetsOf(element, this.dict).own) {
        const headers = [set.get("Headers") ?? []].flat();
        const left = headers.filter(id => {
          const name = deref(id);

          return !(name instanceof PdfString && lostNames.has(name.text));
        });

        if (left.length < headers.length) {
          set.set("Headers", left.length > 0 ? left : undefined);
        }
      }
    }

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

/** Whether something in an element stands for an object that is gone. */
const isWithoutObject = (part: PdfDict | undefined): boolean =>
  part?.name("Type") === "OBJR" && part.get("Obj") === undefined;

/** Whether something in an element is one of the parts of a page or of an object. */
function isPartOf(
  element: PdfDict,
  kid: PdfValue,
  { owner, number }: TaggedPart,
  heir: PdfDict | undefined,
): boolean {
  const dict = toDict(kid);
  const place = toDict(dict?.get("Stm") ?? dict?.get("Pg") ?? element.get("Pg"));

  return (
    (dict ? dict.number("MCID") : deref(kid)) === number &&
    place !== undefined &&
    (place === owner || place === heir)
  );
}

/** What an element is, by its name in the standard. Undefined if the file does not say it (14.7.3). */
export function standardType(element: PdfDict, roles: PdfDict | undefined): string | undefined {
  const known = new Set<string>();
  let type = element.name("S");

  while (type !== undefined && !TYPES.has(type) && !known.has(type)) {
    known.add(type);
    type = roles?.name(type);
  }

  return isStandardType(type) ? type : undefined;
}

export const isStandardType = (type: string | undefined): boolean =>
  type !== undefined && TYPES.has(type);

/** The attributes of an element, and those of its classes, which count less (14.7.5). */
export function attributeSetsOf(
  element: PdfDict,
  root: PdfDict,
): { own: PdfDict[]; ofClasses: PdfDict[] } {
  const classes = root.dict("ClassMap");
  const names = [element.get("C")].flat().map(deref);
  // Between them, there can be the number of a version
  const setsIn = (value: PdfValue | undefined) =>
    [value].flat().flatMap(item => toDict(item) ?? []);

  return {
    own: setsIn(element.get("A")),
    ofClasses: names.flatMap(name =>
      setsIn(name instanceof PdfName ? classes?.get(name.text) : undefined),
    ),
  };
}

/** The elements in an element, without its parts of pages. */
const elementsIn = (element: PdfDict): PdfDict[] =>
  kidsOf(element).flatMap(kid => {
    const dict = toDict(kid);

    return dict?.has("S") ? [dict] : [];
  });

/** What is in an element. A single thing needs no list. */
export function kidsOf(element: PdfDict): PdfArray {
  const kids = element.get("K");

  return Array.isArray(kids) ? kids : kids === undefined ? [] : [element.raw("K") ?? null];
}
