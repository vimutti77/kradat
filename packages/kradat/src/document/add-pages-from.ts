/** Copies pages from one document to another, with what belongs to them. */

import { actionsIn, placesIn } from "../annotations/actions";
import { nameIn, setFileName } from "../annotations/attached-file";
import { pageLedTo, urlOf } from "../annotations/target";
import { formOf } from "../forms/form";
import { dictsIn } from "../forms/form-objects";
import type { ObjectCopier } from "../syntax/copy";
import { PdfError } from "../syntax/errors";
import { findInNameTree, readNameTree } from "../syntax/name-tree";
import { optionsOf } from "../syntax/options";
import {
  deref,
  passwordNeeded,
  PdfDict,
  PdfName,
  PdfString,
  type PdfValue,
} from "../syntax/values";
import { filesOf, getAttachments } from "./attachments";
import {
  bookmarksTo,
  eachBookmark,
  getBookmarks,
  insertBookmark,
  type PdfBookmark,
} from "./bookmarks";
import { copyAnnotations, type Renamed } from "./copy-annotations";
import { copyTags } from "./copy-tags";
import type { PdfDocument } from "./document";
import { type FreeNames, type NamesForCopies, namesForCopies } from "./free-names";
import { copierFor, copyLayers, keepLayers } from "./layers";
import {
  countLostTargets,
  leadsToRemoved,
  type LostTargets,
  warnOfLostTargets,
} from "./lost-targets";
import { PdfPage } from "./page";
import { pageResources } from "./page-content";
import { checkIndex } from "./page-list";
import { resourcesOn, withUsedResources } from "./used-resources";

export interface AddPagesFromOptions {
  /** The indexes of the pages to copy, in this order. The first page is 0. Defaults to all */
  pages?: readonly number[];
  /** Where to insert the pages, as an index. Defaults to the end */
  at?: number;
  /** Whether to copy the bookmarks that lead to these pages. Defaults to true */
  keepBookmarks?: boolean;
  /**
   * Whether the page numbers continue from the page before. Defaults to false: the pages keep their
   * numbers, if one of the documents has page labels
   */
  continuePageLabels?: boolean;
  /**
   * Whether form fields with the same name become one field, which shows its value in all of its
   * places. If only one of them is filled in, its value stays. All other settings come from this
   * document, with a warning if the other field had more. Defaults to false: the added fields get
   * another name. Fields with different types or values always get another name, with a warning
   */
  mergeFields?: boolean;
  /**
   * Whether to copy `PieceInfo`, the private data that programs such as Illustrator keep with a page or a drawing. It
   * makes files much larger, and can contain an older version of the page. Viewers do not show it. Defaults to false
   */
  keepPieceInfo?: boolean;
}

export interface AddedPages {
  /** The copied pages, which are part of this document now */
  readonly pages: readonly PdfPage[];
  /** Attachments that got another name, because their name was already taken */
  readonly renamedAttachments: readonly Renamed[];
  /** Form fields that got another name, because their name was already taken */
  readonly renamedFields: readonly Renamed[];
}

/** Deeper than the bookmarks of any document. Those of damaged files can be in each other without an end */
const MAX_DEPTH = 100;
/** More are too many for a message */
const MAX_PARTS = 10;

/**
 * Copy pages of another document into this one, with their links, comments, form fields, layers,
 * bookmarks and numbers. Tags are copied if this document has tags, and attachments if you copy all
 * pages. Signatures are left out, because they are only valid in the document that was signed.
 *
 * @param source The document to copy from. It does not change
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
  /** What leads to pages that did not come along */
  targets: LostTargets;
  /** Whether there are attachments, which belong to all pages together */
  hasFiles: boolean;
  /** Whether somebody has signed a document that the pages come from */
  isSigned: boolean;
}

