import type { Destination } from "../annotations/destination";
import { destinationOf, setTarget, urlOf } from "../annotations/target";
import { type Color, colorFrom, componentsOf } from "../graphics/color";
import { PdfError, reportValue } from "../syntax/errors";
import { canSet, optionsOf, textFrom } from "../syntax/options";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import type { DocumentContext } from "./context";
import type { PdfDocument } from "./document";

/** A bookmark leads to a place in the document, or to a web address. */
export interface AddBookmarkOptions extends Partial<Destination> {
  /** The web address that it leads to, if it is not a `page` of the document */
  url?: string;
  /** Whether the text is bold. Defaults to false for new ones */
  bold?: boolean;
  /** Whether the text is italic. Defaults to false for new ones */
  italic?: boolean;
  /** The color of the text. Without it, viewers use their own */
  color?: Color;
  /** Whether to show the bookmarks below this one. Defaults to true */
  open?: boolean;
  /** Put it in front of this one. Without it, it comes to the end */
  before?: PdfBookmark;
}

/** What can be changed later. The `title` and `open` of a bookmark can be set as they are. */
export type SetBookmarkOptions = Omit<AddBookmarkOptions, "before" | "open">;

/** What bookmarks hang on: the document, or another bookmark (12.3.3) */
interface Level {
  readonly context: DocumentContext;
  /** The dictionary with the first and the last of them */
  readonly dict: PdfDict;
  /** What is above. Undefined for the document */
  readonly parent: Level | undefined;
  /** Whether those in it are shown */
  readonly open: boolean;
  /**
   * What each bookmark is in, as far as they were read. Lists of damaged files can have the same
   * bookmarks, or even themselves. To go through all of them would then never end
   */
  readonly owners: WeakMap<PdfDict, PdfDict>;
}

const ITALIC = 1;
const BOLD = 2;

/** The bookmarks of a document. Each can have others in `children`. */
export const getBookmarks = (pdf: PdfDocument): PdfBookmark[] =>
  // Reading should not add anything to the document
  pdf.catalog.dict("Outlines") ? childrenOf(topOf(pdf)) : [];

/**
 * Add a bookmark. It leads to a `page`, or to a `url`.
 *
 * @param parent The document, or the bookmark that it is below
 * @param title The text that viewers show
 *
 * @example
 * k.addBookmark(pdf, "Introduction", { page: pdf.pages[0] });
 */
export function addBookmark(
  parent: PdfDocument | PdfBookmark,
  title: string,
  options: AddBookmarkOptions = {},
): PdfBookmark {
  const level = parent instanceof PdfBookmark ? parent : topOf(parent);
  const { context, dict } = level;
  const { before, open = true, ...look } = optionsOf(options, context);
  const { objects } = context;
  const words = textFrom(title, "title of a bookmark", context);
  const item = new PdfDict({ Title: PdfString.ofText(words), Parent: objects.refOf(dict) });
  const bookmark = new PdfBookmark(context, level, item, open);

  // First, so that nothing is left of it if there is an error
  setBookmark(bookmark, look);

  const place = before && placeOf(before.dict, dict);

  if (before && !place) {
    reportValue(
      context,
      `"${before.title}" is not one of the bookmarks here, so nothing can be in front of it`,
      ". The new one comes to the end",
    );
  }

  const ref = objects.add(item);
  const next = place && before?.dict;
  const previous = place ? place.previous : dict.dict("Last");

  item.set("Prev", previous && objects.refOf(previous));
  item.set("Next", next && objects.refOf(next));
  (previous ?? dict).set(previous ? "Next" : "First", ref);
  (next ?? dict).set(next ? "Prev" : "Last", ref);
  changeCount(level, 1);

  return bookmark;
}

/** Change where a bookmark leads to, or how it looks. What you leave out stays as it is. */
export function setBookmark(bookmark: PdfBookmark, options: SetBookmarkOptions = {}): void {
  options = optionsOf(options, bookmark.context);

  const { page, x, y, width, height, fit, zoom, url, color } = options;
  const { dict, context } = bookmark;

  if (page) {
    setTarget(dict, { page, x, y, width, height, fit, zoom }, context);
  } else if (url !== undefined) {
    setTarget(dict, { url }, context);
  }

  if (options.bold !== undefined || options.italic !== undefined) {
    const { bold = bookmark.bold, italic = bookmark.italic } = options;

    dict.set("F", (bold ? BOLD : 0) | (italic ? ITALIC : 0) || undefined);
  }

  if (color !== undefined) {
    const components = componentsOf(color, context);

    // Only RGB is possible here
    dict.set("C", components.length === 3 ? [...components] : toRgb(components));
  }
}

/**
 * Remove a bookmark, with those below it. Nothing happens if it is not in the document anymore.
 *
 * @param bookmark One of this document, such as from `getBookmarks()`
 */
export function removeBookmark(pdf: PdfDocument, bookmark: PdfBookmark): void {
  const { dict, parent } = bookmark;
  const { objects } = bookmark.context;

  if (bookmark.context !== pdf.context) {
    throw new PdfError("foreign-object", "The bookmark belongs to another document");
  }

  const place = placeOf(dict, parent.dict);

  if (!place) {
    return;
  }

  const { previous } = place;
  const next = dict.dict("Next");

  (previous ?? parent.dict).set(previous ? "Next" : "First", next && objects.refOf(next));
  (next ?? parent.dict).set(next ? "Prev" : "Last", previous && objects.refOf(previous));
  changeCount(parent, -1 - Math.max(0, dict.number("Count") ?? 0));
}

