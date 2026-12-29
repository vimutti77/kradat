import { DrawingContext } from "../graphics/context";
import { ObjectCopier, SharedObjects } from "../syntax/copy";
import { PdfDict } from "../syntax/values";
import { FontCache } from "../text/read-glyphs";
import type { PdfPage } from "./page";
import type { PageTree } from "./page-tree";
import { TagPlaces } from "./tag-places";

/** What the pages of a document share. */
export class DocumentContext extends DrawingContext {
  /** The document knows them */
  pages: () => readonly PdfPage[] = () => [];
  tree!: PageTree;
  /** Whether something was removed that nobody should find in the file anymore */
  isCleaned = false;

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

  /** What copies objects of another document to this one. */
  copierFrom(source: DocumentContext): ObjectCopier {
    source.settle();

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
