import { randomBytes } from "../syntax/bytes";
import { type ProtectPdfOptions, Security } from "../syntax/security";
import { deref, PdfString } from "../syntax/values";
import type { PdfDocument } from "./document";

/**
 * Protect the document, from the next time it is saved. Without a `userPassword`, everyone can open it, with
 * the `permissions` that it gives.
 */
export function protectPdf(pdf: PdfDocument, options: ProtectPdfOptions = {}): void {
  const { trailer } = pdf.context.objects;
  let id = deref(trailer.array("ID")?.[0]);

  if (!(id instanceof PdfString)) {
    id = new PdfString(randomBytes(16), true);
    trailer.set("ID", [id, id]);
  }

  pdf.security = Security.create(options, id.bytes);
}

/** Save the document without protection from now on. */
export function unprotectPdf(pdf: PdfDocument): void {
  pdf.security = undefined;
}
