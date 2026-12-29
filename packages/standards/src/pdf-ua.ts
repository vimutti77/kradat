/**
 * PDF/UA, the standard for documents that everyone can read (ISO 14289-1). It asks for tags that say
 * what everything is, and for words where there is something to see.
 *
 * This adds what it knows, and lists the rest: only people know what a picture shows. The numbers in
 * comments are those of this standard. Level "a" of PDF/A asks for a small part of it.
 */

import {
  type Box,
  boxFromArray,
  type CheckedDocument,
  contentStreams,
  decodeStream,
  deref,
  intersect,
  isName,
  joinContent,
  type PageEntry,
  pageResources,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
  readContent,
  toDict,
  visitNumberTree,
} from "kradat";

import type { Rules } from "./rules";

/** The types of elements that programs know (ISO 32000-1, 14.8.4) */
const TYPES = new Set(
  (
    "Document Part Art Sect Div BlockQuote Caption TOC TOCI Index NonStruct Private P H H1 H2 H3 H4 H5 H6 " +
    "L LI Lbl LBody Table TR TH TD THead TBody TFoot Span Quote Note Reference BibEntry Code Link Annot " +
    "Ruby RB RT RP Warichu WT WP Figure Formula Form"
  ).split(" "),
);

const ROWS = ["Table", "THead", "TBody", "TFoot"];

/** What some elements can only be in (7.2) */
const PARENTS: Record<string, readonly string[]> = {
  TR: ROWS,
  THead: ["Table"],
  TBody: ["Table"],
  TFoot: ["Table"],
  TH: ["TR"],
  TD: ["TR"],
  LI: ["L"],
  LBody: ["LI"],
  TOCI: ["TOC"],
};

/** All that some elements can have in them */
const KIDS: Record<string, readonly string[]> = {
  Table: ["TR", "THead", "TBody", "TFoot", "Caption"],
  THead: ["TR"],
  TBody: ["TR"],
  TFoot: ["TR"],
  TR: ["TH", "TD"],
  L: ["L", "LI", "Caption"],
  LI: ["Lbl", "LBody"],
  TOC: ["TOC", "TOCI", "Caption"],
};

/** ISO 32000-1, 14.9.2 */
const LANGUAGE = /^[a-z]{1,8}(?:-[a-z\d]{1,8})*$/i;
/** Operators that draw something, besides text, forms and images */
const DRAWS = new Set(["f", "F", "f*", "B", "B*", "b", "b*", "s", "S", "sh", "BI"]);
const HIDDEN = 2;
const DUBLIN_CORE = "http://purl.org/dc/elements/1.1/";
const MAX_DEPTH = 500;
/** How many pages a message lists */
const MAX_PAGES = 10;
/** More columns or rows than any table has. Damaged files can have cells that take billions */
const MAX_CELLS = 10_000;

/** Whether content has a tag, or is decoration */
type MarkKind = "tag" | "artifact" | undefined;

export class TagChecker {
  private readonly problems = new Set<string>();
  private readonly catalog: PdfDict;
  private readonly root: PdfDict | undefined;
  /** The elements of parts of pages, and of annotations (ISO 32000-1, 14.7.4.4) */
  private readonly parents = new Map<number, PdfValue>();
  private readonly pageNumbers: Map<PdfDict, number>;
  private readonly seen = new Set<PdfDict>();
  private readonly titles: Array<{ level: number; element: PdfDict }> = [];
  private readonly notes = new Set<string>();
  /** Forms that are drawn, and whether all that is in them has a tag of its own */
  private readonly forms = new Map<PdfDict, boolean>();

  constructor(
    private readonly document: CheckedDocument,
    private readonly rules: Rules,
  ) {
    this.catalog = document.catalog;
    this.root = this.catalog.dict("StructTreeRoot");
    this.pageNumbers = new Map(document.pages.map(({ dict }, i) => [dict, i + 1]));
    visitNumberTree(this.root?.dict("ParentTree"), (number, value) =>
      this.parents.set(number, value),
    );
  }

