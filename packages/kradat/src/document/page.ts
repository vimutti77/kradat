import { PdfAnnotations } from "../annotations/annotations";
import { Canvas, type DrawingTarget, type PlacedLink, type Placement } from "../graphics/canvas";
import { type Box, boxFromArray, boxToArray, intersect, Matrix } from "../graphics/matrix";
import { type PageImage, readImages } from "../graphics/page-image";
import type { WalkOptions } from "../graphics/walk-content";
import { reportValue } from "../syntax/errors";
import { PdfDict, PdfName, type PdfRef, PdfStream, type PdfValue } from "../syntax/values";
import { joinAccents } from "../text/accents";
import { type Area, PageText, quadsOf, type ReadTextOptions } from "../text/page-text";
import { readGlyphs } from "../text/read-glyphs";
import type { DocumentContext } from "./context";
import { copyLayers, PdfLayers } from "./layers";
import {
  ownResources,
  PageContent,
  pageContent,
  pageResources,
  withoutMarks,
  withoutMarksInside,
} from "./page-content";
import { labelAt } from "./page-labels";
import { sizeOf } from "./page-size";
import type { PageEntry } from "./page-tree";
import { redact, type RedactOptions } from "./redact";

/** How far viewers turn a page, clockwise, in degrees. */
export type Rotation = 0 | 90 | 180 | 270;

/**
 * A page. What you draw on it goes in front of what it has, and in `background` behind it.
 *
 * Positions on it count from the top left corner of what a viewer shows, with y going
 * down. Cropping and rotation are taken care of. Only the boxes are different: they are
 * what defines the page, and use the coordinates of PDF files, with y going up.
 */
export class PdfPage extends Canvas {
  /** Links and comments */
  readonly annotations: PdfAnnotations;
  private content: PageContent | undefined;
  private back: Canvas | undefined;
  /** This page as an object in documents that it was drawn in */
  private forms = new WeakMap<DocumentContext, { ref: PdfRef; revision: number }>();

  constructor(
    /** @internal */
    override readonly context: DocumentContext,
    /** @internal */
    readonly entry: PageEntry,
  ) {
    super(context);
    this.annotations = new PdfAnnotations(this);
  }

  /** To draw behind what the page has. */
  get background(): Canvas {
    return (this.back ??= new Background(this));
  }

  /** The object of the page, for what this class does not cover. */
  get dict(): PdfDict {
    return this.entry.dict;
  }

  /** The reference to the object of the page. */
  get ref(): PdfRef {
    return this.entry.ref;
  }

  /** The number that viewers show for the page, such as "iv". See `pageLabels` of the document. */
  get label(): string {
    const { objects, pages } = this.context;

    return labelAt(objects.trailer.dict("Root"), pages().indexOf(this));
  }

  /** Width as shown, after cropping and rotation. */
  get width(): number {
    return this.visibleSize.width;
  }

  /** Height as shown, after cropping and rotation. */
  get height(): number {
    return this.visibleSize.height;
  }

  /** How far a viewer turns the page, clockwise. */
  get rotation(): Rotation {
    const degrees = this.attribute("Rotate").number("Rotate") ?? 0;
    const turns = ((Math.round(degrees / 90) % 4) + 4) % 4;

    return ([0, 90, 180, 270] as const)[turns];
  }

  set rotation(degrees: Rotation) {
    this.dict.set("Rotate", degrees);
  }

  /** The sheet that the page is printed on. */
  get mediaBox(): Box {
    const box = boxFromArray(this.attribute("MediaBox").numbers("MediaBox"));

    // The most common size where the page does not have any that makes sense
    return box && box.width > 0 && box.height > 0 ? box : { x: 0, y: 0, ...sizeOf("letter") };
  }

  set mediaBox(box: Box) {
    this.dict.set("MediaBox", boxToArray(box));
  }

  /** The part that viewers show. */
  get cropBox(): Box {
    const box = boxFromArray(this.attribute("CropBox").numbers("CropBox"));

    return (box && intersect(box, this.mediaBox)) ?? this.mediaBox;
  }

