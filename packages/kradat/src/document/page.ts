import { addLink } from "../annotations/add-link";
import type { AnyAnnotation } from "../annotations/annotation";
import { Canvas, type DrawingTarget, type PlacedLink } from "../graphics/canvas";
import { type Box, boxFromArray, intersect, Matrix } from "../graphics/matrix";
import type { WalkOptions } from "../graphics/walk-content";
import type { ObjectCopier } from "../syntax/copy";
import { PdfError, type Reporter, reportValue } from "../syntax/errors";
import { PdfDict, PdfName, type PdfRef } from "../syntax/values";
import { quadsOf } from "../text/page-text";
import type { DocumentContext } from "./context";
import { layersOf } from "./layers";
import { PageContent, pageContent, pageResources } from "./page-content";
import { labelAt } from "./page-labels";
import { PAGE_SIZES } from "./page-size";
import type { PageEntry } from "./page-tree";

/** How far viewers rotate a page, clockwise, in degrees */
export type Rotation = 0 | 90 | 180 | 270;

/** Whether viewers can turn a page by so much (Table 30). Others show it in ways of their own. */
export function isRotation(degrees: number, reporter: Reporter, outcome: string): boolean {
  if (Number.isInteger(degrees) && degrees % 90 === 0) {
    return true;
  }

  reportValue(
    reporter,
    `A page can be rotated by 0, 90, 180 or 270 degrees, and not by ${degrees}`,
    outcome,
  );

  return false;
}

/**
 * A page. New drawings go in front of the content that it has. To draw behind it, use `background`.
 *
 * Positions are measured from the top left corner of the visible page, with y going down. This
 * includes cropping and rotation. Only the boxes are different: they define the page itself, and
 * use the coordinates of PDF files, with y going up.
 */
export class PdfPage extends Canvas {
  declare protected readonly kind: "page";
  /** @internal What was drawn on it. Undefined if that is nothing */
  content: PageContent | undefined;
  private back: Canvas | undefined;
  /** @internal The annotations as callers have them, so that each is always the same object */
  readonly known = new WeakMap<PdfDict, AnyAnnotation>();
  /** Whether somebody heard that it is not in the document anymore */
  private isTold = false;
  /** @internal This page as an object in documents that it was drawn in */
  forms = new WeakMap<
    DocumentContext,
    {
      ref: PdfRef;
      copier: ObjectCopier | undefined;
      revision: number;
      cropBox: Box;
      /** The warnings about what does not come along */
      told: Set<string>;
    }
  >();

  constructor(
    /** @internal */
    context: DocumentContext,
    /** @internal */
    readonly entry: PageEntry,
  ) {
    super(context);
  }

  /** A canvas behind the page content */
  get background(): Canvas {
    return (this.back ??= new Background(this));
  }

  /** The raw object of the page, for everything that the functions do not cover */
  get dict(): PdfDict {
    return this.entry.dict;
  }

  /** The reference to the raw object of the page */
  get ref(): PdfRef {
    return this.entry.ref;
  }

  /** The page number that viewers show, such as "iv". See `pageLabels` of the document. */
  get label(): string {
    const { objects, list } = this.context;

    return labelAt(objects.trailer.dict("Root"), list.pages.indexOf(this));
  }

  /** The visible width, after cropping and rotation */
  get width(): number {
    return this.visibleSize.width;
  }

  /** The visible height, after cropping and rotation */
  get height(): number {
    return this.visibleSize.height;
  }

  /** How far viewers rotate the page, clockwise, in degrees */
  get rotation(): Rotation {
    const degrees = this.attribute("Rotate").number("Rotate") ?? 0;
    // Damaged files can have others, which most viewers ignore
    const turns = degrees % 90 === 0 ? (((degrees / 90) % 4) + 4) % 4 : 0;

    return ([0, 90, 180, 270] as const)[turns];
  }