export const nothingLost = (): Lost => ({
  ...{ untagged: [], uncalculated: [], targets: { links: 0, buttons: 0, bookmarks: 0 } },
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

  if (source.context.objects.security?.isLocked) {
    checkFiles(source, new Set(places));
  }

  // From before, because a document can also get its own pages once more
  target.context.tags?.settle();

  const labels = list.numbers.with(source.list.numbers, places, at, options.continuePageLabels);
  const { uncalculated, targets, hasFiles, ...added } = copyAll(
    source,
    target,
    copierFor(source.context, context, options.keepPieceInfo),
    {
      ...options,
      ...{ places, at, names },
    },
  );

  list.numbers.write(labels);
  lost.uncalculated.push(...uncalculated);
  lost.targets.links += targets.links;
  lost.targets.buttons += targets.buttons;
  lost.targets.bookmarks += targets.bookmarks;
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

/** Nobody could read the attached files that come along without the password. This is before anything changes. */
function checkFiles(source: PdfDocument, places: ReadonlySet<number>): void {
  const { pages } = source.list;
  const files = [
    ...(places.size === pages.length ? getAttachments(source).map(({ dict }) => dict) : []),
    ...[...places].flatMap(place =>
      dictsIn(pages[place].dict.array("Annots")).flatMap(dict => dict.dict("FS") ?? []),
    ),
  ];

  for (const file of files) {
    for (const key of file.dict("EF")?.keys() ?? []) {
      if (file.dict("EF")?.stream(key)?.lock) {
        throw passwordNeeded();
      }
    }
  }
}

export function warnOfLost(pdf: PdfDocument, lost: Lost): void {
  const { untagged, uncalculated, targets, hasFiles, isSigned } = lost;

  if (untagged.length > 0) {
    const [have, them] = untagged.length === 1 ? ["has", "it"] : ["have", "them"];

    pdf.context.warn(
      new PdfError(
        "tags",
        `${listPages(untagged)} ${have} no tags, so screen readers skip ${them}`,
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
        `Viewers no longer calculate ${names.join(", ")}${more}: the scripts can need something that is not in this document, or that has another name here`,
      ),
      all.map(name => `calculation of ${name}`),
    );
  }

  warnOfLostTargets(pdf.context, targets, "were not copied");

  if (hasFiles) {
    const message =
      "Attachments are only copied if you copy all pages. To copy them anyway, use addAttachment(pdf, file, file) for each file from getAttachments()";

    pdf.context.warn(new PdfError("invalid-use", message), [message]);
  }

  if (isSigned) {
    const message =
      "Signatures are not copied, because they are only valid in the document that was signed";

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
      const message = `${what} have new names, because their names were already taken: ${names}. The first one is now called "${first.to}"`;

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
): AddedPages & Pick<Lost, "uncalculated" | "targets" | "hasFiles"> {
  const { places: numbers, at, names } = options;
  const { context, list } = target;
  const form = formOf(context);
  const originals = source.list.pages;
  const isSame = source === target;
  // Also if somebody has listed all of them
  const isComplete = new Set(numbers).size === originals.length;
  const copies = numbers.map(number => {
    const dict = new PdfDict();

    return { page: originals[number], dict, ref: copier.to.add(dict) };
  });

  if (isSame) {
    // Everything else is there already
    originals.forEach(({ ref }) => copier.assign(ref, ref));
    keepLayers(context, copier);
  } else if (!isComplete || source.removedPages.size > 0) {
    // Nothing of the others may come along, also of those that were removed
    copier.prepare = withUsedResources;
  }

  // Links between the pages lead to the copies, also those to pages that come later
  for (const { page, ref } of copies) {
    copier.assign(page.ref, ref);
  }

  const pageCopies = copies.map(({ page, dict, ref }, i) => ({
    ...{ from: page.dict, dict, ref },
    number: numbers[i],
    copyRest: () => copyRest(page, dict, copier),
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
    resolvePlaces([dict, ...dictsIn(dict.array("Annots"))], source, copier);

    const copy = new PdfPage(context, { ref, dict, inherited: new PdfDict() });

    list.insert(copy, at + i);
    copiedPages.set(page, copy);

    return copy;
  });

  /** Also of pages that an earlier call has copied, and that are still there */
  let there: Map<PdfValue, PdfPage> | undefined;
  const copyOf = (page: PdfPage): PdfPage | undefined =>
    copiedPages.get(page) ??
    (there ??= new Map(list.pages.map(item => [item.ref, item]))).get(
      copier.copyOf(page.ref) ?? null,
    );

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

  // Those that were removed do not come along either. In the same document, saving it tells of them
  const isWhole = isComplete && (isSame || source.removedPages.size === 0);
  const isLost = (dict: PdfDict): boolean => {
    const page = pageLedTo(dict, source.catalog, source.list);

    return page
      ? !copyOf(page) && urlOf(dict) === undefined
      : !isSame && leadsToRemoved(dict, source);
  };

  if (options.keepBookmarks ?? true) {
    const kept = isComplete && !isSame ? undefined : bookmarksTo(source, copiedPages);

    // Most pages of a book have none, or only one
    if (kept?.size !== 0) {
      copyBookmarks(getBookmarks(source), target, {
        ...{ source, copier, kept },
        // Here, all others are there already. One that leads to them would come along again with the next copy
        copyOf: isSame ? page => copiedPages.get(page) : copyOf,
      });
    }
  }

  const lost = countLostTargets(isWhole ? [] : copiedPages.keys(), isLost);

  if (options.keepBookmarks !== false && isComplete && !isWhole) {
    eachBookmark(source.catalog, bookmark => {
      lost.bookmarks += isLost(bookmark) ? 1 : 0;
    });
  }

  // Files belong to the document, not to its pages, so it has its own already
  const renamedAttachments =
    isComplete && !isSame ? copyAttachments(source, target, copier, names.files) : [];

  return {
    ...{ pages, renamedAttachments, renamedFields, uncalculated },
    targets: lost,
    hasFiles: !isComplete && !isSame && getAttachments(source).length > 0,
  };
}

/**
 * What is not copied with a page: its place and its annotations, which are copied on their own, and the numbers for its
 * tags, which are others in the copy. The parts of an article, and those of the document, lead to all others, and say what
 * is on them (12.4.3, and ISO 32000-2, 14.12).
 */
const STAYS = new Set(["Parent", "Annots", "StructParents", "B", "DPart"]);

function copyRest({ entry }: PdfPage, dict: PdfDict, copier: ObjectCopier): void {
  const from = copier.prepare
    ? entry.dict.clone().set("Resources", resourcesOn(entry.dict, pageResources(entry)))
    : entry.dict;
  const inherited = entry.inherited.entries().filter(([key]) => !from.has(key));

  for (const [key, value] of [...from.entries(), ...inherited]) {
    if (!STAYS.has(key) && (key !== "PieceInfo" || copier.keepPieceInfo)) {
      dict.set(key, copier.copy(value));
    }
  }
}

/** Let links lead to places instead of names and numbers of pages, which mean something else in another document. */
function resolvePlaces(
  holders: readonly PdfDict[],
  source: PdfDocument,
  copier: ObjectCopier,
): void {
  const dests = source.catalog.dict("Names")?.dict("Dests");
  let names: Map<string, PdfValue> | undefined;

  const withName = (name: PdfName | PdfString): PdfValue | undefined =>
    name instanceof PdfName
      ? source.catalog.dict("Dests")?.raw(name.text)
      : findInNameTree(dests, name, () => (names ??= readNameTree(dests)));

  for (const from of holders) {
    for (const action of actionsIn(from)) {
      // An element of the tags, which has not come along. With it, viewers would not go to the place in "D"
      action.delete("SD");
    }

    for (const [dict, key] of placesIn(from)) {
      let place = dict.get(key);
      const isNamed = place instanceof PdfName || place instanceof PdfString;

      if (place instanceof PdfName || place instanceof PdfString) {
        place = deref(withName(place)) ?? undefined;
        // It can be in a dictionary
        place = place instanceof PdfDict ? place.get("D") : place;
      }

      const number = Array.isArray(place) ? place[0] : undefined;

      if (Array.isArray(place) && typeof number === "number") {
        place = [source.list.numbered(number)?.ref ?? null, ...place.slice(1)];
      }

      // Everything else leads to the copy of its page already
      if (isNamed || typeof number === "number") {
        dict.set(key, copier.copy(place ?? null));
      }
    }
  }
}

interface BookmarkCopy {
  source: PdfDocument;
  copier: ObjectCopier;
  copyOf: (page: PdfPage) => PdfPage | undefined;
  /** Those to copy. All of them without it */
  kept: ReadonlySet<PdfDict> | undefined;
}

/** Copy bookmarks, with those below them. */
function copyBookmarks(
  bookmarks: readonly PdfBookmark[],
  parent: PdfDocument | PdfBookmark,
  how: BookmarkCopy,
  depth = 0,
): void {
  const { source, copier, copyOf, kept } = how;

  for (const bookmark of bookmarks) {
    if (kept && !kept.has(bookmark.dict)) {
      continue;
    }

    const { title, target, bold, italic, color, open, children, dict } = bookmark;
    const page = target?.page && copyOf(target.page);
    const action = dict.dict("A");
    const copy = insertBookmark(parent, title, {
      target: target?.url === undefined ? page && { ...target, page } : target,
      ...{ bold, italic, color, open },
    });

    // Such as one that opens another file. Links keep theirs too
    if (!target && action && action.name("S") !== "GoTo") {
      copy.dict.set("A", copier.copy(action));
      resolvePlaces([copy.dict], source, copier);
    }

    if (depth < MAX_DEPTH) {
      copyBookmarks(children, copy, how, depth + 1);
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
