import { inkOf } from "./fill";
import {
  attempt,
  type ImageFile,
  imageFile,
  type ImageFileOptions,
  type ReportImage,
} from "./image-file";
import type { PageImage } from "./page-image";

const NO_COLOR = "\nThe file of the picture is black";

/**
 * Make a file of an image: a JPEG file as it was put into the document, and a PNG file of all others.
 * JPEG files get the color profile that the document has for them. Stencils have the color that the
 * page draws them with.
 *
 * Images that Kradat cannot read are an error during development. In production, that is a warning
 * and the result is undefined, or `onError` of the document decides. Only JPEG 2000 files stay as
 * they are then. If a part of an image is damaged, there is a warning, and a file with the rest.
 *
 * @param image One of those that `readImages()` gives
 */
export function saveImage(image: PageImage, options: ImageFileOptions = {}): ImageFile | undefined {
  const { context, image: drawn, resources, fill } = image;
  const report: ReportImage = (error, outcome, isWarning) =>
    context[isWarning ? "warn" : "report"](error, [error.message + outcome], outcome);
  const ink = drawn.dict.bool("ImageMask")
    ? attempt(
        () => inkOf(fill),
        error => report(error, NO_COLOR),
      )
    : undefined;

  return imageFile(drawn, resources, report, ink, options);
}
