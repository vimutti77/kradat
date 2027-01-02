import {
  type LinkTarget,
  pageLedTo,
  prepareTarget,
  removeTarget,
  targetIn,
} from "../annotations/target";
import { type Color, colorFrom, colorOf, componentsOf, toRgb } from "../graphics/color";
import { PdfError, reportValue } from "../syntax/errors";
import {
  type ChangeKind,
  changesOf,
  madeOf,
  nameFrom,
  needKind,
  optionsOf,
} from "../syntax/options";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import type { DocumentContext } from "./context";
import type { PdfDocument } from "./document";
import type { PdfPage } from "./page";

export interface AddBookmarkOptions {
  /**
   * What the bookmark opens: a place with its `page`, or a web address as `{ url }`. Without it,
   * the bookmark is a heading for the bookmarks below it
   */
  target?: LinkTarget;
  /** Whether the text is bold. Defaults to false for new bookmarks */
  bold?: boolean;
  /** Whether the text is italic. Defaults to false for new bookmarks */
  italic?: boolean;
  /** The color of the text, which files store as RGB. Without it, viewers use their own color */
  color?: Color;
  /** Whether viewers show the bookmarks below this one. Defaults to true */
  open?: boolean;
  /** The bookmark to insert this one before. Without it, the new bookmark comes last */
  before?: PdfBookmark;
}

/**
 * What bookmarks hang on: the document, or another bookmark (12.3.3). It never changes, so that the way up always comes
 * to an end. A bookmark gets a new one when it is found in another place
 */
interface Level {
  readonly context: DocumentContext;
  /** The dictionary with the first and the last of them */
  readonly dict: PdfDict;
  /** What is above. Undefined for the document */
  readonly parent: Level | undefined;
  /** The bookmark. Undefined for the document */
  readonly bookmark: PdfBookmark | undefined;
  /**
   * What each bookmark is in, as far as they were read. Lists of damaged files can have the same
   * bookmarks, or even themselves. To go through all of them would then never end
   */
  readonly owners: WeakMap<PdfDict, PdfDict>;
}

const ITALIC = 1;
const BOLD = 2;
const AS_BEFORE = ". Kradat keeps the old value";

/** The bookmarks at the top level of a document. The bookmarks below them are in `children`. */
export const getBookmarks = (pdf: PdfDocument): PdfBookmark[] =>
  // Reading should not add anything to the document
  pdf.catalog.dict("Outlines") ? childrenOf(topOf(pdf)) : [];

/**
 * Add a bookmark, which viewers list beside the pages.
 *
 * @param parent The document, or the bookmark to add this one to
 * @param title The text that viewers show
 * @example
 * k.addBookmark(pdf, "Introduction", { target: { page: pdf.pages[0] } });
 */
export function addBookmark(
  parent: PdfDocument | PdfBookmark,
  title: string,
  options: AddBookmarkOptions = {},
): PdfBookmark {
  return insertBookmark(parent, nameFrom(title, "title of a bookmark", parent.context), options);
}

/** The same for a title that comes from a file, where it can be empty. */
export function insertBookmark(
  parent: PdfDocument | PdfBookmark,
  title: string,
  options: AddBookmarkOptions,
): PdfBookmark {
  if (parent instanceof PdfBookmark && !isThere(parent)) {
    reportValue(
      parent.context,
      `The bookmark "${parent.title}" was removed from the document, so nothing can be added below it`,
      ". The new bookmark is not in the document either",
    );
  }

  const level = parent instanceof PdfBookmark ? levelOf(parent) : topOf(parent);
  const { context, dict } = level;
  const { before, open = true, bold, italic, color, target } = optionsOf(options, context);
  const { objects } = context;

  if (before && before.context !== context) {
    throw new PdfError("foreign-object", "The bookmark in `before` belongs to another document");
  }

  const item = new PdfDict({ Title: PdfString.ofText(title), Parent: objects.refOf(dict) });
  const bookmark = bookmarkOf(level, item, open);

  tellOldTarget(options, context);

  // First, so that nothing is left of it if there is an error
  if (target) {
    prepareTarget(target, context)?.(item);
  }

  item.set("F", (bold ? BOLD : 0) | (italic ? ITALIC : 0) || undefined);
  item.set("C", color ? rgbOf(color, context) : undefined);

  const spot = before && placeOf(before.dict, dict);

  if (before && !spot) {
    reportValue(
      context,
      `The bookmark "${before.title}" is not in this list of bookmarks, so nothing can be added before it`,
      ". Kradat adds the new bookmark at the end",
    );
  }

  const ref = objects.add(item);
  const next = spot && before?.dict;
  const previous = spot ? spot.previous : dict.dict("Last");

  item.set("Prev", previous && objects.refOf(previous));
  item.set("Next", next && objects.refOf(next));
  (previous ?? dict).set(previous ? "Next" : "First", ref);
  (next ?? dict).set(next ? "Prev" : "Last", ref);
  changeCount(level, 1);

  return bookmark;
}

