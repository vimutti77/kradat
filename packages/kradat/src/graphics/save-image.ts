import { optionsOf } from "../syntax/options";
import { inkOf } from "./fill";
import {
  attempt,
  type ImageFile,
  imageFile,
  type ReportImage,
  type SaveImageOptions,
} from "./image-file";
import type { PageImage } from "./page-image";

const NO_COLOR = "\nThe file of the picture is black";

/**
 * Make a file of an image that looks as the image does on the page. JPEG files stay as they were put
 * into the document, and get the color profile that it has for them. All others become PNG files, and
 * so do JPEG files that cannot look like the page, such as those with opacity. Stencils have the color
 * that the page draws them with.
 *
 * Images that Kradat cannot read are an error during development. In production, that is a warning
 * and the result is undefined, or `onError` of the document decides. Only JPEG and JPEG 2000 files
 * stay as they are then. If a part of an image is damaged, there is a warning, and a file with the
 * rest.
 *
 * @param image One of those that `extractImages()` gives
 */
export function saveImage(image: PageImage, options: SaveImageOptions = {}): ImageFile | undefined {
  options = optionsOf(options, image.context);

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
