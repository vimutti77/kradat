/**
 * The images that a page shows. Reading them is a function and not a method of the page, so that
 * bundlers leave it out of apps that do not need it.
 */

import type { PdfPage } from "../document/page";
import { type PdfDict, type PdfRef, PdfStream, type PdfValue } from "../syntax/values";
import type { Quad } from "../text/page-text";
import type { DrawingContext } from "./context";
import { BLACK, chooseFill, type Fill, fillOfPattern, inkOf } from "./fill";
import {
  attempt,
  type ImageFile,
  imageFile,
  type ImageFileOptions,
  type ReportImage,
} from "./image-file";
import { type Box, boxAround, boxFromArray, intersect, Matrix, type Point } from "./matrix";
import { ContentWalker, ownMatrix, type WalkOptions } from "./walk-content";

const NO_COLOR = "\nThe file of the picture is black";

/** An image on a page. */
export class PageImage {
  /** The box around it, from the top left corner of the page */
  readonly box: Box;
  /**
   * Its corners: where the top left one of the picture is, then the top right, bottom right and
   * bottom left one. They tell how it is turned.
   */
  readonly quad: Quad;
  /** In pixels, as it is stored */
  readonly width: number;
  /** In pixels, as it is stored */
  readonly height: number;
  /** The same for all places that show the same image. Images inside of the content have none */
  readonly ref: PdfRef | undefined;

  /** @internal */
  constructor(
    private readonly context: DrawingContext,
    private readonly image: PdfStream,
    ref: PdfRef | undefined,
    private readonly resources: PdfDict,
    private readonly fill: Fill,
    quad: Quad,
  ) {
    this.quad = quad;
    this.box = boxAround(quad);
    this.ref = ref;
    this.width = image.dict.number("Width") ?? 0;
    this.height = image.dict.number("Height") ?? 0;
  }

  /**
   * The image as a file: a JPEG file as it was put into the document, and a PNG file of all others.
   * JPEG files get the color profile that the document has for them. Stencils have the color that the
   * page draws them with.
   *
   * Images that Kradat cannot read are an error during development. In production, that is a warning
   * and the result is undefined, or `onError` of the document decides. Only JPEG 2000 files stay as
   * they are then. If a part of an image is damaged, there is a warning, and a file with the rest.
   */
  toFile(options: ImageFileOptions = {}): ImageFile | undefined {
    const report: ReportImage = (error, outcome, isWarning) =>
      this.context[isWarning ? "warn" : "report"](error, [error.message + outcome], outcome);
    const ink = this.image.dict.bool("ImageMask")
      ? attempt(
          () => inkOf(this.fill),
          error => report(error, NO_COLOR),
        )
      : undefined;

    return imageFile(this.image, this.resources, report, ink, options);
  }
}

interface State {
  matrix: Matrix;
  fill: Fill;
  /** The box around what can be seen */
  clip: Box;
}

const NOTHING: Box = { x: 0, y: 0, width: 0, height: 0 };

class ImageReader extends ContentWalker<State> {
  readonly images: PageImage[] = [];
  /** What the content that is being read began with. Patterns stay there (8.7.3.1) */
  private origin = Matrix.identity;
  /** The smallest and the largest x and y of the shape that is being made, in its own coordinates */
  private shape: number[] | undefined;
  private isClip = false;
  /** Those without images, so that pages with many shapes do not read them again and again */
  private readonly plainPatterns = new Set<PdfStream>();
  /** How many images and shapes with patterns there were, also those that nobody sees */
  private seen = 0;

  constructor(
    private readonly context: DrawingContext,
    options: WalkOptions,
  ) {
    const { width, height } = options;

    super(options, {
      matrix: Matrix.identity,
      fill: BLACK,
      clip: { x: 0, y: 0, width, height },
    });
  }

  override read(content: Uint8Array, resources: PdfDict, matrix: Matrix): void {
    const { origin } = this;

    this.origin = matrix;
    super.read(content, resources, matrix);
    this.origin = origin;
  }

  protected get count(): number {
    return this.images.length;
  }

