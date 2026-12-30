/** Copies pages from one document to another, with what belongs to them. */

import { annotationsWhere } from "../annotations/annotation";
import { nameIn, setFileName } from "../annotations/attached-file";
import { formOf } from "../forms/form";
import type { ObjectCopier } from "../syntax/copy";
import { PdfError } from "../syntax/errors";
import { findInNameTree, readNameTree } from "../syntax/name-tree";
import { optionsOf } from "../syntax/options";
import { deref, PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";
import { filesOf, getAttachments } from "./attachments";
import { addBookmark, bookmarksTo, getBookmarks, type PdfBookmark } from "./bookmarks";
import { copyAnnotations, type Renamed } from "./copy-annotations";
import { copyTags } from "./copy-tags";
import type { PdfDocument } from "./document";
import { type FreeNames, type NamesForCopies, namesForCopies } from "./free-names";
import { copyLayers } from "./layers";
import { PdfPage } from "./page";
import { checkIndex } from "./page-list";

export interface AddPagesFromOptions {
  /** Numbers of the pages to take, counted from 0, in this order. Defaults to all */
  pages?: readonly number[];
  /** Where to put them. Defaults to the end */
  at?: number;
  /** Whether the bookmarks that lead to these pages come along. Defaults to true */
  keepBookmarks?: boolean;
  /**
   * Whether viewers go on counting from the page in front of them. Defaults to false: the pages
   * keep their numbers, if one of the documents has others than 1, 2, 3
   */
  continuePageLabels?: boolean;
  /**
   * Whether form fields with the same name become one field, which shows its value at all of its places.
   * If only one of them is filled in, that is the value. Everything else is as in this document, with a
   * warning if the other field had more to say. Defaults to false: those that are added get another name.
   * Fields of different kinds, or with different values, get one in any case, and there is a warning
   */
  mergeFields?: boolean;
}

export interface AddedPages {
  /** The copies, which are pages of this document now */
  readonly pages: readonly PdfPage[];
  /** Attachments that had to get another name, because there was one with theirs */
  readonly renamedAttachments: readonly Renamed[];
  /** Form fields that had to get another name, because there was one with theirs */
  readonly renamedFields: readonly Renamed[];
}

/** Deeper than the bookmarks of any document. Those of damaged files can be in each other without an end */
const MAX_DEPTH = 100;
/** More are too many for a message */
const MAX_PARTS = 10;

/**
 * Copy the pages of another document to this one, with their links, comments, form fields,
 * layers, bookmarks and numbers. Their tags come along if this document has tags, and the
 * attachments if all pages do. Signatures do not, because they are only valid in the document that
 * was signed.
 *
 * @param source The document to copy from, which stays as it is
 */
export function addPagesFrom(
  pdf: PdfDocument,
  source: PdfDocument,
  options: AddPagesFromOptions = {},
): AddedPages {
  options = optionsOf(options, pdf.context);

  const lost = nothingLost();
  const added = copyPages(pdf, source, options, lost);

  warnOfLost(pdf, lost);

  return added;
}

/** What does not work in the copies, although nothing is wrong. There is one warning for all of it */
export interface Lost {
  /** The places of pages that need tags here, and have none */
  untagged: number[];
  /** The names of fields that viewers do not calculate anymore */
  uncalculated: string[];
  /** How many links lead to pages that did not come along */
  links: number;
  /** Whether there are attachments, which belong to all pages together */
  hasFiles: boolean;
  /** Whether somebody has signed a document that the pages come from */
  isSigned: boolean;
}

export const nothingLost = (): Lost => ({
  ...{ untagged: [], uncalculated: [], links: 0 },
  ...{ hasFiles: false, isSigned: false },
});

/**
 * @param lost Gets what this copy adds to it
 * @param names The same ones for several copies, if nothing else can change the document between them
 */
export function copyPages(
  target: PdfDocument,
  source: PdfDocument,
  options: AddPagesFromOptions,
  lost: Lost,
  names = namesForCopies(target),
): AddedPages {
  const { context, list } = target;
  const from = source.list.pages;
  const { pages: places = [...from.keys()], at = list.pages.length } = options;

  checkIndex(at, list.pages.length);
  places.forEach(place => checkIndex(place, from.length - 1));

  // From before, because a document can also get its own pages once more
  const labels = list.numbers.with(source.list.numbers, places, at, options.continuePageLabels);
  const { uncalculated, links, hasFiles, ...added } = copyAll(
    source,
    target,
    context.copierFrom(source.context),
    {
      ...options,
      ...{ places, at, names },
    },
  );

  list.numbers.write(labels);
  lost.uncalculated.push(...uncalculated);
  lost.links += links;
  lost.hasFiles ||= hasFiles;
  lost.isSigned ||= source.isSigned;

  if (target.tagged && !source.tagged) {
    // Nobody misses anything on an empty page
    lost.untagged.push(
      ...added.pages.flatMap(({ dict }, i) =>
        dict.has("Contents") || dict.has("Annots") ? [at + i] : [],
      ),
    );
  }

  return added;
}

export function warnOfLost(pdf: PdfDocument, lost: Lost): void {
  const { untagged, uncalculated, links, hasFiles, isSigned } = lost;

  if (untagged.length > 0) {
    const [have, them] = untagged.length === 1 ? ["has", "it"] : ["have", "them"];

    pdf.context.warn(
      new PdfError(
        "tags",
        `${listPages(untagged)} ${have} no tags, so that screen readers leave ${them} out`,
      ),
      ["pages without tags"],
    );
  }

  if (uncalculated.length > 0) {
    // Fields that became one can be in several documents
    const all = [...new Set(uncalculated)];
    const names = all.slice(0, MAX_PARTS).map(name => `"${name}"`);
    const more = all.length > MAX_PARTS ? " and others" : "";

    pdf.context.warn(
      new PdfError(
        "unsupported",
        `Viewers no longer calculate ${names.join(", ")}${more}: the scripts can need something that is not in this document, or has another name here`,
      ),
      all.map(name => `calculation of ${name}`),
    );
  }

  if (links > 0) {
    const [lead, them] = links === 1 ? ["link leads", "it"] : ["links lead", "them"];

    pdf.context.warn(
      new PdfError(
        "invalid-use",
        `${links} ${lead} to pages that did not come along, so that nothing happens with a click on ${them}`,
      ),
      ["links without a page"],
    );
  }

  if (hasFiles) {
    const message =
      "Attachments only come along if all pages do. To have them anyway, give those of getAttachments() to addAttachment()";

    pdf.context.warn(new PdfError("invalid-use", message), [message]);
  }

  if (isSigned) {
    const message =
      "Signatures do not come along with pages, because they are only valid in the document that was signed";

    pdf.context.warn(new PdfError("invalid-use", message), [message]);
  }
}

/** Tell what `addPagesFrom()` gives, where only the new document is given. There is one warning for each kind. */
export function warnOfRenamed(pdf: PdfDocument, added: readonly AddedPages[]): void {
  for (const [what, renamed] of [
    ["Form fields", added.flatMap(({ renamedFields }) => renamedFields)],
    ["Attachments", added.flatMap(({ renamedAttachments }) => renamedAttachments)],
  ] as const) {
    const [first] = renamed;

    if (first) {
      // Many can have the same, such as when a form is merged a hundred times
      const all = [...new Set(renamed.map(({ from }) => `"${from}"`))];
      const more = all.length > MAX_PARTS ? " and others" : "";
      const names = `${all.slice(0, MAX_PARTS).join(", ")}${more}`;
      const message = `${what} got other names, because theirs were taken: ${names}. The first one is "${first.to}" now`;

      pdf.context.warn(new PdfError("invalid-use", message), [message]);
    }
  }
}

/** Such as "Pages 2 to 4, 7", from the places of pages. */
function listPages(places: readonly number[]): string {
  const parts: Array<[from: number, to: number]> = [];

  for (const place of places) {
    const last = parts.at(-1);

    if (last?.[1] === place) {
      last[1]++;
    } else {
      parts.push([place + 1, place + 1]);
    }
  }

  const shown = parts
    .slice(0, MAX_PARTS)
    .map(([from, to]) => (from === to ? from : `${from} to ${to}`));
  const more = parts.length > MAX_PARTS ? " and others" : "";

  return `${places.length === 1 ? "Page" : "Pages"} ${shown.join(", ")}${more}`;
}

function copyAll(
  source: PdfDocument,
  target: PdfDocument,
  copier: ObjectCopier,
  options: AddPagesFromOptions & { places: readonly number[]; at: number; names: NamesForCopies },
): AddedPages & Pick<Lost, "uncalculated" | "links" | "hasFiles"> {
  const { places: numbers, at, names } = options;
  const { context, list } = target;
  const form = formOf(context);
  const originals = source.list.pages;
  // Also if somebody has listed all of them
  const isComplete = new Set(numbers).size === originals.length;
  const copies = numbers.map(number => {
    const dict = new PdfDict();

    return { page: originals[number], dict, ref: copier.to.add(dict) };
  });

  // Links between the pages lead to the copies, also those to pages that come later
  for (const { page, ref } of copies) {
    copier.assign(page.ref, ref);
  }

  for (const { page, dict } of copies) {
    copyPage(page, dict, copier);
  }

  const pageCopies = copies.map(({ page, dict, ref }, i) => ({
    ...{ from: page.dict, dict, ref },
    number: numbers[i],
  }));
  const { renamed: renamedFields, uncalculated } = copyAnnotations(
    pageCopies,
    {
      source: formOf(source.context),
      target: form,
      copier,
      mergeFields: options.mergeFields ?? false,
      names: names.fields,
    },
    isComplete,
  );
  const copiedPages = new Map<PdfPage, PdfPage>();
  const pages = copies.map(({ page, dict, ref }, i) => {
    resolveNames(dict, source, copier);

    const copy = new PdfPage(context, { ref, dict, inherited: new PdfDict() });

    list.insert(copy, at + i);
    copiedPages.set(page, copy);

    return copy;
  });

  const { tags } = context;
  const places = tags && source.context.tagPlaces;

  if (places) {
    const language = tags.root.dict.text("Lang") ?? target.language;

    copyTags(
      pageCopies,
      { places, language: source.language },
      { tree: tags, language, pages: list.pages },
      copier,
      at,
    );

    // The program that made them was not sure about them (14.7.1)
    if (source.catalog.dict("MarkInfo")?.bool("Suspects")) {
      target.catalog.dict("MarkInfo")?.set("Suspects", true);
    }
  }

  form.objects.moved();
  copyLayers(source.context, target.context, copier);

  if (options.keepBookmarks ?? true) {
    const kept = isComplete ? undefined : bookmarksTo(source, copiedPages);

    // Most pages of a book have none, or only one
    if (kept?.size !== 0) {
      copyBookmarks(getBookmarks(source), target, copiedPages, kept);
    }
  }

  // Files belong to the document, not to its pages
  const renamedAttachments = isComplete ? copyAttachments(source, target, copier, names.files) : [];

  return {
    ...{ pages, renamedAttachments, renamedFields, uncalculated },
    links: isComplete ? 0 : countLostLinks(copiedPages),
    hasFiles: !isComplete && getAttachments(source).length > 0,
  };
}

/** How many links on the pages lead to others that were not copied. */
function countLostLinks(copied: ReadonlyMap<PdfPage, PdfPage>): number {
  let count = 0;

  for (const page of copied.keys()) {
    for (const { target } of annotationsWhere(page, dict => dict.name("Subtype") === "Link")) {
      if (target?.page && !copied.has(target.page)) {
        count++;
      }
    }
  }

  return count;
}

function copyPage(page: PdfPage, dict: PdfDict, copier: ObjectCopier): void {
  const inherited = page.entry.inherited.entries().filter(([key]) => !page.dict.has(key));

  for (const [key, value] of [...page.dict.entries(), ...inherited]) {
    // The tags get other numbers
    if (key !== "Parent" && key !== "StructParents" && key !== "Annots") {
      dict.set(key, copier.copy(value));
    }
  }
}

/** Let links lead to places instead of names, which mean something else in another document. */
function resolveNames(page: PdfDict, source: PdfDocument, copier: ObjectCopier): void {
  const dests = source.catalog.dict("Names")?.dict("Dests");
  let names: Map<string, PdfValue> | undefined;

  const resolve = (value: PdfValue | undefined): PdfValue | undefined => {
    const name = deref(value);

    if (name instanceof PdfName) {
      return source.catalog.dict("Dests")?.raw(name.text) ?? null;
    }

    if (!(name instanceof PdfString)) {
      return undefined;
    }

    return findInNameTree(dests, name, () => (names ??= readNameTree(dests))) ?? null;
  };

  for (const item of page.array("Annots") ?? []) {
    const annotation = deref(item);

    if (!(annotation instanceof PdfDict)) {
      continue;
    }

    const action = annotation.dict("A");

    for (const [dict, key] of [
      [annotation, "Dest"],
      [action?.name("S") === "GoTo" ? action : undefined, "D"],
    ] as const) {
      const place = resolve(dict?.raw(key));

      if (dict && place !== undefined) {
        const target = deref(place);

        // Named ones can be in a dictionary
        dict.set(key, copier.copy(target instanceof PdfDict ? (target.get("D") ?? null) : target));
      }
    }
  }
}

/**
 * Copy bookmarks, with those below them.
 *
 * @param kept Those to copy. All of them without it
 */
function copyBookmarks(
  bookmarks: readonly PdfBookmark[],
  parent: PdfDocument | PdfBookmark,
  pages: ReadonlyMap<PdfPage, PdfPage>,
  kept: ReadonlySet<PdfDict> | undefined,
  depth = 0,
): void {
  for (const bookmark of bookmarks) {
    if (kept && !kept.has(bookmark.dict)) {
      continue;
    }

    const { title, target, bold, italic, color, open, children } = bookmark;
    const page = target?.page && pages.get(target.page);
    const copy = addBookmark(parent, title, {
      target: target?.url === undefined ? page && { ...target, page } : target,
      ...{ bold, italic, color, open },
    });

    if (depth < MAX_DEPTH) {
      copyBookmarks(children, copy, pages, kept, depth + 1);
    }
  }
}

function copyAttachments(
  source: PdfDocument,
  target: PdfDocument,
  copier: ObjectCopier,
  names: FreeNames,
): AddedPages["renamedAttachments"] {
  const files = filesOf(target);
  const renamed: Renamed[] = [];

  for (const { name, dict } of getAttachments(source)) {
    const to = names.take(name);
    const copy = copier.copy(dict);

    if (to !== name) {
      renamed.push({ from: name, to });
    }

    // Damaged files can have no name but the key, which can be another one here
    if (nameIn(copy) !== to) {
      setFileName(copy, to);
    }

    files.add(to, copy);
  }

  return renamed;
}
