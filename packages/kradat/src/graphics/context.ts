import { DocumentFonts } from "../fonts/document-font";
import type { Font } from "../fonts/font";
import { TrueTypeFont } from "../fonts/truetype";
import { type PdfPlugin, PluginSet, pluginsOf } from "../plugins/plugins";
import { isDevelopment, PdfError } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import type { PdfDict } from "../syntax/values";
import { DrawingStates } from "./content";
import { DocumentGradients } from "./gradient";
import { DocumentImages } from "./image";
import { type TagContext, TagTree } from "./tags";
import type { TextContext, TextFragment, TextLayout, TextLinkStyle } from "./text-layout";
import { linkStyleOf } from "./values";

/** Something that still has to be put into the objects of the document */
export interface Pending {
  write(): void;
}

/** What the caller decides for a whole document */
export interface ContextOptions {
  plugins?: readonly PdfPlugin[];
  onError?: (error: PdfError) => void;
  onWarning?: (warning: PdfError) => void;
  autoTag?: boolean;
  linkStyle?: TextLinkStyle;
}

/** What all drawings in a document share. */
export class DrawingContext implements TextContext, TagContext {
  readonly fonts: DocumentFonts;
  readonly images: DocumentImages;
  readonly states: DrawingStates;
  readonly gradients: DocumentGradients;
  readonly plugins: PluginSet;
  readonly autoTag: boolean;
  readonly linkStyle: TextLinkStyle | undefined;
  /** Whether nobody is asked about letters that are missing, because there is a better way */
  isStrict = false;
  /** Whether something is drawn that nobody sees, and that comes again */
  private isTrial = false;
  private readonly onError: ((error: PdfError) => void) | undefined;
  private readonly onWarning: ((warning: PdfError) => void) | undefined;
  /** What the console was told about */
  private readonly told = new Set<string>();
  /** Texts whose missing letters the caller knows, and goes on without them */
  private readonly accepted = new WeakSet<TextLayout>();
  /** Fonts with letters in several colors that the caller knows about */
  private readonly colored = new WeakSet<Font>();
  private readonly pending = new Set<Pending>();
  private tagTree: { of: PdfDict; tree: TagTree } | undefined;
  /** Goes up whenever objects are changed that could be in use already */
  revision = 0;

  constructor(
    readonly objects: ObjectStore,
    /** What the caller has said, for documents that are made of this one */
    readonly given: ContextOptions = {},
  ) {
    const { plugins, onError, onWarning, autoTag = true, linkStyle } = given;

    this.fonts = new DocumentFonts(objects);
    this.images = new DocumentImages(objects);
    this.states = new DrawingStates(objects);
    this.gradients = new DocumentGradients(this);
    this.onError = onError;
    this.onWarning = onWarning;
    this.plugins = new PluginSet(plugins && pluginsOf(plugins, this));
    this.autoTag = autoTag;
    this.linkStyle = linkStyleOf(linkStyle, this);
  }

  /** The tags of the document. Undefined if it has none. */
  get tags(): TagTree | undefined {
    const catalog = this.objects.trailer.dict("Root");
    const dict = catalog?.dict("StructTreeRoot");

    // Without the mark, there can be parts that no tag says anything about (14.8.1)
    if (!dict || !catalog?.dict("MarkInfo")?.bool("Marked")) {
      return undefined;
    }

    if (this.tagTree?.of !== dict) {
      this.tagTree = { of: dict, tree: new TagTree(this, dict) };
    }

    return this.tagTree.tree;
  }

  /** Whoever has `onError` only hears of text that is drawn, and not of what is only measured */
  get stopsAtMissing(): boolean {
    return this.isStrict || (!this.onError && isDevelopment());
  }

  /**
   * Tell about something that is not as the caller wants it. This throws if it is a reason to stop.
   * If nobody decides about that, it is an error during development, and otherwise a warning.
   *
   * @param about What the console hears of only once
   * @param outcome What it hears besides, about how it went on
   */
  report(error: PdfError, about: readonly string[], outcome = ""): void {
    if (!this.onError) {
      if (isDevelopment()) {
        throw error;
      }

      this.warn(error, about, outcome);
    } else if (!this.isTrial) {
      this.onError(error);
    }
  }

  /**
   * The same for what is no mistake, but can look a little different: a warning in development too.
   * `onError` does not hear of it, so that those who throw there only stop at mistakes.
   */
  warn(error: PdfError, about: readonly string[], outcome = ""): void {
    if (this.isTrial) {
      return;
    }

    if (this.onWarning) {
      this.onWarning(error);
    } else if (about.some(item => !this.told.has(item))) {
      console.warn(`kradat: ${error.message}${outcome}`);
    }

    about.forEach(item => this.told.add(item));
  }

  /** Tell about letters of a text that are not as they should be. Do that before anything changes. */
  accept(layout: TextLayout): void {
    if (layout.missing.length === 0 || this.accepted.has(layout)) {
      return;
    }

    for (const error of layout.missing) {
      this.report(
        error,
        Array.from(error.text ?? "", letter => error.code + letter),
      );
    }

    if (!this.isTrial) {
      this.accepted.add(layout);
    }
  }

  /** Tell about letters with several colors, once for each font: Kradat draws text in one color. */
  tellColors({ font, glyphs }: Pick<TextFragment, "font" | "glyphs">): void {
    const { file } = font;

    if (this.isTrial || this.colored.has(font) || !(file instanceof TrueTypeFont)) {
      return;
    }

    const letter = glyphs.find(({ glyph }) => file.isColored(glyph));

    if (letter) {
      const message = `Kradat cannot draw the colors that the font ${font.name} has for ${letter.text}`;

      this.colored.add(font);
      this.warn(
        new PdfError("unsupported", message),
        [message],
        ". Kradat draws the letters of this font in one color",
      );
    }
  }

  /** Try to draw something. Nobody hears of what is wrong with it, unless that is a reason to stop. */
  try<T>(draw: () => T): T {
    const { isTrial } = this;

    this.isTrial = true;

    try {
      return draw();
    } finally {
      this.isTrial = isTrial;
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
