/** Standards that a document can say it follows: PDF/A (ISO 19005) and PDF/UA (ISO 14289). */

import { PdfError } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import type { PdfDict } from "../syntax/values";
import type { PdfInfo } from "./info";
import type { PageEntry } from "./page-tree";
import { ContentChecker } from "./pdf-a";
import { TagChecker } from "./pdf-ua";
import type { PropertySet, XmpProperty } from "./xmp";

type ArchiveStandard = "PDF/A-2a" | "PDF/A-2u" | "PDF/A-3a" | "PDF/A-3u";

/**
 * Standards that Kradat can follow. In those of PDF/A, all text can be copied and searched, which the "u"
 * is for. The "a" is for tags, too.
 */
export type PdfStandard = ArchiveStandard | "PDF/UA-1";

const PART: XmpProperty = { name: "pdfaid:part", kind: "text" };
const LEVEL: XmpProperty = { name: "pdfaid:conformance", kind: "text" };
const ACCESS: Omit<PropertySet, "values"> = {
  namespace: "http://www.aiim.org/pdfua/ns/id/",
  prefix: "pdfuaid",
  description: "PDF/UA Universal Accessibility Schema",
};
const ARCHIVES: readonly PdfStandard[] = ["PDF/A-2a", "PDF/A-2u", "PDF/A-3a", "PDF/A-3u"];

const isArchive = (standard: PdfStandard): standard is ArchiveStandard =>
  ARCHIVES.includes(standard);

/** What a file says that it follows, such as `PDF/A-1b`. */
export function claimedStandards(info: PdfInfo): string[] {
  const archive = info.getXmp(PART);
  const access = info.getProperties(ACCESS.namespace).part;

  return [
    ...(archive ? [`PDF/A-${archive}${(info.getXmp(LEVEL) ?? "").toLowerCase()}`] : []),
    ...(access ? [`PDF/UA-${access}`] : []),
  ];
}

/** Say which standards a document follows, and that it does not follow others. */
export function claimStandards(info: PdfInfo, standards: readonly PdfStandard[]): void {
  // JavaScript has no types that could keep others out
  const unknown = (standards as readonly string[]).find(
    name => name !== "PDF/UA-1" && !(ARCHIVES as readonly string[]).includes(name),
  );
  const archives = standards.filter(isArchive);

  if (unknown !== undefined) {
    throw new PdfError(
      "invalid-use",
      `Kradat can make ${ARCHIVES.join(", ")} and PDF/UA-1, not ${unknown}`,
    );
  }

  if (archives.length > 1) {
    throw new PdfError("invalid-use", `A document is either ${archives.join(" or ")}`);
  }

  if (standards.length === 0 && claimedStandards(info).length === 0) {
    return;
  }

  info.changeXmp(xmp => {
    const [part, level] = archives[0]?.slice("PDF/A-".length) ?? [];

    xmp.set(PART, part ? [part] : undefined);
    xmp.set(LEVEL, level ? [level.toUpperCase()] : undefined);

    xmp.removeAll(ACCESS.namespace);

    if (standards.includes("PDF/UA-1")) {
      xmp.setAll({ ...ACCESS, values: { part: "1" } });
    }
  });
}

/** What the rules are about */
export interface CheckedDocument {
  objects: ObjectStore;
  catalog: PdfDict;
  info: PdfInfo;
  pages: readonly PageEntry[];
  /** Whether a file is a PDF/A document itself */
  isArchive: (file: Uint8Array) => boolean;
}

/** What to look at */
export interface Rules {
  /** The part of PDF/A, if it has to be that */
  archive: "2" | "3" | undefined;
  /** Whether it has to be PDF/UA */
  access: boolean;
  /** Whether it needs tags. PDF/A asks less of them than PDF/UA */
  tags: boolean;
}

const MAX_LISTED = 20;

/**
 * Add what the standards ask for, and look for what they do not allow.
 *
 * Throws a `PdfError` that lists all of that.
 */
export function followStandards(
  document: CheckedDocument,
  standards: readonly PdfStandard[],
  others: readonly string[],
): void {
  const archive = standards.find(isArchive);
  const access = standards.includes("PDF/UA-1");
  const rules: Rules = {
    archive: archive?.includes("-2") ? "2" : archive && "3",
    access,
    tags: access || archive?.endsWith("a") === true,
  };
  const problems = [
    ...others,
    ...(rules.tags ? new TagChecker(document, rules).check() : []),
    ...new ContentChecker(document, rules).check(),
  ];

  if (problems.length > 0) {
    const more = problems.length - MAX_LISTED;

    throw new PdfError(
      "standard",
      [
        `The document cannot be ${standards.join(" and ")}:`,
        ...problems.slice(0, MAX_LISTED).map(problem => `- ${problem}`),
        ...(more > 0 ? [`- and ${more} more`] : []),
      ].join("\n"),
    );
  }
}
