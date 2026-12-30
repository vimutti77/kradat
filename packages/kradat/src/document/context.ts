import type { RedrawTextBox } from "../annotations/annotation";
import type { Form } from "../forms/form";
import { DrawingContext } from "../graphics/context";
import { ObjectCopier, SharedObjects } from "../syntax/copy";
import { PdfDict } from "../syntax/values";
import { FontCache } from "../text/read-glyphs";
import type { AttachedFiles } from "./attachments";
import type { forgetObjects } from "./forget-objects";
import type { PdfInfo } from "./info";
import type { PageList } from "./page-list";
import { TagPlaces } from "./tag-places";

/** What the pages of a document share. */
export class DocumentContext extends DrawingContext {
  list!: PageList;
  /** Only there if something needs it, see `formOf()` */
  form: Form | undefined;
  /** Only there if something needs them, see `filesOf()` */
  files: AttachedFiles | undefined;
  /** Draws a text box of the file with another text. Only there for those who get its annotations */
  redrawTextBox: RedrawTextBox | undefined;
  info!: PdfInfo;
  /** Whether something was removed that nobody should find in the file anymore */
  isCleaned = false;
  /** What some page does not draw anymore, so that it must not stay in the lists of others either */
  readonly gone = new Set<PdfDict>();
  /** How to take that out of the lists. Only what removes things brings it, so that apps without it are smaller */
  forgetObjects: typeof forgetObjects | undefined;

  /** Remember what was copied from other documents */
  private readonly copiers = new WeakMap<
    DocumentContext,
    { copier: ObjectCopier; revision: number }
  >();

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

  /** Where the tags of the document have their content. Undefined if it has none. */
  get tagPlaces(): TagPlaces | undefined {
    const { tags } = this;

    this.settle();

    if (tags && (this.readTags?.places.tree !== tags || this.readTags.revision !== this.revision)) {
      this.readTags = { places: new TagPlaces(tags), revision: this.revision };
    }

    return tags && this.readTags?.places;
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

  /** What copies objects of another document to this one. */
  copierFrom(source: DocumentContext): ObjectCopier {
    source.finish();

    const known = this.copiers.get(source);

    // What was copied before can have changed, such as a font that has more letters now
    if (known?.revision === source.revision) {
      return known.copier;
    }

    const copier = new ObjectCopier(
      source.objects,
      this.objects,
      ({ value }) =>
        // A link to a page that is not copied would bring all pages with it
        value instanceof PdfDict && ["Page", "Pages"].includes(value.name("Type") ?? "")
          ? null
          : undefined,
      this.shared,
    );

    this.copiers.set(source, { copier, revision: source.revision });

    return copier;
  }
}