  set cropBox(box: Box) {
    this.dict.set("CropBox", boxToArray(box));
  }

  /** What to print, with a margin for cutting. */
  get bleedBox(): Box {
    return boxFromArray(this.dict.numbers("BleedBox")) ?? this.cropBox;
  }

  set bleedBox(box: Box) {
    this.dict.set("BleedBox", boxToArray(box));
  }

  /** The size after cutting. */
  get trimBox(): Box {
    return boxFromArray(this.dict.numbers("TrimBox")) ?? this.cropBox;
  }

  set trimBox(box: Box) {
    this.dict.set("TrimBox", boxToArray(box));
  }

  /** The part with content that matters. */
  get artBox(): Box {
    return boxFromArray(this.dict.numbers("ArtBox")) ?? this.cropBox;
  }

  set artBox(box: Box) {
    this.dict.set("ArtBox", boxToArray(box));
  }

  /** Turns positions on the page into the coordinates of the PDF file. */
  get matrix(): Matrix {
    const { x, y, width, height } = this.cropBox;
    const point = 1 / this.unit;

    switch (this.rotation) {
      case 90:
        return new Matrix(0, point, point, 0, x, y);
      case 180:
        return new Matrix(-point, 0, 0, point, x + width, y);
      case 270:
        return new Matrix(0, -point, -point, 0, x + width, y + height);
      default:
        return new Matrix(point, 0, 0, -point, x, y + height);
    }
  }

  /**
   * Draw a page of this document or of another one, as it looks now. Links, form fields and other
   * annotations do not come along. Gives the box that it takes.
   *
   * @param page The page to draw. Without a size, it is as large as it is itself
   */
  drawPage(page: PdfPage, placement: Placement): Box {
    const { width, height } = page;

    return this.drawObject(
      {
        ref: page.formIn(this.context),
        width,
        height,
        toUnit: (page.matrix.inverse ?? Matrix.identity).then(Matrix.scale(1 / width, 1 / height)),
      },
      placement,
    );
  }

  /**
   * Read the text that the page shows, as it is now, with the positions of all of it. Text
   * in hidden layers, form fields and other annotations is not part of it.
   */
  readText({ columns = true }: ReadTextOptions = {}): PageText {
    const { fontCache: fonts } = this.context;
    let effortLimit = typeof columns === "object" ? columns.searchEffortLimit : undefined;

    if (effortLimit !== undefined && !(effortLimit >= 0)) {
      reportValue(
        this.context,
        `The searchEffortLimit for columns cannot be ${effortLimit}`,
        ". It is the usual one",
      );
      effortLimit = undefined;
    }

    return new PageText(
      joinAccents(readGlyphs(this.shownContent, { ...this.walkOptions, fonts })),
      columns === false ? 0 : effortLimit,
    );
  }

  /**
   * Read the images that the page shows, as it is now, in the order that it draws them. Images in
   * hidden layers and in annotations are not part of them.
   */
  readImages(): PageImage[] {
    return readImages(this.context, this.shownContent, this.walkOptions);
  }

  /**
   * Remove everything in some parts of the page, and cover them: text, also if nobody can see it, lines, and
   * the pixels of images, with the comments, links and form fields there. Nobody can find it in the file
   * after that. It does not look at other pages, bookmarks, attachments and the title.
   *
   * @param area A box, or what `find()` gives, or several of them
   */
  redact(area: Area | readonly Area[], options: RedactOptions = {}): void {
    redact(this, "quads" in area || "width" in area ? [area] : area, options);
  }

  /** The content, also with what was drawn a moment ago */
  private get shownContent(): Uint8Array {
    this.context.settle();

    return pageContent(this.entry.dict);
  }

  /** What it takes to go through the content */
  private get walkOptions(): WalkOptions {
    const { context, entry } = this;
    const hidden = new Set(
      [...(layersOf(context) ?? [])].filter(({ visible }) => !visible).map(({ ref }) => ref),
    );

    return {
      resources: pageResources(entry),
      ...this.visibleSize,
      matrix: this.matrix.inverse ?? Matrix.identity,
      isHidden: layer => hidden.has(layer),
    };
  }

