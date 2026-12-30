import { randomBytes } from "../syntax/bytes";
import { strictOptionsOf } from "../syntax/options";
import { type ProtectPdfOptions, Security } from "../syntax/security";
import { deref, PdfString } from "../syntax/values";
import type { PdfDocument } from "./document";

/**
 * Protect the document, from the next time it is saved. Without a `userPassword`, everyone can open it, with
 * the `permissions` that it gives. It is an error, also in production, if that protects nothing.
 *
 * @example
 * k.protectPdf(pdf, { userPassword: "to open it", permissions: { print: false } });
 */
export function protectPdf(pdf: PdfDocument, options: ProtectPdfOptions = {}): void {
  options = strictOptionsOf(options);

  const { trailer } = pdf.context.objects;
  const known = deref(trailer.array("ID")?.[0]);
  const id = known instanceof PdfString ? known : new PdfString(randomBytes(16), true);

  pdf.security = Security.create(options, id.bytes);

  if (id !== known) {
    trailer.set("ID", [id, id]);
  }
}

/** Save the document without protection from now on. */
export function unprotectPdf(pdf: PdfDocument): void {
  pdf.security = undefined;
}