  check(): string[] {
    const { catalog, root } = this;

    if (!this.rules.archive) {
      this.checkDocument();
    }

    if (!root) {
      this.report(
        "The document",
        "it has no tags. Make it with PdfDocument.create({ tagged: true })",
      );

      return [...this.problems];
    }

    const marks = dictIn(catalog, "MarkInfo");

    marks.set("Marked", true);

    const roles = root.dict("RoleMap");

    // Programs say that a tag is itself, which means nothing, but is not allowed (7.1)
    for (const [name, type] of roles?.entries() ?? []) {
      if (isName(type, name)) {
        roles?.delete(name);
      }
    }

    checkLanguage(catalog, problem => this.report("The document", problem));

    for (const kid of kidsOf(root)) {
      const element = toDict(kid);

      if (element) {
        this.visit(element, undefined, 0);
      }
    }

    if (!this.rules.archive) {
      if (marks.bool("Suspects")) {
        this.report("The document", "the program that made it was not sure about its tags");
      }

      this.checkTitles();
      this.document.pages.forEach((page, i) => this.checkPage(page, `Page ${i + 1}`));
      this.tellUndescribed();
    }

    return [...this.problems];
  }

  private report(place: string, problem: string): void {
    this.problems.add(`${place}: ${problem}`);
  }

  // ─── The document ──────────────────────────────────────────────────────────

  private checkDocument(): void {
    const { catalog, document } = this;
    const { info } = document;
    const title = info.title?.trim();

    // Screen readers say it first, and not the name of the file (7.1)
    dictIn(catalog, "ViewerPreferences").set("DisplayDocTitle", true);

    if (!title) {
      this.report("The document", 'it has no title. Give it a "title"');
    } else if (!info.getProperties(DUBLIN_CORE).title) {
      info.title = title;
    }

    if (!catalog.text("Lang")) {
      this.report(
        "The document",
        'it does not say which language it is in. Give it a "language", such as "en"',
      );
    }

    if (catalog.bool("NeedsRendering") || hasDynamicForm(catalog.dict("AcroForm"))) {
      this.report("The document", "its form is in the format XFA");
    }
  }

  // ─── Tags ──────────────────────────────────────────────────────────────────

  private visit(element: PdfDict, parent: PdfDict | undefined, depth: number): void {
    if (this.seen.has(element) || depth > MAX_DEPTH) {
      return;
    }

    this.seen.add(element);

    if (!element.has("P")) {
      const { objects } = this.document;
      const above = parent ?? this.root!;

      element.set("P", objects.refOf(above) ?? objects.add(above));
    }

    this.checkRole(element);

    checkLanguage(element, problem => this.report(this.placeOf(element), problem));

    const kids = elementsIn(element);

    if (!this.rules.archive) {
      this.checkElement(element, parent, kids);
    }

    for (const kid of kids) {
      this.visit(kid, element, depth + 1);
    }
  }

  /** What an element is, by its name in this standard. Undefined if the file does not say it. */
  private typeOf(element: PdfDict): string | undefined {
    const roles = this.root?.dict("RoleMap");
    const known = new Set<string>();
    let type = element.name("S");

    while (type !== undefined && !TYPES.has(type) && !known.has(type)) {
      known.add(type);
      type = roles?.name(type);
    }

    return type !== undefined && TYPES.has(type) ? type : undefined;
  }

  private checkRole(element: PdfDict): void {
    const name = element.name("S") ?? "";

    if (this.typeOf(element) === undefined) {
      this.report(this.placeOf(element), `nothing says what the tag "${name}" is`);
    } else if (TYPES.has(name) && this.root?.dict("RoleMap")?.has(name)) {
      this.report("The document", `it says that the tag "${name}" is another one`);
    }
  }

  private checkElement(
    element: PdfDict,
    parent: PdfDict | undefined,
    kids: readonly PdfDict[],
  ): void {
    const type = this.typeOf(element) ?? "";
    const above = parent && this.typeOf(parent);
    const report = (problem: string): void => this.report(this.placeOf(element), problem);
    const types = kids.map(kid => this.typeOf(kid) ?? "");
    const wrong = KIDS[type] && types.find(kid => !KIDS[type].includes(kid));

    if (type in PARENTS && !PARENTS[type].includes(above ?? "")) {
      report(`the tag "${type}" is in "${above ?? "Document"}", and not in "${PARENTS[type][0]}"`);
    } else if (wrong !== undefined) {
      report(`the tag "${wrong}" cannot be in "${type}"`);
    }

    if (types.filter(kid => kid === "H").length > 1) {
      report("a part of it has more than one title without a level");
    }

    switch (type) {
      case "Table":
        this.checkTable(element, types, report);
        break;
      case "L":
      case "TOC":
        if (types.lastIndexOf("Caption") > 0) {
          report("the title of a list is not the first thing in it");
        }

        break;
      case "Figure":
      case "Formula":
        if (!element.text("Alt") && !element.has("ActualText")) {
          report(
            `it has a ${type === "Figure" ? "picture" : "formula"} without words for it. Give it an "alt"`,
          );
        }

        break;
      case "Note": {
        const id = element.text("ID") ?? "";

        if (!id || this.notes.has(id)) {
          report("it has a note without an ID of its own");
        }

        this.notes.add(id);
        break;
      }
      case "Form": {
        const others = kidsOf(element).filter(kid => toDict(kid)?.name("Type") !== "OBJR");

        if (
          this.attribute(element, "Role") === undefined &&
          (others.length > 0 || kidsOf(element).length !== 1)
        ) {
          report("it has a form field that shares its tag with something else");
        }

        break;
      }
      case "H":
        this.titles.push({ level: 0, element });
        break;
      default:
        if (/^H\d$/.test(type)) {
          this.titles.push({ level: Number(type[1]), element });
        }
    }
  }