/** What the bookmarks of a document hang on. */
function topOf({ catalog, context }: PdfDocument): Level {
  let dict = catalog.dict("Outlines");

  if (!dict) {
    dict = new PdfDict({ Type: PdfName.of("Outlines") });
    catalog.set("Outlines", context.objects.add(dict));
  }

  // Whoever starts from here sees everything as it is now
  return { context, dict, parent: undefined, open: true, owners: new WeakMap([[dict, dict]]) };
}

function childrenOf(level: Level): PdfBookmark[] {
  const { context, dict, owners } = level;
  const found = new Set<PdfDict>();

  for (let item = dict.dict("First"); item && !found.has(item); item = item.dict("Next")) {
    if ((owners.get(item) ?? dict) !== dict) {
      break;
    }

    owners.set(item, dict);
    found.add(item);
  }

  return [...found].map(item => new PdfBookmark(context, level, item));
}

/**
 * What comes in front of a bookmark in its list. Undefined if it is not there, such as after it was
 * removed: what it says about others is then no longer so.
 */
function placeOf(item: PdfDict, list: PdfDict): { previous: PdfDict | undefined } | undefined {
  const said = item.dict("Prev");

  // This is so in good files, and quick to see
  if ((said ? said.dict("Next") : list.dict("First")) === item) {
    return { previous: said };
  }

  const found = new Set<PdfDict>();
  let previous: PdfDict | undefined;

  for (let other = list.dict("First"); other && !found.has(other); other = other.dict("Next")) {
    if (other === item) {
      return { previous };
    }

    found.add(other);
    previous = other;
  }

  return undefined;
}

/** Keep the number of bookmarks that can be seen, here and above (Table 152). */
function changeCount(level: Level, change: number): void {
  const { dict, open } = level;
  const count = Math.abs(dict.number("Count") ?? 0) + change;

  // Negative if this one is closed: then nothing changes above
  dict.set("Count", (open ? count : -count) || undefined);

  if (open) {
    changeAbove(level, change);
  }
}

/** The same for what is above. Nothing there changes with a bookmark that was removed. */
function changeAbove({ dict, parent }: Level, change: number): void {
  if (parent && placeOf(dict, parent.dict)) {
    changeCount(parent, change);
  }
}

/** A bookmark. It can have others below it. */
export class PdfBookmark {
  /** @internal */
  readonly owners: WeakMap<PdfDict, PdfDict>;

  /** @internal */
  constructor(
    /** @internal */
    readonly context: DocumentContext,
    /** @internal */
    readonly parent: Level,
    /** The object of the bookmark, for what the functions do not cover */
    readonly dict: PdfDict,
    /** Whether to open it when it gets children. The file says so only when there are any */
    private opensLater = true,
  ) {
    this.owners = parent.owners;
  }

  /** The bookmarks below it. */
  get children(): PdfBookmark[] {
    return childrenOf(this);
  }

  /** The text that viewers show. */
  get title(): string {
    return this.dict.text("Title") ?? "";
  }

  set title(value: string) {
    if (!canSet(value, "text", "title of a bookmark", this.context)) {
      return;
    }

    this.dict.set("Title", PdfString.ofText(value));
  }

  /** Where it leads to in this document. */
  get destination(): Destination | undefined {
    const { objects, list } = this.context;
    const catalog = objects.trailer.dict("Root");

    return catalog && destinationOf(this.dict, catalog, list.pages);
  }

  /** The web address that it leads to. */
  get url(): string | undefined {
    return urlOf(this.dict);
  }

  /** Whether the text is bold. Change it with `setBookmark()`. */
  get bold(): boolean {
    return ((this.dict.number("F") ?? 0) & BOLD) !== 0;
  }

  /** Whether the text is italic. Change it with `setBookmark()`. */
  get italic(): boolean {
    return ((this.dict.number("F") ?? 0) & ITALIC) !== 0;
  }

  /** The color of the text, if the file says one. Change it with `setBookmark()`. */
  get color(): Color | undefined {
    return colorFrom(this.dict.numbers("C"));
  }

  /** Whether the bookmarks below are shown. */
  get open(): boolean {
    const count = this.dict.number("Count") ?? 0;

    return count === 0 ? this.opensLater : count > 0;
  }

  set open(value: boolean) {
    if (!canSet(value, "any", "open of a bookmark", this.context)) {
      return;
    }

    const count = this.dict.number("Count") ?? 0;

    this.opensLater = value;

    if (count !== 0 && value !== count > 0) {
      this.dict.set("Count", -count);
      // Those below appear above, or disappear
      changeAbove(this, -count);
    }
  }
}

/** Gray and CMYK in RGB, in the simple way that viewers do it as well (10.3). */
function toRgb(components: readonly number[]): number[] {
  if (components.length === 1) {
    const [gray] = components;

    return [gray, gray, gray];
  }

  const [cyan, magenta, yellow, black] = components;

  return [cyan, magenta, yellow].map(ink => 1 - Math.min(1, ink + black));
}
