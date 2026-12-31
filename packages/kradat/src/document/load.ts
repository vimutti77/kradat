import { plainBytes } from "../syntax/bytes";
import { optionsOf, reporterOf } from "../syntax/options";
import { ObjectStore } from "../syntax/store";
import { followClaims } from "./claims";
import { DocumentContext } from "./context";
import type { CreatePdfOptions } from "./create";
import { PdfDocument } from "./document";
import { nameNumberedPages } from "./numbered-pages";
import { tellRefusedChanges } from "./refused-changes";

export interface LoadPdfOptions extends Omit<CreatePdfOptions, "tagged"> {
  /** The user password or the owner password. A protected file does not open without it */
  password?: string;
}

/**
 * Open a document.
 *
 * Throws a `PdfError` with the code `password` if the file needs a password, or if the password is
 * wrong. The code is `invalid-file` if the file is not a PDF.
 *
 * @param file The bytes of a PDF file. Kradat reads most of them only when it needs them, so do not
 * change them while you use the document
 */
export function loadPdf(file: Uint8Array | ArrayBuffer, options: LoadPdfOptions = {}): PdfDocument {
  options = optionsOf(options, reporterOf(options));

  const bytes = plainBytes(file);
  const pdf = new PdfDocument(new DocumentContext(ObjectStore.open(bytes, options), options));

  pdf.followStandards = saving => followClaims(pdf, saving);
  pdf.nameNumberedPages = nameNumberedPages;
  pdf.tellRefusedChanges = tellRefusedChanges;

  return pdf;
}
