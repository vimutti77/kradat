/** Tells of changes that the signatures of a document do not allow, before the reader of the file finds out. */

import { PdfError } from "../syntax/errors";
import { ObjectStore, type SourceFile } from "../syntax/store";
import { type PdfDict, type PdfValue, toDict } from "../syntax/values";
import { DocumentContext } from "./context";
import { PdfDocument } from "./document";
import { type LaterChange, laterChanges } from "./later-changes";
import { isAllowed, readRules } from "./signature-rules";

/** More are too many for a message */
const MAX_PARTS = 10;

/**
 * Compare the original file with the new one, in the same way as `checkSignatures()`. What was wrong before does not
 * count again.
 *
 * @param file What was written behind the original file
 */
export function tellRefusedChanges({ context }: PdfDocument, file: SourceFile): void {
  const { source, security } = context.objects;

  if (!source || source === file) {
    return;
  }

  const open = (version: SourceFile): PdfDocument =>
    new PdfDocument(new DocumentContext(ObjectStore.ofSource(version, security), {}));
  const before = open(source);

  if (!before.isSigned) {
    return;
  }

  const after = open(file);
  const now = signaturesOf(after);
  const signed = [...signaturesOf(before)].flatMap(([name, dict]) =>
    // Nobody checks a signature that was removed
    now.has(name) ? [{ name, rules: readRules(dict, before) }] : [],
  );
  const changes = laterChanges(before, after);
  const broken = signed.filter(({ rules }) => !changes.every(change => isAllowed(change, rules)));
  const refused = changes.filter(change => broken.some(({ rules }) => !isAllowed(change, rules)));

  if (broken.length === 0) {
    return;
  }

  const names = broken.map(({ name }) => `"${name}"`);
  const [signatures, are] =
    names.length === 1
      ? [`The signature ${names[0]} does`, "signature is"]
      : [`The signatures ${listOf(names)} do`, "signatures are"];
  // Only the first signature can have the option
  const canBeAllowed =
    signed.length === 1 && refused.every(({ type }) => type === "field" || type === "comment");
  const advice = canBeAllowed
    ? "To allow changes like these, sign the document with the option `allowedChanges`"
    : "Make these changes before the document is signed";

  context.report(
    new PdfError(
      "invalid-use",
      `${signatures} not allow these changes: ${listOf(refused.map(nameOf))}. ${advice}`,
    ),
    refused.map(change => `refused ${Object.values(change).join(" ")}`),
    `. Kradat saves the changes, and the ${are} no longer valid`,
  );
}

const listOf = (parts: readonly string[]): string =>
  parts.slice(0, MAX_PARTS).join(", ") + (parts.length > MAX_PARTS ? " and others" : "");

function nameOf(change: LaterChange): string {
  switch (change.type) {
    case "signature":
    case "timestamp":
      return change.type === "signature" && change.page !== undefined
        ? `the new signature field "${change.field}" on page ${change.page + 1}`
        : `the signature "${change.field}"`;
    case "field":
      return `the field "${change.field}"`;
    case "comment":
      return `the comments or links on page ${change.page + 1}`;
    case "page":
      return `page ${change.page + 1}`;
    default:
      return "entry" in change && change.entry !== undefined
        ? `"${change.entry}" of the document`
        : "the structure of the file";
  }
}

/** The signatures of a document, by the names of their fields. Without the code for forms, because each app has this. */
function signaturesOf({ catalog }: PdfDocument): Map<string, PdfDict> {
  const signatures = new Map<string, PdfDict>();
  const seen = new Set<PdfDict>();
  const open: Array<[fields: readonly PdfValue[], above: string]> = [
    [catalog.dict("AcroForm")?.array("Fields") ?? [], ""],
  ];

  for (const [fields, above] of open) {
    for (const item of fields) {
      const field = toDict(item);

      // Fields of damaged files can be below themselves
      if (!field || seen.has(field)) {
        continue;
      }

      seen.add(field);

      const own = field.text("T");
      const name = [above, own].filter(part => part !== undefined && part !== "").join(".");
      const signature = field.dict("V");

      if (signature?.has("ByteRange")) {
        signatures.set(name, signature);
      }

      open.push([field.array("Kids") ?? [], name]);
    }
  }

  return signatures;
}
