/**
 * Standards that a document can say it follows: PDF/A (ISO 19005) and PDF/UA (ISO 14289). Their rules are in
 * `@kradat/standards`, because most documents follow none.
 */

import { PdfError } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import type { PdfDict } from "../syntax/values";
import type { PdfInfo } from "./info";
import type { PageEntry } from "./page-tree";
import type { PropertySet, XmpProperty } from "./xmp";

/** The kinds of PDF/A that Kradat can make */
export type ArchiveStandard = "PDF/A-2a" | "PDF/A-2u" | "PDF/A-3a" | "PDF/A-3u";

/**
 * Standards that Kradat can follow. In those of PDF/A, all text can be copied and searched, which the
 * "u" is for. The "a" asks for tags, too.
 */
export type PdfStandard = ArchiveStandard | "PDF/UA-1";

const PART: XmpProperty = { name: "pdfaid:part", kind: "text" };
const LEVEL: XmpProperty = { name: "pdfaid:conformance", kind: "text" };
const ACCESS: Omit<PropertySet, "values"> = {
  namespace: "http://www.aiim.org/pdfua/ns/id/",
  prefix: "pdfuaid",
  description: "PDF/UA Universal Accessibility Schema",
};

export const isArchive = (standard: string): boolean => standard.startsWith("PDF/A-");

/** What the rules of a standard are about */
export interface CheckedDocument {
  objects: ObjectStore;
  catalog: PdfDict;
  info: PdfInfo;
  pages: readonly PageEntry[];
  /**
   * Say in the metadata what the properties are that programs have added. Gives those where that
   * cannot be said.
   */
  describeProperties: () => string[];
  /** How many pictures were drawn without `alt`, by page. Gives each of them only once */
  takeUndescribed: () => ReadonlyMap<PdfDict, number>;
  /** Tell about something that is allowed, but that could be a mistake */
  warn: (message: string) => void;
}

/** Adds what a standard asks for, and gives what it does not allow. */
export type StandardCheck = (document: CheckedDocument, standard: PdfStandard) => string[];

/** What a file says that it follows, such as `PDF/A-1b`. */
export function claimedStandards(info: PdfInfo): string[] {
  const archive = info.getXmp(PART);
  const access = info.getProperties(ACCESS.namespace).part;

  return [
    ...(archive ? [`PDF/A-${archive}${(info.getXmp(LEVEL) ?? "").toLowerCase()}`] : []),
    ...(access ? [`PDF/UA-${access}`] : []),
  ];
}

/** Say which standards a document follows, and that it follows no others. */
export function claimStandards(info: PdfInfo, standards: readonly PdfStandard[]): void {
  if (standards.length === 0 && claimedStandards(info).length === 0) {
    return;
  }

  const [part, level] = standards.find(isArchive)?.slice("PDF/A-".length) ?? [];

  info.changeXmp(xmp => {
    xmp.set(PART, part ? [part] : undefined);
    xmp.set(LEVEL, level ? [level.toUpperCase()] : undefined);
    xmp.removeAll(ACCESS.namespace);

    if (standards.includes("PDF/UA-1")) {
      xmp.setAll({ ...ACCESS, values: { part: "1" } });
    }
  });
}

const MAX_LISTED = 20;

/** An error that lists what each standard does not allow. */
export function standardError(
  broken: ReadonlyArray<{ standard: PdfStandard; problems: readonly string[] }>,
): PdfError {
  const lines = broken.flatMap(({ standard, problems }) => {
    const more = problems.length - MAX_LISTED;

    return [
      `The document cannot be ${standard}:`,
      ...problems.slice(0, MAX_LISTED).map(problem => `- ${problem}`),
      ...(more > 0 ? [`- and ${more} more`] : []),
    ];
  });

  return new PdfError("standard", lines.join("\n"));
}
