import { DocumentFonts } from "../fonts/document-font";
import { type PdfPlugin, PluginSet } from "../plugins/plugins";
import type { ObjectStore } from "../syntax/store";
import { DrawingStates } from "./content";
import { DocumentImages } from "./image";

/** Something that still has to be put into the objects of the document */
export interface Pending {
  write(): void;
}

/** What all drawings in a document share. */
export class DrawingContext {
  readonly fonts: DocumentFonts;
  readonly images: DocumentImages;
  readonly states: DrawingStates;
  readonly plugins: PluginSet;
  private readonly pending = new Set<Pending>();
  /** Goes up whenever objects are changed that could be in use already */
  revision = 0;

  constructor(
    readonly objects: ObjectStore,
    plugins: readonly PdfPlugin[] = [],
  ) {
    this.fonts = new DocumentFonts(objects);
    this.images = new DocumentImages(objects);
    this.states = new DrawingStates(objects);
    this.plugins = new PluginSet(plugins);
  }

  /** Remember to write something before anyone looks at the objects. */
  changed(item: Pending): void {
    this.pending.add(item);
  }

  /** Bring the objects of the document up to date with what was drawn. */
  settle(): void {
    if (this.pending.size === 0) {
      return;
    }

    for (const item of this.pending) {
      item.write();
    }

    this.pending.clear();
    this.revision++;
  }
}