/** The changes to a bookmark. Properties that you leave out stay as they are. */
export interface BookmarkChanges {
  /** The text that viewers show */
  title?: string | undefined;
  /**
   * What the bookmark opens: a place with its `page`, or a web address as `{ url }`. With `null`,
   * it leads nowhere
   */
  target?: LinkTarget | null | undefined;
  /** Whether the text is bold */
  bold?: boolean | undefined;
  /** Whether the text is italic */
  italic?: boolean | undefined;
  /** The color of the text, which files store as RGB. With `null`, viewers use their own color */
  color?: Color | null | undefined;
  /** Whether viewers show the bookmarks below this one */
  open?: boolean | undefined;
}

const KINDS: { readonly [name in keyof BookmarkChanges]-?: ChangeKind } = {
  ...{ title: "name", target: "any or nothing", bold: "no text" },
  ...{ italic: "no text", color: "any or nothing", open: "no text" },
};

/**
 * Change a bookmark. Properties that you leave out stay as they are, and `null` removes a value.
 *
 * @param bookmark A bookmark from `getBookmarks()` or `addBookmark()`
 * @example
 * k.updateBookmark(bookmark, { bold: true, target: { page: pdf.pages[2] } });
 */
export function updateBookmark(bookmark: PdfBookmark, changes: BookmarkChanges): void {
  needKind(bookmark, "object", "bookmark");

  const { context, dict } = bookmark;
  const { title, target, bold, italic, color, open } = changesOf(
    changes,
    KINDS,
    "a bookmark",
    context,
  );
  // Everything that can be wrong comes first, so that nothing changes then
  const setTarget = madeOf(target, place => prepareTarget(place, context, AS_BEFORE));
  const shown = madeOf(color, value => colorOf(value, context, AS_BEFORE));
  const rgb = shown && rgbOf(shown, context);
  const steps = [
    ...(title === undefined ? [] : [() => dict.set("Title", PdfString.ofText(title))]),
    ...(setTarget ? [() => setTarget(dict)] : []),
    ...(target === null ? [() => removeTarget(dict, context)] : []),
    ...(rgb || color === null ? [() => dict.set("C", rgb)] : []),
    ...(bold === undefined ? [] : [() => setStyle(dict, BOLD, bold)]),
    ...(italic === undefined ? [] : [() => setStyle(dict, ITALIC, italic)]),
    ...(open === undefined ? [] : [() => setOpen(bookmark, open)]),
  ];

  if (steps.length > 0) {
    checkThere(bookmark);
    steps.forEach(step => step());
  }
}

const setStyle = (dict: PdfDict, style: number, value: boolean) =>
  dict.set("F", ((dict.number("F") ?? 0) & ~style) | (value ? style : 0) || undefined);

function setOpen(bookmark: PdfBookmark, value: boolean): void {
  const { dict, open } = bookmark;
  const count = dict.number("Count") || countBelow(levelOf(bookmark));

  bookmark.opensLater = value;

  if (count !== 0 && value !== open) {
    const change = value ? Math.abs(count) : -Math.abs(count);

    dict.set("Count", change);
    // Those below appear above, or disappear
    changeAbove(bookmark, change);
  }
}

/** Before 0.5, where it leads to was among the other options. They would do nothing without a word. */
function tellOldTarget(
  options: AddBookmarkOptions & { page?: unknown; url?: unknown },
  context: DocumentContext,
): void {
  const name = (["page", "url"] as const).find(old => options[old] !== undefined);

  if (name !== undefined) {
    reportValue(
      context,
      `The "${name}" of a bookmark belongs in its "target", such as { target: { ${name} } }`,
      ". Kradat ignores it",
    );
  }
}

/**
 * Remove a bookmark, and all bookmarks below it. Nothing happens if the bookmark is not in the
 * document anymore.
 *
 * @param bookmark A bookmark of this document, such as from `getBookmarks()`
 */
export function removeBookmark(pdf: PdfDocument, bookmark: PdfBookmark): void {
  needKind(bookmark, "object", "bookmark");

  const { dict, parent } = bookmark;
  const { objects } = bookmark.context;

  if (bookmark.context !== pdf.context) {
    throw new PdfError("foreign-object", "The bookmark belongs to another document");
  }

  const place = placeOf(dict, parent.dict);

  if (!place) {
    return;
  }

  pdf.context.noteRemoval("bookmark", dict);

  const shown = 1 + Math.max(0, dict.number("Count") || countBelow(levelOf(bookmark)));
  const { previous } = place;
  const next = dict.dict("Next");

  (previous ?? parent.dict).set(previous ? "Next" : "First", next && objects.refOf(next));
  (next ?? parent.dict).set(next ? "Prev" : "Last", previous && objects.refOf(previous));

  if (next) {
    remember(next, previous);
  }

  changeCount(parent, -shown);
}

