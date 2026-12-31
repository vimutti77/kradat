/** Which changes signatures allow after them (ISO 32000-1, 12.8.2). */

import { PdfDict, toDict } from "../syntax/values";
import type { LaterChange } from "./later-changes";
import type { AllowedChanges } from "./save-signed";

/** What a signature says about later changes */
export interface SignatureRules {
  allowedChanges?: AllowedChanges;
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

/** What a signature says about later changes: which ones, and in which fields. */
export function readRules(signature: PdfDict): SignatureRules {
  const references = (signature.array("Reference") ?? []).map(toDict);
  const paramsOf = (method: string): PdfDict[] =>
    references
      .filter(reference => reference?.name("TransformMethod") === method)
      .map(reference => reference?.dict("TransformParams") ?? new PdfDict());
  const [certification] = paramsOf("DocMDP");
  const locks = paramsOf("FieldMDP");

  return {
    allowedChanges:
      certification && ALLOWED_CHANGES[certification.number("P") ?? DEFAULT_PERMISSION],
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

/**
 * Whether a signature allows a later change. Without rules, that is only for more signatures: who
 * has signed did not say that anything else is fine.
 */
export function isAllowed(
  change: LaterChange,
  { allowedChanges, isLocked }: SignatureRules,
): boolean {
  switch (change.type) {
    case "info":
    case "timestamp":
      return true;
    case "signature":
      return allowedChanges !== "nothing" && !isLocked(change.field);
    case "field":
      return (
        (allowedChanges === "forms" || allowedChanges === "comments") && !isLocked(change.field)
      );
    case "comment":
      return allowedChanges === "comments";
    default:
      return false;
  }
}
