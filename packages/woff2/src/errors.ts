import { PdfError } from "kradat";

export const damaged = (what = "is damaged", options?: ErrorOptions): PdfError =>
  new PdfError("invalid-file", `The WOFF2 font ${what}`, options);
