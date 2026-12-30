import { plainBytes } from "../syntax/bytes";
import { optionsOf, reporterOf } from "../syntax/options";
import { ObjectStore } from "../syntax/store";
import { followClaims } from "./claims";
import { DocumentContext } from "./context";
import type { CreatePdfOptions } from "./create";
import { PdfDocument } from "./document";
import { nameNumberedPages } from "./numbered-pages";

export interface LoadPdfOptions extends Omit<CreatePdfOptions, "tagged"> {
  /** The user or the owner password. A file that needs one does not open without it */
  password?: string;
}

/**
 * Open a document.
 *
 * Throws a `PdfError` with the code `password` if it needs one, or another one than was given,
 * and with `invalid-file` if the file is not a PDF.
 *
 * @param file The bytes of a PDF file. Most of it is only read when it is needed, so do not change them while you use
 *   the document
 */
export function loadPdf(file: Uint8Array | ArrayBuffer, options: LoadPdfOptions = {}): PdfDocument {
  options = optionsOf(options, reporterOf(options));

  const bytes = plainBytes(file);
  const pdf = new PdfDocument(new DocumentContext(ObjectStore.open(bytes, options), options));

  pdf.followStandards = saving => followClaims(pdf, saving);
  pdf.nameNumberedPages = nameNumberedPages;

  return pdf;
}
