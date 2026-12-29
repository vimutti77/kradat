import { PdfError } from "../../syntax/errors";

export const damaged = (what: string): PdfError =>
  new PdfError("invalid-file", `A JPEG 2000 image is damaged: ${what}`);

/** @param isLimit Whether the caller can allow more */
export const tooLarge = (width: number, height: number, isLimit: boolean): PdfError =>
  new PdfError(
    "too-large",
    `A JPEG 2000 image has ${width} × ${height} pixels${isLimit ? ". A larger `maxPixels` allows it" : ""}`,
  );

export const unsupported = (what: string): PdfError =>
  new PdfError("unsupported", `JPEG 2000 images with ${what} cannot be read`);