/**
 * Whether a bookmark is in the document, and not only below one that was removed. If somebody has changed the
 * dictionaries since it was found, this finds its new place.
 */
function isThere(bookmark: PdfBookmark): boolean {
  const { context } = bookmark;
  const catalog = context.objects.trailer.dict("Root");
  const top = catalog?.dict("Outlines");
  let level = levelOf(bookmark);

  while (level.parent && placeOf(level.dict, level.parent.dict)) {
    level = level.parent;
  }

  // This is so in nearly all cases, and quick to see
  if (level.dict === top) {
    return true;
  }

  const all = new Set(catalog && top ? childrenOf(topOf({ catalog, context })) : []);

  for (const other of all) {
    other.children.forEach(child => all.add(child));
  }

  return all.has(bookmark);
}

/** Tell that nobody will see a change, because the bookmark was removed. */
function checkThere(bookmark: PdfBookmark): void {
  if (!isThere(bookmark)) {
    reportValue(
      bookmark.context,
      `The bookmark "${bookmark.title}" was removed from the document`,
      ". Nobody will see the change",
    );
  }
}

/**
 * The bookmarks that lead to one of these pages, and those that they are below. Books are divided into their pages
 * one by one, and have as many bookmarks as those. So this only looks at where each of them leads to.
 *
 * It is still done again for each page. If it was remembered, it would miss what apps change in the dictionaries
 * between two calls.
 */
export function bookmarksTo(
  pdf: PdfDocument,
  pages: { has(page: PdfPage): boolean },
): ReadonlySet<PdfDict> {
  const { catalog, list } = pdf;
  const found = new Set<PdfDict>();

  eachBookmark(catalog, (bookmark, above) => {
    const page = pageLedTo(bookmark, catalog, list);

    if (page && pages.has(page)) {
      for (let next: PdfDict | undefined = bookmark; next && !found.has(next);) {
        found.add(next);
        next = above.get(next);
      }
    }
  });

  return found;
}

/**
 * Look at the dictionaries of all bookmarks, without making anything for them.
 *
 * @param visit Gets each of them once, and what those until then are below
 */
export function eachBookmark(
  catalog: PdfDict,
  visit: (bookmark: PdfDict, above: ReadonlyMap<PdfDict, PdfDict>) => void,
): void {
  /** What each bookmark is below. In damaged files, one can be in several lists, or below itself */
  const above = new Map<PdfDict, PdfDict>();
  // Not by recursion, because damaged files can have any number of levels
  const lists = [catalog.dict("Outlines")];

  for (let parent = lists.pop(); parent; parent = lists.pop()) {
    const parents: PdfDict[] = [];

    for (let item = parent.dict("First"); item && !above.has(item); item = item.dict("Next")) {
      above.set(item, parent);
      visit(item, above);

      if (item.has("First")) {
        parents.push(item);
      }
    }

    // The first of them comes next. What is in several lists is in the first one, as for `children`
    for (const item of parents.reverse()) {
      lists.push(item);
    }
  }
}

/** What the bookmarks of a document hang on. */
function topOf({ catalog, context }: Pick<PdfDocument, "catalog" | "context">): Level {
  let dict = catalog.dict("Outlines");

  if (!dict) {
    dict = new PdfDict({ Type: PdfName.of("Outlines") });
    catalog.set("Outlines", context.objects.add(dict));
  }

  // Whoever starts from here sees everything as it is now
  return {
    ...{ context, dict, parent: undefined, bookmark: undefined },
    owners: new WeakMap([[dict, dict]]),
  };
}

/** What the bookmarks below another one hang on. */
const levelOf = (bookmark: PdfBookmark): Level => {
  const { context, dict, parent } = bookmark;

  return { context, dict, parent, bookmark, owners: parent.owners };
};

function childrenOf(level: Level): PdfBookmark[] {
  const { dict, owners } = level;
  const found = new Set<PdfDict>();

  for (let item = dict.dict("First"); item && !found.has(item); item = item.dict("Next")) {
    if ((owners.get(item) ?? dict) !== dict) {
      break;
    }

    owners.set(item, dict);
    found.add(item);
  }

  return [...found].map(item => bookmarkOf(level, item));
}

/** So that callers get the same object each time, and can look for one in the list */
const known = new WeakMap<PdfDict, PdfBookmark>();

/**
 * The bookmark with a dictionary.
 *
 * @param level Where it was found. That can be another place than before, if somebody has changed the dictionaries
 */
