/**
 * Standards that a document can say it follows, such as PDF/A (ISO 19005). Their rules are in
 * `@kradat/standards`, because most documents follow none.
 */

import { PdfError } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import type { PdfDict } from "../syntax/values";
import type { PdfInfo } from "./info";
import type { PageEntry } from "./page-tree";
import type { XmpProperty } from "./xmp";

/** Standards that Kradat can follow. All text can be copied and searched, which the "u" is for */
export type PdfStandard = "PDF/A-2u" | "PDF/A-3u";

const ARCHIVES: readonly string[] = ["PDF/A-2u", "PDF/A-3u"] satisfies PdfStandard[];

const PART: XmpProperty = { name: "pdfaid:part", kind: "text" };
const LEVEL: XmpProperty = { name: "pdfaid:conformance", kind: "text" };

/** What the rules of a standard are about */
export interface CheckedDocument {
  objects: ObjectStore;
  catalog: PdfDict;
  pages: readonly PageEntry[];
  /**
   * Say in the metadata what the properties are that programs have added. Gives those where that
   * cannot be said.
   */
  describeProperties: () => string[];
}

/** What a file says that it follows, such as `PDF/A-1b`. */
export function claimedStandards(info: PdfInfo): string[] {
  const part = info.getXmp(PART);

  return part ? [`PDF/A-${part}${(info.getXmp(LEVEL) ?? "").toLowerCase()}`] : [];
}

/** Say which standards a document follows, and that it follows no others. */
export function claimStandards(info: PdfInfo, standards: readonly PdfStandard[]): void {
  if (standards.length === 0 && claimedStandards(info).length === 0) {
    return;
  }

  const [part, level] = standards[0]?.slice("PDF/A-".length) ?? [];

  info.changeXmp(xmp => {
    xmp.set(PART, part ? [part] : undefined);
    xmp.set(LEVEL, level ? [level.toUpperCase()] : undefined);
  });
}

/** Throw if a document cannot follow these, whatever is in it. */
export function checkNames(standards: readonly string[]): void {
  // JavaScript has no types that could keep others out
  const unknown = standards.find(name => !ARCHIVES.includes(name));

  if (unknown !== undefined) {
    throw new PdfError("invalid-use", `Kradat can make ${ARCHIVES.join(" and ")}, not ${unknown}`);
  }

  if (standards.length > 1) {
    throw new PdfError("invalid-use", `A document is either ${standards.join(" or ")}`);
  }
}

const MAX_LISTED = 20;

/** An error that lists what the standards do not allow. */
export function standardError(
  standards: readonly PdfStandard[],
  problems: readonly string[],
): PdfError {
  const more = problems.length - MAX_LISTED;

  return new PdfError(
    "standard",
    [
      `The document cannot be ${standards.join(" and ")}:`,
      ...problems.slice(0, MAX_LISTED).map(problem => `- ${problem}`),
      ...(more > 0 ? [`- and ${more} more`] : []),
    ].join("\n"),
  );
}
