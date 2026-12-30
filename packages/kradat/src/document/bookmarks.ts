import type { Destination } from "../annotations/destination";
import { destinationOf, setTarget, urlOf } from "../annotations/target";
import { type Color, colorFrom, componentsOf } from "../graphics/color";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import type { DocumentContext } from "./context";
import type { PdfDocument } from "./document";

/** A bookmark leads to a place in the document, or to a web address. */
export interface AddBookmarkOptions extends Partial<Destination> {
  /** The text that viewers show */
  title: string;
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
 */
export function addBookmark(
  parent: PdfDocument | PdfBookmark,
  { title, before, open = true, ...options }: AddBookmarkOptions,
): PdfBookmark {
  const level = parent instanceof PdfBookmark ? parent : topOf(parent);
  const { context, dict } = level;
  const { objects } = context;
  const item = new PdfDict({ Title: PdfString.ofText(title), Parent: objects.refOf(dict) });
  const bookmark = new PdfBookmark(context, level, item, open);

  // First, so that nothing is left of it if there is an error
  setBookmark(bookmark, options);

  const ref = objects.add(item);
  const next = before?.dict;
  const previous = next ? next.dict("Prev") : dict.dict("Last");

  item.set("Prev", previous && objects.refOf(previous));
  item.set("Next", next && objects.refOf(next));
  (previous ?? dict).set(previous ? "Next" : "First", ref);
  (next ?? dict).set(next ? "Prev" : "Last", ref);
  changeCount(level, 1);

  return bookmark;
}

/** Change where a bookmark leads to, or how it looks. What you leave out stays as it is. */
export function setBookmark(
  bookmark: PdfBookmark,
  options: Omit<AddBookmarkOptions, "title" | "before" | "open">,
): void {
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

/** Remove a bookmark, with those below it. */
export function removeBookmark(bookmark: PdfBookmark): void {
  const { dict, parent } = bookmark;
  const { objects } = bookmark.context;
  const previous = dict.dict("Prev");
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

/** Keep the number of bookmarks that can be seen, here and above (Table 152). */
function changeCount({ dict, open, parent }: Level, change: number): void {
  const count = Math.abs(dict.number("Count") ?? 0) + change;

  // Negative if this one is closed: then nothing changes above
  dict.set("Count", (open ? count : -count) || undefined);

  if (open && parent) {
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
    const count = this.dict.number("Count") ?? 0;

    this.opensLater = value;

    if (count !== 0 && value !== count > 0) {
      this.dict.set("Count", -count);
      // Those below appear above, or disappear
      changeCount(this.parent, -count);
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