  /** The page as a form XObject of a document (8.10). */
  private formIn(target: DocumentContext): PdfRef {
    const { context, entry } = this;

    context.settle();

    const known = this.forms.get(target);
    // In the same document, changes of fonts and images need no new copy of the page
    const revision = target === context ? (this.content?.revision ?? 0) : context.revision;

    if (known?.revision === revision) {
      return known.ref;
    }

    const copy =
      target === context
        ? <T extends PdfValue>(value: T) => value
        : <T extends PdfValue>(value: T) => target.copierFrom(context).copy(value);
    const from = pageResources(entry);
    const resources = copy(target === context ? ownResources(entry) : from);
    const content = pageContent(entry.dict);
    const dict = new PdfDict({
      Type: PdfName.of("XObject"),
      Subtype: PdfName.of("Form"),
      BBox: boxToArray(this.cropBox),
      // The page can get this object among its own resources
      Resources: target.tags ? withoutMarksInside(resources, from, target.objects) : resources,
      Group: copy(entry.dict.get("Group") ?? null),
    });
    const ref = target.objects.add(
      new PdfStream(dict, target.tags ? withoutMarks(content, from) : content),
    );
    const [layers, others] = [layersOf(context), layersOf(target)];

    // The document says which ones are hidden, and not the content
    if (layers && others && target !== context) {
      copyLayers(layers, others, target.copierFrom(context));
    }

    this.forms.set(target, { ref, revision });

    return ref;
  }

  protected target(): DrawingTarget {
    return this.targetOn("front");
  }

  /** @internal */
  addTextLink({ box, text, link, matrix, layers, tag }: PlacedLink): void {
    const isUpright = matrix.b === 0 && matrix.c === 0;
    const [corners] = quadsOf(box);
    const [a, b, c, d] = corners.map(corner => matrix.apply(corner));

    const { dict } = this.annotations.addLink(
      isUpright ? matrix.applyToBox(box) : { quads: [[a, b, c, d]] },
      link,
      // Screen readers need words for a place
      { tag, contents: this.context.tags && "page" in link ? text : undefined },
    );
    const [layer, ...others] = new Set(layers);

    if (layer) {
      dict.set(
        "OC",
        others.length === 0
          ? layer
          : new PdfDict({
              Type: PdfName.of("OCMD"),
              OCGs: [layer, ...others],
              P: PdfName.of("AllOn"),
            }),
      );
    }
  }

  /** @internal */
  targetOn(side: "front" | "back"): DrawingTarget {
    return (this.content ??= new PageContent(this.entry, this.context)).target(side, this.matrix);
  }

  /** @internal Look at the page anew, because something was taken out of what it draws. */
  restart(): void {
    this.content = undefined;
    this.forms = new WeakMap();
  }

  /** How many points a unit of the page is. Plans have large ones, because a page can only have 14400 (8.3.2.3) */
  private get unit(): number {
    const unit = this.dict.number("UserUnit") ?? 1;

    return unit > 0 && Number.isFinite(unit) ? unit : 1;
  }

  private get visibleSize(): { width: number; height: number } {
    const { cropBox, unit } = this;
    const [width, height] = [cropBox.width * unit, cropBox.height * unit];

    return this.rotation % 180 === 0 ? { width, height } : { width: height, height: width };
  }

  /** The dictionary that has an entry: that of the page, or what it takes from above. */
  private attribute(key: string): PdfDict {
    return this.dict.get(key) === undefined ? this.entry.inherited : this.dict;
  }
}

class Background extends Canvas {
  constructor(private readonly page: PdfPage) {
    super(page.context);
  }

  get width(): number {
    return this.page.width;
  }

  get height(): number {
    return this.page.height;
  }

  protected target(): DrawingTarget {
    return this.page.targetOn("back");
  }

  addTextLink(link: PlacedLink): void {
    this.page.addTextLink(link);
  }
}

function layersOf(context: DocumentContext): PdfLayers | undefined {
  const catalog = context.objects.trailer.dict("Root");

  return catalog && new PdfLayers(context, catalog);
}
