import type { PdfForm } from "../forms/form";
import { DrawingContext } from "../graphics/context";
import { ObjectCopier } from "../syntax/copy";
import { PdfDict } from "../syntax/values";
import { FontCache } from "../text/read-glyphs";
import { forgetObjects } from "./forget-objects";
import type { PdfPage } from "./page";
import type { PageTree } from "./page-tree";

/** What the pages of a document share. */
export class DocumentContext extends DrawingContext {
  /** Whether something was removed that nobody should find in the file anymore */
  isCleaned = false;
  /** Objects that a page does not draw anymore, because a part of them had to go */
  readonly replaced = new Set<PdfDict>();
  /** The document knows them */
  pages: () => readonly PdfPage[] = () => [];
  parts!: () => { form: PdfForm; tree: PageTree };

  /** Remember what was copied from other documents */
  private readonly copiers = new WeakMap<
    DocumentContext,
    { copier: ObjectCopier; revision: number }
  >();

  private readFonts = { cache: new FontCache(), revision: 0 };

  /** The fonts of the document, for reading text. Drawing can change them. */
  get fontCache(): FontCache {
    this.settle();

    if (this.readFonts.revision !== this.revision) {
      this.readFonts = { cache: new FontCache(), revision: this.revision };
    }

    return this.readFonts.cache;
  }

  /** Bring everything up to date before others get the objects, also with what goes through all pages. */
  finish(): void {
    this.settle();

    if (this.replaced.size > 0) {
      forgetObjects(this.replaced, this.pages(), this.parts().tree);
      this.replaced.clear();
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

    const copier = new ObjectCopier(source.objects, this.objects, ({ value }) =>
      // A link to a page that is not copied would bring all pages with it
      value instanceof PdfDict && ["Page", "Pages"].includes(value.name("Type") ?? "")
        ? null
        : undefined,
    );

    this.copiers.set(source, { copier, revision: source.revision });

    return copier;
  }
}
