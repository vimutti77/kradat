import type { Destination } from "../annotations/destination";
import { destinationOf, setTarget, urlOf } from "../annotations/target";
import { type Color, colorFrom, componentsOf } from "../graphics/color";
import type { Reporter } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import type { PdfPage } from "./page";

/** A bookmark leads to a place in the document, or to a web address. */
export interface BookmarkOptions extends Partial<Destination> {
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

/** What bookmarks need to know of their document */
interface Context extends Reporter {
  objects: ObjectStore;
  catalog: PdfDict;
  pages: () => readonly PdfPage[];
}

const ITALIC = 1;
const BOLD = 2;

/** A list of bookmarks: those of a document, or those below another one (12.3.3). */
abstract class BookmarkList implements Iterable<PdfBookmark> {
  /**
   * Which list each bookmark is in, as far as they were read. Lists of damaged files can have the
   * same bookmarks, or even themselves. To go through all of them would then never end
   */
  protected owners: WeakMap<PdfDict, PdfDict>;

  /** @internal */
  constructor(
    protected readonly context: Context,
    protected readonly parent: BookmarkList | undefined,
  ) {
    this.owners = parent?.owners ?? new WeakMap();
  }

  /** The dictionary that the bookmarks hang on. */
  abstract get dict(): PdfDict;

  /** The bookmarks at this level. */
  get children(): PdfBookmark[] {
    const { dict, owners } = this;
    const found = new Set<PdfDict>();

    for (let item = dict.dict("First"); item && !found.has(item); item = item.dict("Next")) {
      if ((owners.get(item) ?? dict) !== dict) {
        break;
      }

      owners.set(item, dict);
      found.add(item);
    }

    return [...found].map(item => new PdfBookmark(this.context, this, item));
  }

  [Symbol.iterator](): Iterator<PdfBookmark> {
    return this.children[Symbol.iterator]();
  }

  /** Add a bookmark to this level. It leads to a `page`, or to a `url`. */
  add({ title, before, open = true, ...options }: BookmarkOptions): PdfBookmark {
    const { objects } = this.context;
    const { dict } = this;
    const item = new PdfDict({ Title: PdfString.ofText(title), Parent: objects.refOf(dict) });
    const bookmark = new PdfBookmark(this.context, this, item, open);

    // First, so that nothing is left of it if there is an error
    bookmark.set(options);

    const ref = objects.add(item);
    const next = before?.dict;
    const previous = next ? next.dict("Prev") : dict.dict("Last");

    item.set("Prev", previous && objects.refOf(previous));
    item.set("Next", next && objects.refOf(next));
    (previous ?? dict).set(previous ? "Next" : "First", ref);
    (next ?? dict).set(next ? "Prev" : "Last", ref);
    this.count(1);

    return bookmark;
  }

  /** Keep the number of bookmarks that can be seen, here and above (Table 152). */
  protected count(change: number): void {
    const count = Math.abs(this.dict.number("Count") ?? 0) + change;

    // Negative if this one is closed: then nothing changes above
    if (this.open) {
      this.dict.set("Count", count || undefined);
      this.parent?.count(change);
    } else {
      this.dict.set("Count", -count || undefined);
    }
  }

  /** Whether the bookmarks in the list are shown. */
  abstract get open(): boolean;
}

/** The bookmarks of a document. */
export class PdfBookmarks extends BookmarkList {
  /** @internal */
  constructor(context: Context) {
    super(context, undefined);
  }

  get open(): boolean {
    return true;
  }

  get dict(): PdfDict {
    const { catalog, objects } = this.context;
    let dict = catalog.dict("Outlines");

    if (!dict) {
      dict = new PdfDict({ Type: PdfName.of("Outlines") });
      catalog.set("Outlines", objects.add(dict));
    }

    return dict;
  }

  override get children(): PdfBookmark[] {
    // Reading should not add anything to the document
    if (!this.context.catalog.dict("Outlines")) {
      return [];
    }

    // Whoever starts from here sees everything as it is now
    this.owners = new WeakMap([[this.dict, this.dict]]);

    return super.children;
  }
}

/** A bookmark. It can have others below it. */
export class PdfBookmark extends BookmarkList {
  /** @internal */
  constructor(
    context: Context,
    parent: BookmarkList,
    /** The object of the bookmark, for what this class does not cover */
    readonly dict: PdfDict,
    /** Whether to open it when it gets children. The file says so only when there are any */
    private opensLater = true,
  ) {
    super(context, parent);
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
    return destinationOf(this.dict, this.context.catalog, this.context.pages());
  }

  /** The web address that it leads to. */
  get url(): string | undefined {
    return urlOf(this.dict);
  }

  /** Whether the text is bold. Change it with `set()`. */
  get bold(): boolean {
    return ((this.dict.number("F") ?? 0) & BOLD) !== 0;
  }

  /** Whether the text is italic. Change it with `set()`. */
  get italic(): boolean {
    return ((this.dict.number("F") ?? 0) & ITALIC) !== 0;
  }

  /** The color of the text, if the file says one. Change it with `set()`. */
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
      this.parent?.["count"](-count);
    }
  }

  /** Change where it leads to, or how it looks. What you leave out stays as it is. */
  set(options: Omit<BookmarkOptions, "title" | "before" | "open">): void {
    const { page, x, y, width, height, fit, zoom, url, bold, italic, color } = options;
    const { dict } = this;

    if (page) {
      setTarget(dict, { page, x, y, width, height, fit, zoom }, this.context);
    } else if (url !== undefined) {
      setTarget(dict, { url }, this.context);
    }

    if (bold !== undefined || italic !== undefined) {
      const flags = ((bold ?? this.bold) ? BOLD : 0) | ((italic ?? this.italic) ? ITALIC : 0);

      dict.set("F", flags || undefined);
    }

    if (color !== undefined) {
      const components = componentsOf(color, this.context);

      // Only RGB is possible here
      dict.set("C", components.length === 3 ? [...components] : toRgb(components));
    }
  }

  /** Remove the bookmark, with those below it. */
  remove(): void {
    const { dict, parent, context } = this;
    const previous = dict.dict("Prev");
    const next = dict.dict("Next");

    if (parent) {
      (previous ?? parent.dict).set(
        previous ? "Next" : "First",
        next && context.objects.refOf(next),
      );
      (next ?? parent.dict).set(
        next ? "Prev" : "Last",
        previous && context.objects.refOf(previous),
      );
      parent["count"](-1 - Math.max(0, dict.number("Count") ?? 0));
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
