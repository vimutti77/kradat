import { addLink } from "../annotations/add-link";
import type { PdfAnnotation } from "../annotations/annotation";
import { Canvas, type DrawingTarget, type PlacedLink } from "../graphics/canvas";
import { type Box, boxFromArray, boxToArray, intersect, Matrix, toBox } from "../graphics/matrix";
import type { WalkOptions } from "../graphics/walk-content";
import { PdfError, type Reporter, reportValue } from "../syntax/errors";
import { PdfDict, PdfName, type PdfRef } from "../syntax/values";
import { quadsOf } from "../text/page-text";
import type { DocumentContext } from "./context";
import { layersOf } from "./layers";
import { PageContent, pageContent, pageResources } from "./page-content";
import { labelAt } from "./page-labels";
import { PAGE_SIZES } from "./page-size";
import type { PageEntry } from "./page-tree";

/** How far viewers turn a page, clockwise, in degrees. */
export type Rotation = 0 | 90 | 180 | 270;

const AS_BEFORE = ". It stays as it was";

/** Whether viewers can turn a page by so much (Table 30). Others show it in ways of their own. */
export function isRotation(degrees: number, reporter: Reporter, outcome: string): boolean {
  if (Number.isInteger(degrees) && degrees % 90 === 0) {
    return true;
  }

  reportValue(
    reporter,
    `A page is turned by 0, 90, 180 or 270 degrees, and not by ${degrees}`,
    outcome,
  );

  return false;
}

/**
 * A page. What you draw on it goes in front of what it has, and in `background` behind it.
 *
 * Positions on it count from the top left corner of what a viewer shows, with y going
 * down. Cropping and rotation are taken care of. Only the boxes are different: they are
 * what defines the page, and use the coordinates of PDF files, with y going up.
 */
export class PdfPage extends Canvas {
  declare protected readonly kind: "page";
  /** @internal What was drawn on it. Undefined if that is nothing */
  content: PageContent | undefined;
  private back: Canvas | undefined;
  /** @internal The annotations as callers have them, so that each is always the same object */
  readonly known = new WeakMap<PdfDict, PdfAnnotation>();
  /** Whether somebody heard that it is not in the document anymore */
  private isTold = false;
  /** @internal This page as an object in documents that it was drawn in */
  forms = new WeakMap<DocumentContext, { ref: PdfRef; revision: number }>();

  constructor(
    /** @internal */
    context: DocumentContext,
    /** @internal */
    readonly entry: PageEntry,
  ) {
    super(context);
  }

  /** To draw behind what the page has. */
  get background(): Canvas {
    return (this.back ??= new Background(this));
  }

  /** The object of the page, for what the functions do not cover. */
  get dict(): PdfDict {
    return this.entry.dict;
  }

  /** The reference to the object of the page. */
  get ref(): PdfRef {
    return this.entry.ref;
  }

  /** The number that viewers show for the page, such as "iv". See `pageLabels` of the document. */
  get label(): string {
    const { objects, list } = this.context;

    return labelAt(objects.trailer.dict("Root"), list.pages.indexOf(this));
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
    if (isRotation(degrees, this.context, AS_BEFORE)) {
      this.checkThere();
      this.dict.set("Rotate", degrees);
    }
  }

  /** The sheet that the page is printed on. */
  get mediaBox(): Readonly<Box> {
    const box = boxFromArray(this.attribute("MediaBox").numbers("MediaBox"));

    // The most common size where the page does not have any that makes sense
    if (box && box.width > 0 && box.height > 0) {
      return box;
    }

    const [width, height] = PAGE_SIZES.letter;

    return { x: 0, y: 0, width, height };
  }

  set mediaBox(box: Box) {
    this.setBox("MediaBox", box);
  }

  /** The part that viewers show. */
  get cropBox(): Readonly<Box> {
    const box = boxFromArray(this.attribute("CropBox").numbers("CropBox"));

    return (box && intersect(box, this.mediaBox)) ?? this.mediaBox;
  }

  set cropBox(box: Box) {
    this.setBox("CropBox", box);
  }

  /** What to print, with a margin for cutting. */
  get bleedBox(): Readonly<Box> {
    return boxFromArray(this.dict.numbers("BleedBox")) ?? this.cropBox;
  }

  set bleedBox(box: Box) {
    this.setBox("BleedBox", box);
  }

  /** The size after cutting. */
  get trimBox(): Readonly<Box> {
    return boxFromArray(this.dict.numbers("TrimBox")) ?? this.cropBox;
  }

  set trimBox(box: Box) {
    this.setBox("TrimBox", box);
  }

  /** The part with content that matters. */
  get artBox(): Readonly<Box> {
    return boxFromArray(this.dict.numbers("ArtBox")) ?? this.cropBox;
  }

  set artBox(box: Box) {
    this.setBox("ArtBox", box);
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

    return (this.content ??= new PageContent(this.entry, this.context)).target(side, this.matrix);
  }

  /** @internal Look at the page anew, because something was taken out of what it draws. */
  restart(): void {
    this.content = undefined;
    this.forms = new WeakMap();
  }

  /**
   * Tell once that a change is not in the document, because the page was removed. This can be meant so:
   * `drawPage()` draws it on other pages, with what is changed and drawn now.
   */
  private checkThere(): void {
    if (this.isRemoved && !this.isTold) {
      const message =
        "The page is not in the document anymore, so changes to it are only seen where drawPage() draws the page";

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

  /** No document can be saved with numbers that are none. */
  private setBox(key: string, box: Box): void {
    const { x, y, width, height } = toBox(box);

    if ([x, y, width, height].every(value => Number.isFinite(value))) {
      this.checkThere();
      this.dict.set(key, boxToArray(box));
    } else {
      reportValue(
        this.context,
        `The ${key} of a page cannot be ${width} × ${height} at ${x}, ${y}`,
        AS_BEFORE,
      );
    }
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
