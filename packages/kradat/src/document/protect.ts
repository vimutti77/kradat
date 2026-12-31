import { randomBytes } from "../syntax/bytes";
import { reportValue } from "../syntax/errors";
import { strictOptionsOf } from "../syntax/options";
import { type ProtectPdfOptions, Security } from "../syntax/security";
import { deref, passwordNeeded, PdfString } from "../syntax/values";
import type { PdfDocument } from "./document";

/**
 * Protect the document with a password. This applies from the next time that you save it. Without a
 * `userPassword`, everyone can open the document, with the `permissions` that you set. If the
 * options do not protect anything, there is always an error, also in production.
 *
 * @example
 * k.protectPdf(pdf, { userPassword: "to open it", permissions: { print: false } });
 */
export function protectPdf(pdf: PdfDocument, options: ProtectPdfOptions = {}): void {
  options = strictOptionsOf(options);
  checkKey(pdf);

  const { algorithm, plainMetadata } = options;
  const { trailer } = pdf.context.objects;
  const known = deref(trailer.array("ID")?.[0]);
  const id = known instanceof PdfString ? known : new PdfString(randomBytes(16), true);

  const security = Security.create(options, id.bytes);

  if (plainMetadata && algorithm === "rc4-128") {
    reportValue(
      pdf.context,
      "The metadata cannot be readable with the algorithm rc4-128",
      ". Kradat encrypts the metadata as well",
    );
  }

  pdf.security = security;

  if (id !== known) {
    trailer.set("ID", [id, id]);
  }

  if (plainMetadata && algorithm !== "rc4-128") {
    // Only this can be left readable, and not the other place that has the title
    pdf.info.createXmp();
  }
}

/** Remove the protection. This applies from the next time that you save the document. */
export function unprotectPdf(pdf: PdfDocument): void {
  checkKey(pdf);
  pdf.security = undefined;
}

/** Nobody could read the attached files anymore, because only the old protection says how. */
function checkKey({ security }: PdfDocument): void {
  if (security?.isLocked) {
    throw passwordNeeded();
  }
}
