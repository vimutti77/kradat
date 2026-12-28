import { DocumentFonts } from "../fonts/document-font";
import { type PdfPlugin, PluginSet } from "../plugins/plugins";
import type { ObjectStore } from "../syntax/store";
import { DrawingStates } from "./content";
import { DocumentGradients } from "./gradient";
import { DocumentImages } from "./image";
import type { MissingChoice, MissingText } from "./missing-text";

/** Something that still has to be put into the objects of the document */
export interface Pending {
  write(): void;
}

/** What the caller decides for a whole document */
export interface ContextOptions {
  plugins?: readonly PdfPlugin[];
  missing?: MissingChoice;
  onMissing?: (missing: MissingText) => void;
}

/** What all drawings in a document share. */
export class DrawingContext {
  readonly fonts: DocumentFonts;
  readonly images: DocumentImages;
  readonly states: DrawingStates;
  readonly gradients: DocumentGradients;
  readonly plugins: PluginSet;
  /** What to do with letters that cannot be written as they should be, if the caller said it */
  missing: MissingChoice | undefined;
  private readonly onMissing: ((missing: MissingText) => void) | undefined;
  /** Letters that the console was told about */
  private readonly told = new Set<string>();
  private readonly pending = new Set<Pending>();
  /** Goes up whenever objects are changed that could be in use already */
  revision = 0;

  constructor(
    readonly objects: ObjectStore,
    { plugins, missing, onMissing }: ContextOptions = {},
  ) {
    this.fonts = new DocumentFonts(objects);
    this.images = new DocumentImages(objects);
    this.states = new DrawingStates(objects);
    this.gradients = new DocumentGradients(objects);
    this.plugins = new PluginSet(plugins);
    this.missing = missing;
    this.onMissing = onMissing;
  }

  /** Tell about letters that are not as they should be. The console hears of each only once. */
  tell(missing: readonly MissingText[]): void {
    for (const item of missing) {
      const letters = Array.from(item.text, letter => item.reason + letter);

      if (this.onMissing) {
        this.onMissing(item);
      } else if (letters.some(letter => !this.told.has(letter))) {
        console.warn(`kradat: ${item.message}`);
      }

      for (const letter of letters) {
        this.told.add(letter);
      }
    }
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
