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
 * Turn an image into a file that looks like the image on the page. JPEG images stay as they are in
 * the document, and get the color profile that the document has for them. All other images become
 * PNG files. This includes JPEG images that would not look like the page, such as those with
 * transparency. Stencils get the color that the page uses for them.
 *
 * If Kradat cannot read an image, there is an error during development. In production, there is a
 * warning, and the result is undefined. JPEG and JPEG 2000 files stay as they are in this case.
 * With `onError`, you decide yourself. If only a part of an image is damaged, there is a warning,
 * and you get the rest.
 *
 * @param image An image from `extractImages()`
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
