/** Which changes signatures allow after them (ISO 32000-1, 12.8.2). */

import { getFields } from "../forms/get-fields";
import { PdfDict, toDict } from "../syntax/values";
import type { PdfDocument } from "./document";
import type { LaterChange } from "./later-changes";
import type { AllowedChanges } from "./save-signed";

/** What a signature says about later changes */
export interface SignatureRules {
  allowedChanges?: AllowedChanges;
  /** The same of the one who certified the document before. That is for all later versions */
  certified?: AllowedChanges;
  /** Whether a field may no longer be changed */
  isLocked: (field: string) => boolean;
}

/** `/P` in who certifies a document (Table 254) */
const ALLOWED_CHANGES: readonly (AllowedChanges | undefined)[] = [
  undefined,
  "nothing",
  "forms",
  "comments",
];
const DEFAULT_PERMISSION = 2;

/** What the one who certified the document allows in all later versions. Undefined if nobody did. */
export function certificationOf(pdf: PdfDocument): AllowedChanges | undefined {
  const signature = pdf.catalog.dict("Perms")?.dict("DocMDP");
  // Some programs remove the field of a signature, but not this entry
  const isThere = getFields(pdf).some(
    field => field.type === "signature" && field.signature === signature,
  );

  return signature && isThere ? allowedBy(signature) : undefined;
}

/**
 * What a signature says about later changes: which ones, and in which fields.
 *
 * @param document The version of the document that has the signature
 */
export function readRules(signature: PdfDict, document: PdfDocument): SignatureRules {
  const locks = paramsOf(signature, "FieldMDP");

  return {
    allowedChanges: allowedBy(signature),
    certified: certificationOf(document),
    isLocked: field =>
      locks.some(lock => {
        const isNamed = (lock.array("Fields") ?? []).some((_, i, fields) => {
          const name = new PdfDict({ name: fields[i] }).text("name");

          return name !== undefined && `${field}.`.startsWith(`${name}.`);
        });

        switch (lock.name("Action")) {
          case "Include":
            return isNamed;
          case "Exclude":
            return !isNamed;
          default:
            return true;
        }
      }),
  };
}

/** What a signature itself allows, if it certifies the document. */
function allowedBy(signature: PdfDict): AllowedChanges | undefined {
  const [params] = paramsOf(signature, "DocMDP");

  return params && ALLOWED_CHANGES[params.number("P") ?? DEFAULT_PERMISSION];
}

const paramsOf = (signature: PdfDict, method: string): PdfDict[] =>
  (signature.array("Reference") ?? [])
    .map(toDict)
    .filter(reference => reference?.name("TransformMethod") === method)
    .map(reference => reference?.dict("TransformParams") ?? new PdfDict());

/**
 * Whether a signature allows a later change. Without rules, that is only for more signatures: who
 * has signed did not say that anything else is fine.
 */
export function isAllowed(
  change: LaterChange,
  { allowedChanges, certified, isLocked }: SignatureRules,
): boolean {
  const allowed = allowedChanges ?? certified;

  switch (change.type) {
    case "info":
    case "timestamp":
      return true;
    case "signature":
      return (
        // A new field can cover what the signer has certified
        (allowed === undefined || (allowed !== "nothing" && change.page === undefined)) &&
        !isLocked(change.field)
      );
    case "field":
      return (allowed === "forms" || allowed === "comments") && !isLocked(change.field);
    case "comment":
      return allowed === "comments";
    default:
      return false;
  }
}
