import { PdfError } from "../../syntax/errors";

export const damaged = (what: string): PdfError =>
  new PdfError("invalid-file", `A JPEG 2000 image is damaged: ${what}`);

export const unsupported = (what: string): PdfError =>
  new PdfError("unsupported", `JPEG 2000 images with ${what} cannot be read`);
