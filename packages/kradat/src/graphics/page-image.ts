/** The images that a page shows. */

import type { PdfDict, PdfRef, PdfStream } from "../syntax/values";
import type { Quad } from "../text/page-text";
import { type ImageFile, imageFile } from "./image-file";
import { type Box, boxAround, Matrix, type Point } from "./matrix";
import { ContentWalker, type WalkOptions } from "./walk-content";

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
  readonly height: number;
  /** The same for all places that show the same image. Images inside of the content have none */
  readonly ref: PdfRef | undefined;

  /** @internal */
  constructor(
    private readonly image: PdfStream,
    ref: PdfRef | undefined,
    private readonly resources: PdfDict,
    quad: Quad,
  ) {
    this.quad = quad;
    this.box = boxAround(quad);
    this.ref = ref;
    this.width = image.dict.number("Width") ?? 0;
    this.height = image.dict.number("Height") ?? 0;
  }

  /**
   * The image as a file: a JPEG or JPEG 2000 file as it was put into the document, and a PNG file of
   * all others.
   */
  toFile(): ImageFile {
    return imageFile(this.image, this.resources);
  }
}

class ImageReader extends ContentWalker<{ matrix: Matrix }> {
  readonly images: PageImage[] = [];

  protected get count(): number {
    return this.images.length;
  }

  protected override onImage(image: PdfStream, ref: PdfRef | undefined, resources: PdfDict): void {
    const { width, height } = this.options;
    const at = (x: number, y: number): Point => this.state.matrix.apply({ x, y });
    // Images take the square from 0 to 1, with their first row at the top
    const found = new PageImage(image, ref, resources, [at(0, 1), at(1, 1), at(1, 0), at(0, 0)]);
    const { box } = found;

    if (box.x < width && box.y < height && box.x + box.width > 0 && box.y + box.height > 0) {
      this.images.push(found);
    }
  }
}

export function readImages(content: Uint8Array, options: WalkOptions): PageImage[] {
  const reader = new ImageReader(options, { matrix: Matrix.identity });

  reader.read(content, options.resources, options.matrix);

  return reader.images;
}
