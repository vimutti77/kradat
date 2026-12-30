import { plainBytes } from "../syntax/bytes";
import { ObjectStore } from "../syntax/store";
import { DocumentContext } from "./context";
import type { CreatePdfOptions } from "./create";
import { PdfDocument } from "./document";

export interface LoadPdfOptions extends Omit<CreatePdfOptions, "tagged"> {
  /** The user or the owner password */
  password?: string;
}

/**
 * Open a document.
 *
 * Throws a `PdfError` with the code `password` if it needs one, or another one than was given,
 * and with `invalid-file` if the file is not a PDF.
 *
 * @param file The bytes of a PDF file
 */
export function loadPdf(file: Uint8Array | ArrayBuffer, options: LoadPdfOptions = {}): PdfDocument {
  const bytes = plainBytes(file);

  return new PdfDocument(new DocumentContext(ObjectStore.open(bytes, options), options));
}