  /** The sheet of paper that the page is printed on */
  get mediaBox(): Readonly<Box> {
    const box = boxFromArray(this.attribute("MediaBox").numbers("MediaBox"));

    // The most common size where the page does not have any that makes sense
    if (box && box.width > 0 && box.height > 0) {
      return box;
    }

    const [width, height] = PAGE_SIZES.letter;

    return { x: 0, y: 0, width, height };
  }

  /** The visible part of the page */
  get cropBox(): Readonly<Box> {
    const box = boxFromArray(this.attribute("CropBox").numbers("CropBox"));

    return (box && intersect(box, this.mediaBox)) ?? this.mediaBox;
  }

  /** The part to print, including the margin that is cut off (the bleed) */
  get bleedBox(): Readonly<Box> {
    return this.boxOnSheet("BleedBox");
  }

  /** The size of the page after cutting */
  get trimBox(): Readonly<Box> {
    return this.boxOnSheet("TrimBox");
  }

  /** The part with the meaningful content */
  get artBox(): Readonly<Box> {
    return this.boxOnSheet("ArtBox");
  }

  /** What is beside the sheet does not count (14.11.2.1) */
  private boxOnSheet(key: string): Readonly<Box> {
    const box = boxFromArray(this.dict.numbers(key));

    return (box && intersect(box, this.mediaBox)) ?? this.cropBox;
  }

  /** Converts positions on the page into the coordinates of the PDF file */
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

  /** @internal Whether it is not in the document anymore. Damaged files can have a page twice, and one is still there then */
  get isRemoved(): boolean {
    return this.ref.value === null;
  }

  /** @internal The content, also with what was drawn a moment ago */
  get shownContent(): Uint8Array {
    this.context.settle();

    return pageContent(this.entry.dict);
  }

  /** @internal What it takes to go through the content */
  get walkOptions(): WalkOptions {
    const { context, entry } = this;
    const hidden = new Set(
      layersOf(context)
        .filter(({ visible }) => !visible)
        .map(({ ref }) => ref),
    );

    return {
      resources: pageResources(entry),
      ...this.visibleSize,
      matrix: this.matrix.inverse ?? Matrix.identity,
      isHidden: layer => hidden.has(layer),
    };
  }

  /** @internal */
  target(): DrawingTarget {
    return this.targetOn("front");
  }

  /** @internal */
  addTextLink({ box, text, link, matrix, layers, tag }: PlacedLink): void {
    const isUpright = matrix.b === 0 && matrix.c === 0;
    const [corners] = quadsOf(box);
    const [a, b, c, d] = corners.map(corner => matrix.apply(corner));

    const { dict } = addLink(
      this,
      { area: isUpright ? matrix.applyToBox(box) : { quads: [[a, b, c, d]] }, target: link },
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
    if (this.isRemoved) {
      // Tags lead to pages of the document, and would stay without what they are for
      this.context.tags?.removed();
    }

    this.checkThere();

    if (this.content?.isUndone || this.content?.isReplaced) {
      this.restart();
    }

    return (this.content ??= new PageContent(this.entry, this.context)).target(side, this.matrix);
  }

  /** @internal Look at the page anew, because something was taken out of what it draws. */
  restart(): void {
    this.content = undefined;
    this.forms = new WeakMap();
  }

  /**
   * @internal Tell once that a change is not in the document, because the page was removed. This can be meant so:
   * `drawPage()` draws it on other pages, with what is changed and drawn now.
   */
  checkThere(): void {
    if (this.isRemoved && !this.isTold) {
      const message =
        "The page was removed from the document, so changes to it are only visible where drawPage() draws the page";

      this.isTold = true;
      this.context.warn(new PdfError("invalid-use", message), [message]);
    }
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
  declare protected readonly kind: "background";

  constructor(private readonly page: PdfPage) {
    super(page.context);
  }

  get width(): number {
    return this.page.width;
  }

  get height(): number {
    return this.page.height;
  }

  target(): DrawingTarget {
    return this.page.targetOn("back");
  }

  addTextLink(link: PlacedLink): void {
    this.page.addTextLink(link);
  }
}