function bookmarkOf(level: Level, item: PdfDict, opensLater?: boolean): PdfBookmark {
  let bookmark = known.get(item);

  if (bookmark) {
    bookmark.parent = level;
  } else {
    bookmark = new PdfBookmark(level.context, level, item, opensLater);
    known.set(item, bookmark);
  }

  return bookmark;
}

/** What comes in front of bookmarks that do not say it. Files can have thousands of them, which are changed one by one */
const inFront = new WeakMap<PdfDict, PdfDict>();

/** Has to be called for each bookmark that gets another one in front of it, or none */
function remember(item: PdfDict, previous: PdfDict | undefined): void {
  if (previous) {
    inFront.set(item, previous);
  } else {
    inFront.delete(item);
  }
}

/**
 * What comes in front of a bookmark in its list. Undefined if it is not there, such as after it was
 * removed: what it says about others is then no longer so.
 */
function placeOf(item: PdfDict, list: PdfDict): { previous: PdfDict | undefined } | undefined {
  const said = item.dict("Prev") ?? inFront.get(item);

  // This is so in good files, and quick to see
  if ((said ? said.dict("Next") : list.dict("First")) === item) {
    return { previous: said };
  }

  const found = new Set<PdfDict>();
  let previous: PdfDict | undefined;

  for (let other = list.dict("First"); other && !found.has(other); other = other.dict("Next")) {
    remember(other, previous);
    found.add(other);
    previous = other;
  }

  return found.has(item) ? { previous: inFront.get(item) } : undefined;
}

/** How many bookmarks can be seen here. Not all files say it for all of them, and then viewers show those below. */
function countBelow(level: Level): number {
  // Not by recursion, because damaged files can have any number of levels
  const found = childrenOf(level);
  let count = 0;

  for (const bookmark of found) {
    const below = bookmark.dict.number("Count");

    count += 1 + Math.max(0, below ?? 0);

    for (const child of below ? [] : bookmark.children) {
      found.push(child);
    }
  }

  return count;
}

/** Keep the number of bookmarks that can be seen, here and above (Table 152), after one was added or removed. */
function changeCount(level: Level, change: number): void {
  const { dict, bookmark } = level;
  const open = bookmark?.open ?? true;
  const before = dict.number("Count");
  // Not all files have the right one
  const count = before ? Math.max(0, Math.abs(before) + change) : countBelow(level);

  if (bookmark) {
    // The file only says it as long as there are some
    bookmark.opensLater = open;
  }

  // Negative if this one is closed: then nothing changes above
  dict.set("Count", (open ? count : -count) || undefined);

  if (open) {
    changeAbove(level, change);
  }
}

/** The same for what is above. Nothing there changes with a bookmark that was removed. */
function changeAbove({ dict, parent }: Pick<Level, "dict" | "parent">, change: number): void {
  if (parent && placeOf(dict, parent.dict)) {
    changeCount(parent, change);
  }
}

/** A bookmark, which can have other bookmarks below it */
export class PdfBookmark {
  /** @internal */
  constructor(
    /** @internal */
    readonly context: DocumentContext,
    /** @internal */
    public parent: Level,
    /** The raw object of the bookmark, for everything that the functions do not cover */
    readonly dict: PdfDict,
    /** @internal Whether to open it when it gets children. The file says so only when there are any */
    public opensLater = true,
  ) {}

  /** The bookmarks below this one */
  get children(): readonly PdfBookmark[] {
    return childrenOf(levelOf(this));
  }

  /** The text that viewers show */
  get title(): string {
    return this.dict.text("Title") ?? "";
  }

  /**
   * What the bookmark opens: a place with its `page`, or a `url`. Undefined if it leads nowhere, or does something else, such
   * as opening another PDF file. The action is then in `dict`.
   */
  get target(): Readonly<LinkTarget> | undefined {
    return targetIn(this.dict, this.context);
  }

  /** Whether the text is bold */
  get bold(): boolean {
    return this.hasStyle(BOLD);
  }

  /** Whether the text is italic */
  get italic(): boolean {
    return this.hasStyle(ITALIC);
  }

  /**
   * The color of the text in RGB. Undefined if the file has none, and viewers use their own color.
   */
  get color(): Color | undefined {
    return colorFrom(this.dict.numbers("C"));
  }

  private hasStyle(style: number): boolean {
    return ((this.dict.number("F") ?? 0) & style) !== 0;
  }

  /** Whether viewers show the bookmarks below this one */
  get open(): boolean {
    const count = this.dict.number("Count") ?? 0;

    return count === 0 ? this.opensLater : count > 0;
  }
}

/** Only RGB is possible here. */
const rgbOf = (color: Color, context: DocumentContext): number[] =>
  toRgb(componentsOf(color, context));
