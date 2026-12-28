/** Copies pages from one document to another, with what belongs to them. */

import { ObjectCopier } from "../syntax/copy";
import { deref, PdfDict, PdfName, PdfRef, PdfString, type PdfValue } from "../syntax/values";
import { readNameTree } from "./name-tree";
import type { BookmarkOptions, PdfBookmark } from "./outline";
import type { PdfPage } from "./page";
import type { PDF } from "./pdf";

export interface AppendOptions {
  /** Numbers of the pages to take, counted from 0, in this order. Defaults to all */
  pages?: readonly number[];
  /** Where to put them. Defaults to the end */
  at?: number;
  /** Whether to take the bookmarks that lead to these pages. Defaults to true */
  bookmarks?: boolean;
}

export interface AppendResult {
  /** The copies, which are pages of this document now */
  pages: PdfPage[];
  /** Attachments that had to get another name, because there was one with theirs */
  renamedAttachments: Array<{ from: string; to: string }>;
}

/** Makes the copies of objects between two documents. */
export function makeCopier(source: PDF, target: PDF): ObjectCopier {
  return new ObjectCopier(source.objects, target.objects, ({ value }) =>
    // A link to a page that is not copied would bring all pages with it
    value instanceof PdfDict && ["Page", "Pages"].includes(value.name("Type") ?? "")
      ? null
      : undefined,
  );
}

export function append(
  source: PDF,
  target: PDF,
  copier: ObjectCopier,
  options: AppendOptions,
  insert: (ref: PdfRef, dict: PdfDict) => PdfPage,
): AppendResult {
  const numbers = options.pages ?? [...source.pages.keys()];
  const copies = numbers.map(number => {
    const dict = new PdfDict();

    return { page: source.pages[number], dict, ref: target.objects.add(dict) };
  });

  // Links between the pages lead to the copies, also those to pages that come later
  for (const { page, ref } of copies) {
    copier.assign(page.ref, ref);
  }

  const copiedPages = new Map<PdfPage, PdfPage>();
  const pages = copies.map(({ page, dict, ref }) => {
    copyPage(page, dict, copier);
    resolveNames(dict, source, copier);

    const copy = insert(ref, dict);

    copiedPages.set(page, copy);

    return copy;
  });

  copyLayers(source, target, copier);

  if (options.bookmarks ?? true) {
    const isComplete = options.pages === undefined;

    for (const bookmark of source.outline) {
      copyBookmark(bookmark, target.outline, copiedPages, isComplete);
    }
  }

  // Files belong to the document, not to its pages
  const renamedAttachments =
    options.pages === undefined ? copyAttachments(source, target, copier) : [];

  return { pages, renamedAttachments };
}

function copyPage(page: PdfPage, dict: PdfDict, copier: ObjectCopier): void {
  const inherited = page.entry.inherited.entries().filter(([key]) => !page.dict.has(key));

  for (const [key, value] of [...page.dict.entries(), ...inherited]) {
    // The structure of the text stays behind, so nothing may refer to it
    if (key !== "Parent" && key !== "StructParents") {
      dict.set(key, copier.copy(value));
    }
  }
}

/** Let links lead to places instead of names, which mean something else in another document. */
function resolveNames(page: PdfDict, source: PDF, copier: ObjectCopier): void {
  let names: Map<string, PdfValue> | undefined;

  const resolve = (value: PdfValue | undefined): PdfValue | undefined => {
    const name = deref(value);

    if (name instanceof PdfName) {
      return source.catalog.dict("Dests")?.raw(name.text) ?? null;
    }

    if (!(name instanceof PdfString)) {
      return undefined;
    }

    names ??= readNameTree(source.catalog.dict("Names")?.dict("Dests"));

    return names.get(name.text) ?? null;
  };

  for (const item of page.array("Annots") ?? []) {
    const annotation = deref(item);

    if (!(annotation instanceof PdfDict)) {
      continue;
    }

    annotation.delete("StructParent");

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

/** List the layers that came with the pages. */
function copyLayers(source: PDF, target: PDF, copier: ObjectCopier): void {
  const known = new Set([...target.layers].map(({ ref }) => ref));

  for (const layer of source.layers) {
    const copy = copier.copyOf(layer.ref);
    const dict = deref(copy);

    if (copy instanceof PdfRef && dict instanceof PdfDict && !known.has(copy)) {
      target.layers.register(copy, dict, layer);
    }
  }
}

/** Copy a bookmark if it leads to one of the pages, or if one below it does. */
function copyBookmark(
  bookmark: PdfBookmark,
  parent: { add(options: BookmarkOptions): PdfBookmark },
  pages: ReadonlyMap<PdfPage, PdfPage>,
  isComplete: boolean,
  depth = 0,
): void {
  const { title, destination, url, bold, italic, color } = bookmark;
  const page = destination && pages.get(destination.page);

  if (depth > 100 || !(page || isComplete || leadsTo(bookmark, pages))) {
    return;
  }

  const copy = parent.add({
    title,
    ...(page && { ...destination, page }),
    url,
    bold,
    italic,
    color,
    open: bookmark.open,
  });

  for (const child of bookmark) {
    copyBookmark(child, copy, pages, isComplete, depth + 1);
  }
}

const leadsTo = (bookmark: PdfBookmark, pages: ReadonlyMap<PdfPage, PdfPage>, depth = 0): boolean =>
  bookmark.children.some(
    child =>
      (child.destination && pages.has(child.destination.page)) ||
      (depth < 100 && leadsTo(child, pages, depth + 1)),
  );

function copyAttachments(
  source: PDF,
  target: PDF,
  copier: ObjectCopier,
): AppendResult["renamedAttachments"] {
  const renamed: AppendResult["renamedAttachments"] = [];

  for (const { name, dict } of source.attachments) {
    let to = name;

    for (let i = 2; target.attachments.has(to); i++) {
      // "data.xml" becomes "data (2).xml"
      to = name.replace(/(?=\.[^.]*$)|$/, ` (${i})`);
    }

    if (to !== name) {
      renamed.push({ from: name, to });
    }

    target.attachments.register(to, copier.copy(dict));
  }

  return renamed;
}
