import { type Box, boxFromArray, boxToArray, intersect, Matrix } from "../graphics/matrix";
import type { PdfDict, PdfRef } from "../syntax/values";
import { sizeOf } from "./page-size";
import type { PageEntry } from "./page-tree";

export type Rotation = 0 | 90 | 180 | 270;

/**
 * A page.
 *
 * Positions on it count from the top left corner of what a viewer shows, with y going
 * down. Cropping and rotation are taken care of. Only the boxes are different: they are
 * what defines the page, and use the coordinates of PDF files, with y going up.
 */
export class PdfPage {
  constructor(
    /** @internal */
    readonly entry: PageEntry,
  ) {}

  /** The object of the page, for what this class does not cover. */
  get dict(): PdfDict {
    return this.entry.dict;
  }

  get ref(): PdfRef {
    return this.entry.ref;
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

    switch (this.rotation) {
      case 90:
        return new Matrix(0, 1, 1, 0, x, y);
      case 180:
        return new Matrix(-1, 0, 0, 1, x + width, y);
      case 270:
        return new Matrix(0, -1, -1, 0, x + width, y + height);
      default:
        return new Matrix(1, 0, 0, -1, x, y + height);
    }
  }

  private get visibleSize(): { width: number; height: number } {
    const { width, height } = this.cropBox;

    return this.rotation % 180 === 0 ? { width, height } : { width: height, height: width };
  }

  /** The dictionary that has an entry: that of the page, or what it takes from above. */
  private attribute(key: string): PdfDict {
    return this.dict.get(key) === undefined ? this.entry.inherited : this.dict;
  }
}