  /** 7.4 */
  private checkTitles(): void {
    const { titles } = this;

    if (titles.some(({ level }) => level === 0)) {
      if (titles.some(({ level }) => level > 0)) {
        this.report("The document", "only some of its titles have a level");
      }

      return;
    }

    let last = 0;

    for (const { level, element } of titles) {
      if (level > last + 1) {
        this.report(
          this.placeOf(element),
          last === 0
            ? `the first title is an "H${level}", and not an "H1"`
            : `there is an "H${level}" after an "H${last}". A level is left out`,
        );
      }

      last = level;
    }
  }

  /** 7.5, and the rules for tables of 7.2 */
  private checkTable(
    table: PdfDict,
    types: readonly string[],
    report: (problem: string) => void,
  ): void {
    const count = (type: string): number => types.filter(item => item === type).length;
    const caption = types.indexOf("Caption");

    if (count("THead") > 1 || count("TFoot") > 1 || count("Caption") > 1) {
      report("a table has two heads, two feet or two titles");
    }

    if (caption > 0 && caption < types.length - 1) {
      report("the title of a table is in the middle of it");
    }

    if (count("TBody") === 0 && count("THead") + count("TFoot") > 0) {
      report('a table has the tag "THead" or "TFoot", but no "TBody"');
    }

    const elementsOf = (element: PdfDict, ...wanted: string[]): PdfDict[] =>
      elementsIn(element).filter(kid => wanted.includes(this.typeOf(kid) ?? ""));
    const rows = elementsOf(table, ...ROWS, "TR")
      .flatMap(part => (this.typeOf(part) === "TR" ? [part] : elementsOf(part, "TR")))
      .map(row => elementsOf(row, "TH", "TD"));

    if (!this.isRegular(rows)) {
      report("the rows of a table do not all have the same number of cells");
    }

    const cells = rows.flat();
    const needsScope = cells.some(
      cell => this.typeOf(cell) === "TD" && !this.attribute(cell, "Headers"),
    );

    if (
      needsScope &&
      cells.some(cell => this.typeOf(cell) === "TH" && !this.attribute(cell, "Scope"))
    ) {
      report("the titles in a table do not say if they are for a row or for a column");
    }
  }

  /** Whether the cells of a table fill all of its rows and columns. */
  private isRegular(rows: readonly PdfDict[][]): boolean {
    /** How many more rows the cell above takes, for each column */
    let taken: number[] = [];
    let width: number | undefined;

    for (const row of rows) {
      let column = 0;
      const next = taken.map(count => Math.max(0, count - 1));

      for (const cell of row) {
        const [columns, height] = ["ColSpan", "RowSpan"].map(key => {
          const span = deref(this.attribute(cell, key));

          return typeof span === "number" && span >= 1 ? Math.min(span, MAX_CELLS) : 1;
        });

        while (taken[column] > 0) {
          column++;
        }

        for (let i = 0; i < columns; i++, column++) {
          if (taken[column] > 0 || column >= MAX_CELLS) {
            return false;
          }

          next[column] = height - 1;
        }
      }

      while (taken[column] > 0) {
        column++;
      }

      width ??= column;

      if (column !== width) {
        return false;
      }

      taken = next;
    }

    return taken.every(count => count === 0);
  }

