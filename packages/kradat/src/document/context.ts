import type { RemovedAnnotations } from "../annotations/removed-annotations";
import type { Form } from "../forms/form";
import { chainOf, nameOf } from "../forms/form-objects";
import { DrawingContext } from "../graphics/context";
import { ObjectCopier, SharedObjects } from "../syntax/copy";
import { PdfDict, PdfRef, PdfString, type PdfValue } from "../syntax/values";
import { FontCache } from "../text/read-glyphs";
import type { AttachedFiles } from "./attachments";
import type { forgetObjects } from "./forget-objects";
import type { PdfInfo } from "./info";
import type { PageList } from "./page-list";
import { TagPlaces } from "./tag-places";

/** What has a function to remove it */
type RemovedKind = "page" | "annotation" | "attachment" | "field" | "bookmark";

/**
 * What stands for something that belongs to a page, and refers to more than anybody wants to have in the other document,
 * if the page is not copied. Undefined for everything else.
 */
function leftOut(dict: PdfDict): PdfValue | undefined {
  const kind = dict.name("Subtype");

  // A link to a page would bring all pages with it
  if (["Page", "Pages"].includes(dict.name("Type") ?? "")) {
    return null;
  }

  // Links can lead to an element of the tags (ISO 32000-2, 12.3.2.3), and with it to all others and what they say. The tags of
  // the pages are copied on their own
  if (dict.name("Type") === "StructElem" || (dict.has("S") && dict.dict("P")?.has("K"))) {
    return null;
  }

  // The same for an article and its parts on other pages (12.4.3)
  if (isBead(dict) || isBead(dict.dict("F"))) {
    return null;
  }

  // Buttons can refer to the fields that they send or empty, which would come along with what is filled in. They can name
  // them as well (12.7.5.2)
  if (
    kind === "Widget" ||
    dict.has("FT") ||
    (kind === undefined && dict.has("T") && (dict.has("Kids") || dict.has("Parent")))
  ) {
    // One of the places of a field has no name of its own. With that of the field, a button that hides it would hide all
    // others too (12.6.4.10)
    return dict.has("T") ? PdfString.ofText(nameOf(chainOf(dict))) : null;
  }

  // Comments can refer to the one that they answer. The window of one is not in all files on the page
  return kind !== undefined && kind !== "Popup" && dict.has("Rect") ? null : undefined;
}

/** Whether it is a part of an article. All of them have these entries */
const isBead = (dict: PdfDict | undefined): boolean =>
  dict !== undefined && ["N", "V", "R"].every(key => dict.has(key));

interface KnownCopiers {
  /** The one that knows all pages that came along */
  last: ObjectCopier;
  /** With and without `keepPieceInfo`, because apps can use both in turn */
  all: Map<boolean, { copier: ObjectCopier; revision: number }>;
}

/** What the pages of a document share. */
export class DocumentContext extends DrawingContext {
  list!: PageList;
  /** Only there if something needs it, see `formOf()` */
  form: Form | undefined;
  /** Only there if something needs them, see `filesOf()` */
  files: AttachedFiles | undefined;
  /** Only there if something removes annotations */
  removedAnnotations: RemovedAnnotations | undefined;
  info!: PdfInfo;
  /** Whether something was removed that nobody should find in the file anymore */
  isCleaned = false;
  /** What was removed from the document, but is still in the file that it came from. By what it was, such as "page" */
  readonly leftInFile = new Map<RemovedKind, Set<PdfDict>>();
  /** What some page does not draw anymore, so that it must not stay in the lists of others either */
  readonly gone = new Set<PdfDict>();
  /** How to take that out of the lists. Only what removes things brings it, so that apps without it are smaller */
  forgetObjects: typeof forgetObjects | undefined;

  /** Remember what was copied from other documents */
  private readonly copiers = new WeakMap<DocumentContext, KnownCopiers>();

  /** What came from other documents, for all of them together */
  private readonly shared = new SharedObjects(this.objects);

  private readFonts = { cache: new FontCache(), revision: 0 };
  private readTags: { places: TagPlaces; revision: number } | undefined;

  /** The fonts of the document, for reading text. Drawing can change them. */
  get fontCache(): FontCache {
    this.settle();

    if (this.readFonts.revision !== this.revision) {
      this.readFonts = { cache: new FontCache(), revision: this.revision };
    }

    return this.readFonts.cache;
  }

  override settle(): void {
    // Before the tags, which lose what is gone
    this.removedAnnotations?.write();
    super.settle();
  }

  /** Where the tags of the document have their content. Undefined if it has none. */
  get tagPlaces(): TagPlaces | undefined {
    const { tags } = this;

    this.settle();

    if (tags && (this.readTags?.places.tree !== tags || this.readTags.revision !== this.revision)) {
      this.readTags = { places: new TagPlaces(tags), revision: this.revision };
    }

    return tags && this.readTags?.places;
  }

  /** Remember that somebody has removed something, because it stays in the file if changes are added at its end. */
  noteRemoval(kind: RemovedKind, dict: PdfDict): void {
    if (this.objects.isInFile(dict)) {
      this.leftInFile.set(kind, (this.leftInFile.get(kind) ?? new Set()).add(dict));
    }
  }

  /** Bring everything up to date before others get the objects, also with what goes through all pages. */
  finish(): void {
    const { gone, objects, list } = this;

    this.settle();

    if (gone.size > 0) {
      this.forgetObjects?.({ gone, objects, tree: list.tree });
      gone.clear();
    }
  }

  /**
   * What copies objects of another document to this one. For pages, use `copierFor()`, which knows their layers.
   *
   * @param options.keepPieceInfo See the option of `addPagesFrom()`
   * @param options.isNew Whether something else than the content has changed since the last time
   */
  copierFrom(
    source: DocumentContext,
    { keepPieceInfo = false, isNew = false }: { keepPieceInfo?: boolean; isNew?: boolean } = {},
  ): ObjectCopier {
    source.finish();

    const { revision } = source;
    const known = this.copiers.get(source);
    const all: KnownCopiers["all"] = isNew || !known ? new Map() : known.all;
    let copier = all.get(keepPieceInfo)?.copier;

    // What was copied before can have changed, such as a font that has more letters now
    if (!copier || all.get(keepPieceInfo)?.revision !== revision) {
      copier = new ObjectCopier(
        source.objects,
        this.objects,
        ({ value }) => (value instanceof PdfDict ? leftOut(value) : undefined),
        this.shared,
      );
      copier.keepPieceInfo = keepPieceInfo;
      all.set(keepPieceInfo, { copier, revision });
    }

    // Links to pages that came along before still lead to them
    for (const { ref } of known && known.last !== copier ? source.list.pages : []) {
      const copy = known!.last.copyOf(ref);

      if (copy instanceof PdfRef && copy.value) {
        copier.assign(ref, copy);
      }
    }

    this.copiers.set(source, { last: copier, all });

    return copier;
  }
}