  protected override run(
    operator: string,
    operands: PdfValue[],
    resources: PdfDict,
    start: number,
    end: number,
  ): void {
    switch (operator) {
      case "g":
      case "rg":
      case "k":
      case "cs":
      case "sc":
      case "scn":
        this.state.fill = chooseFill(this.state.fill, operator, operands, resources);
        break;
      case "m":
      case "l":
      case "c":
      case "v":
      case "y":
        for (let i = 0; i + 1 < operands.length; i += 2) {
          this.addPoint(toNumber(operands[i]), toNumber(operands[i + 1]));
        }

        break;
      case "re": {
        const [x, y] = [toNumber(operands[0]), toNumber(operands[1])];

        this.addPoint(x, y);
        this.addPoint(x + toNumber(operands[2]), y + toNumber(operands[3]));
        break;
      }
      case "W":
      case "W*":
        this.isClip = true;
        break;
      case "f":
      case "F":
      case "f*":
      case "B":
      case "B*":
      case "b":
      case "b*":
        this.endShape(resources, true);
        break;
      case "S":
      case "s":
      case "n":
        this.endShape(resources, false);
        break;
      default:
        super.run(operator, operands, resources, start, end);
    }
  }

  private addPoint(x: number, y: number): void {
    const { shape } = this;

    if (!shape) {
      this.shape = [x, y, x, y];

      return;
    }

    // Pages can have millions of points, so this does nothing else
    if (x < shape[0]) {
      shape[0] = x;
    } else if (x > shape[2]) {
      shape[2] = x;
    }

    if (y < shape[1]) {
      shape[1] = y;
    } else if (y > shape[3]) {
      shape[3] = y;
    }
  }

  private endShape(resources: PdfDict, isFilled: boolean): void {
    const { isClip, state } = this;
    const isNeeded = isClip || (isFilled && state.fill.pattern !== undefined);
    const shape = isNeeded ? boxFromArray(this.shape) : undefined;
    const box = shape && state.matrix.applyToBox(shape);

    this.shape = undefined;
    this.isClip = false;

    if (box && isFilled) {
      this.readPattern(box, resources);
    }

    if (box && isClip) {
      state.clip = intersect(state.clip, box) ?? NOTHING;
    }
  }

  /** Find the images of the pattern that fills a shape: in one of its tiles, if there are many. */
  private readPattern(shape: Box, resources: PdfDict): void {
    const { state } = this;
    const { pattern } = state.fill;

    if (!(pattern instanceof PdfStream) || this.isHidden || this.plainPatterns.has(pattern)) {
      return;
    }

    this.seen++;

    const { dict } = pattern;
    const matrix = ownMatrix(pattern).then(this.origin);
    const clip = intersect(shape, state.clip);
    const back = matrix.inverse;

    if (!clip || !back) {
      return;
    }

    // The middle is in the only tile also if the shape is a little larger than that
    const middle = back.apply({ x: clip.x + clip.width / 2, y: clip.y + clip.height / 2 });
    const cell = boxFromArray(dict.numbers("BBox")) ?? NOTHING;
    const x = tileStart(middle.x - cell.x, dict.number("XStep") || cell.width);
    const y = tileStart(middle.y - cell.y, dict.number("YStep") || cell.height);
    const { seen } = this;

    this.state = {
      ...state,
      fill: dict.number("PaintType") === 2 ? fillOfPattern(state.fill) : BLACK,
      clip,
    };
    this.readPart(pattern, resources, Matrix.translate(x, y).then(matrix));
    this.state = state;

    if (this.seen === seen) {
      this.plainPatterns.add(pattern);
    }
  }

  protected override onImage(image: PdfStream, ref: PdfRef | undefined, resources: PdfDict): void {
    const { width, height } = this.options;
    const at = (x: number, y: number): Point => this.state.matrix.apply({ x, y });
    // Images take the square from 0 to 1, with their first row at the top
    const corners: Quad = [at(0, 1), at(1, 1), at(1, 0), at(0, 0)];
    const found = new PageImage(this.context, image, ref, resources, this.state.fill, corners);
    const { box } = found;

    this.seen++;

    if (box.x < width && box.y < height && box.x + box.width > 0 && box.y + box.height > 0) {
      this.images.push(found);
    }

    if (image.dict.bool("ImageMask")) {
      this.readPattern(box, resources);
    }
  }
}

const toNumber = (value: PdfValue | undefined): number => (typeof value === "number" ? value : 0);

/** Where the tile begins that has a point in it, if the first one begins at 0 */
const tileStart = (point: number, step: number): number =>
  step === 0 ? 0 : Math.floor(point / Math.abs(step)) * Math.abs(step);

/**
 * Read the images that a page shows, as it is now, in the order that it draws them. Images in
 * hidden layers and in annotations are not part of them.
 *
 * @param page A page of a document, such as `pdf.pages[0]`
 */
export function readImages(page: PdfPage): PageImage[] {
  const { shownContent, walkOptions } = page;
  const reader = new ImageReader(page.context, walkOptions);

  reader.read(shownContent, walkOptions.resources, walkOptions.matrix);

  return reader.images;
}