  /** What an attribute of an element says, also if it comes from a class (ISO 32000-1, 14.7.5). */
  private attribute(element: PdfDict, key: string): PdfValue | undefined {
    const classes = [element.get("C")].flat().map(deref);
    const sets = [
      element.get("A"),
      ...classes.map(name =>
        name instanceof PdfName ? this.root?.dict("ClassMap")?.get(name.text) : undefined,
      ),
    ];

    return sets
      .flat()
      .map(item => toDict(item)?.get(key))
      .find(value => value !== undefined);
  }

  /** The page of an element, for the message */
  private placeOf(element: PdfDict): string {
    const waiting = [element];
    const known = new Set<PdfDict>();

    for (let dict = waiting.shift(); dict; dict = waiting.shift()) {
      const page = this.pageNumbers.get(dict.dict("Pg")!);

      if (page !== undefined) {
        return `Page ${page}`;
      }

      if (!known.has(dict)) {
        known.add(dict);
        waiting.push(
          ...kidsOf(dict)
            .map(toDict)
            .filter(kid => kid !== undefined),
        );
      }
    }

    return "The document";
  }

  /** Pictures without `alt` are decoration, which is allowed. But maybe somebody forgot it */
  private tellUndescribed(): void {
    const found = [...this.document.takeUndescribed()]
      .map(([page, count]) => ({ number: this.pageNumbers.get(page) ?? 0, count }))
      .filter(({ number }) => number > 0)
      .toSorted((a, b) => a.number - b.number);
    const count = found.reduce((sum, page) => sum + page.count, 0);
    const numbers = found.slice(0, MAX_PAGES).map(({ number }) => number);
    const more = found.length - numbers.length;

    if (count > 0) {
      this.document.warn(
        `${count === 1 ? "A picture has" : `${count} pictures have`} no "alt", so screen readers leave ` +
          `${count === 1 ? "it" : "them"} out: page ${numbers.join(", ")}${more > 0 ? ` and ${more} more` : ""}. ` +
          'Say what it shows, or that it is decoration, with alt: ""',
      );
    }
  }

  // ─── Pages ─────────────────────────────────────────────────────────────────

  private checkPage(page: PageEntry, place: string): void {
    const { dict, inherited } = page;
    const annotations = (dict.array("Annots") ?? [])
      .map(toDict)
      .filter(annotation => annotation !== undefined);
    const box = (key: string): Box | undefined =>
      boxFromArray(dict.numbers(key) ?? inherited.numbers(key));
    const shown = box("CropBox") ?? box("MediaBox");

    this.scan(contentOf(dict), pageResources(page), dict, place);

    if (annotations.length > 0) {
      // The tab key goes through them in the order of the tags (7.18.3)
      dict.set("Tabs", PdfName.of("S"));
    }

    for (const annotation of annotations) {
      const rect = boxFromArray(annotation.numbers("Rect"));
      const isShown = !rect || !shown || intersect(rect, shown) !== undefined;

      if (isShown && ((annotation.number("F") ?? 0) & HIDDEN) === 0) {
        this.checkAnnotation(annotation, place);
      }
    }
  }

  /** 7.18 */
  private checkAnnotation(annotation: PdfDict, place: string): void {
    const type = annotation.name("Subtype") ?? "";
    const element = toDict(this.parents.get(annotation.number("StructParent") ?? -1));
    const above = element && this.typeOf(element);
    const words = annotation.text("Contents");

    if (type === "TrapNet") {
      this.report(place, "it has a layer for a printer, a TrapNet");
    } else if (type === "PrinterMark") {
      if (element) {
        this.report(place, "it has a mark for a printer with a tag");
      }
    } else if (type === "Widget") {
      if (above !== "Form") {
        this.report(place, "it has a form field without a tag");
      }

      if (!element?.text("Alt") && !labelOf(annotation)) {
        this.report(place, `the form field "${nameOf(annotation)}" has no "label"`);
      }
    } else if (type === "Link") {
      if (above !== "Link") {
        this.report(place, "it has a link without a tag");
      }

      if (!words) {
        this.report(place, 'it has a link that does not say where it leads to. Set its "contents"');
      }
    } else {
      if (above !== "Annot") {
        this.report(place, "it has a comment without a tag");
      }

      if (!words && !element?.text("Alt")) {
        this.report(place, 'it has a comment without words. Set its "contents"');
      }
    }
  }

  /** Make sure that everything that is drawn has a tag, or is decoration (7.1). */
  private scan(content: Uint8Array, resources: PdfDict, owner: PdfDict, place: string): void {
    const marks: MarkKind[] = [];
    const elements = deref(this.parents.get(owner.number("StructParents") ?? -1));
    const kindOf = ([tag, entries]: readonly PdfValue[]): MarkKind => {
      if (isName(tag, "Artifact")) {
        return "artifact";
      }

      const dict =
        entries instanceof PdfName
          ? resources.dict("Properties")?.dict(entries.text)
          : toDict(entries);
      const number = dict?.number("MCID");

      return number !== undefined && Array.isArray(elements) && toDict(elements[number])
        ? "tag"
        : undefined;
    };
    const draw = (): void => {
      if (!marks.some(Boolean)) {
        this.report(place, 'some of it has no tag. Draw it again, or make it an "Artifact"');
      }
    };

    readContent(content, (operator, operands) => {
      if (operator === "BMC" || operator === "BDC") {
        const kind = kindOf(operands);

        if (kind && marks.some(mark => mark && mark !== kind)) {
          this.report(place, "it has decoration in a tag, or a tag in decoration");
        }

        marks.push(kind);
      } else if (operator === "EMC") {
        marks.pop();
      } else if (DRAWS.has(operator)) {
        draw();
      } else if (operator === "Tj" || operator === "TJ" || operator === "'" || operator === '"') {
        if (operands.flat<PdfValue[]>().some(hasLetters)) {
          draw();
        }
      } else if (operator === "Do") {
        const [name] = operands;
        const object =
          name instanceof PdfName ? resources.dict("XObject")?.stream(name.text) : undefined;

        if (object?.dict.name("Subtype") === "Form") {
          this.scanForm(object, resources, marks.some(Boolean), place);
        } else {
          draw();
        }
      }
    });
  }

  private scanForm(form: PdfStream, outer: PdfDict, isMarked: boolean, place: string): void {
    const { dict } = form;
    const known = this.forms.get(dict);

    // An element has its content only once (7.20)
    if (known !== undefined && dict.has("StructParents")) {
      this.report(place, "it has something with tags that is drawn more than once");
    }

    this.forms.set(dict, known || !isMarked);

    if (!known && !isMarked) {
      this.scan(decodeStream(form).data, dict.dict("Resources") ?? outer, dict, place);
    }
  }
}

/** A dictionary in another one, which gets it if it has none. */
function dictIn(owner: PdfDict, key: string): PdfDict {
  const dict = owner.dict(key) ?? new PdfDict();

  if (!owner.dict(key)) {
    owner.set(key, dict);
  }

  return dict;
}

export function checkLanguage(dict: PdfDict, report: (problem: string) => void): void {
  const language = dict.text("Lang");

  if (language && !LANGUAGE.test(language)) {
    report(`"${language}" is not the code of a language, such as "en" or "pt-BR"`);
  }
}

const contentOf = (page: PdfDict): Uint8Array =>
  joinContent(contentStreams(page).map(stream => decodeStream(stream).data));

const hasLetters = (value: PdfValue): boolean =>
  value instanceof PdfString && value.bytes.length > 0;

function kidsOf(element: PdfDict): readonly PdfValue[] {
  const kids = element.get("K");

  return Array.isArray(kids) ? kids : kids === undefined ? [] : [element.raw("K") ?? null];
}

/** The elements in an element, without its content */
const elementsIn = (element: PdfDict): PdfDict[] =>
  kidsOf(element)
    .map(toDict)
    .filter(kid => kid !== undefined)
    .filter(kid => kid.has("S"));

/** A widget, and all fields above it (ISO 32000-1, 12.7.3.1) */
function fieldsOf(widget: PdfDict): PdfDict[] {
  const fields = new Set<PdfDict>();

  for (let dict: PdfDict | undefined = widget; dict && !fields.has(dict);) {
    fields.add(dict);
    dict = dict.dict("Parent");
  }

  return [...fields];
}

const labelOf = (widget: PdfDict): string | undefined =>
  fieldsOf(widget)
    .find(field => field.has("T"))
    ?.text("TU");

const nameOf = (widget: PdfDict): string =>
  fieldsOf(widget)
    .map(field => field.text("T"))
    .filter(Boolean)
    .toReversed()
    .join(".");

/** Whether only a program that knows XFA can show the form (7.15). */
function hasDynamicForm(form: PdfDict | undefined): boolean {
  const packets = [form?.get("XFA")].flat().map(deref);

  return packets
    .filter(packet => packet instanceof PdfStream)
    .some(packet =>
      /<dynamicRender[^>]*>\s*required/.test(new TextDecoder().decode(decodeStream(packet).data)),
    );
}
