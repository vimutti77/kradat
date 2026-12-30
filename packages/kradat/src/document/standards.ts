/**
 * Standards that a document can say it follows: PDF/A (ISO 19005) and PDF/UA (ISO 14289). Their rules are in
 * `@kradat/standards`, because most documents follow none.
 */

import { PdfError } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import type { PdfDict } from "../syntax/values";
import type { PdfDocument } from "./document";
import type { PdfInfo } from "./info";
import { readXmpProperties } from "./info-entries";
import type { PageEntry } from "./page-tree";
import { isUpdated } from "./save";
import type { PropertySet, XmpProperty } from "./xmp";

/** The kinds of PDF/A that Kradat can make */
export type ArchiveStandard =
  "PDF/A-2a" | "PDF/A-2b" | "PDF/A-2u" | "PDF/A-3a" | "PDF/A-3b" | "PDF/A-3u";

/**
 * Standards that Kradat can follow. In those of PDF/A, the "b" is for documents that look the same
 * everywhere. With the "u", all text can also be copied and searched, and the "a" asks for tags, too.
 */
export type PdfStandard = ArchiveStandard | "PDF/UA-1";

const PART: XmpProperty = { name: "pdfaid:part", kind: "text" };
const LEVEL: XmpProperty = { name: "pdfaid:conformance", kind: "text" };
const ACCESS: Omit<PropertySet, "values"> = {
  namespace: "http://www.aiim.org/pdfua/ns/id/",
  prefix: "pdfuaid",
  description: "PDF/UA Universal Accessibility Schema",
};

const isArchive = (standard: string): boolean => standard.startsWith("PDF/A-");

/** What the rules of a standard are about */
export interface CheckedDocument {
  objects: ObjectStore;
  catalog: PdfDict;
  info: PdfInfo;
  pages: readonly PageEntry[];
  /** Read the properties that the metadata has for a namespace */
  readProperties: (namespace: string) => Record<string, string>;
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
  const access = info.xmp?.getAll(ACCESS.namespace).part;

  return [
    ...(archive ? [`PDF/A-${archive}${(info.getXmp(LEVEL) ?? "").toLowerCase()}`] : []),
    ...(access ? [`PDF/UA-${access}`] : []),
  ];
}

/**
 * Say in the file which standards it follows: those that `check` finds nothing against. `savePdf()`
 * asks it again, because the document can change until then. This is for `verifyStandards()` of
 * `@kradat/standards`, which knows the rules.
 *
 * @returns Those that it says now
 */
export function claimStandards(
  pdf: PdfDocument,
  standards: readonly PdfStandard[],
  check: StandardCheck,
): PdfStandard[] {
  pdf.context.settle();
  // Otherwise nobody would look at pages that a damaged file has, but does not list
  pdf.list.tree.repair();
  pdf.followStandards = undefined;

  const passed = checkStandards(
    pdf,
    standards,
    check,
    isUpdated(pdf),
    "\nIt does not say that it is",
  );

  if (passed.length > 0) {
    pdf.followStandards = ({ incremental = false }) => {
      const outcome = "\nThe file was saved, but does not say that it is";
      const isFollowed = checkStandards(pdf, passed, check, incremental, outcome).length > 0;

      // PDF/A-2 and 3 are based on this version. Files that say 2.0 seldom use anything of it
      return { version: isFollowed ? "1.7" : undefined };
    };
  }

  return [...passed];
}

/**
 * Look which standards the document follows, and say that in its metadata.
 *
 * @param outcome What it means for the file if there are others
 */
function checkStandards(
  pdf: PdfDocument,
  standards: readonly PdfStandard[],
  check: StandardCheck,
  incremental: boolean,
  outcome: string,
): PdfStandard[] {
  const { context, info, catalog, list } = pdf;
  const document: CheckedDocument = {
    ...{ catalog, info },
    objects: context.objects,
    pages: list.tree.entries,
    readProperties: namespace => readXmpProperties(pdf, namespace),
    describeProperties: () => info.describeProperties(),
    takeUndescribed: () => context.tags?.takeUndescribed() ?? new Map(),
    warn: message => context.warn(new PdfError("standard", message), [message]),
  };
  const broken: Array<{ standard: PdfStandard; problems: string[] }> = [];
  const passed: PdfStandard[] = [];

  for (const standard of new Set(standards)) {
    const problems = [
      ...problemsOfFile(pdf, standard, incremental),
      ...problemsOfUpdate(pdf, incremental),
      ...check(document, standard),
    ];

    if (problems.length > 0) {
      broken.push({ standard, problems });
    } else {
      passed.push(standard);
    }
  }

  if (broken.length > 0) {
    const error = standardError(broken);

    context.report(error, [error.message], outcome);
  }

  // Others would trust a file that says it, although it is not true
  writeClaim(info, passed);

  return passed;
}

/** What a standard does not allow in how the file is written, and not in what it has */
export function problemsOfFile(pdf: PdfDocument, standard: string, incremental: boolean): string[] {
  const { security } = pdf;
  const problems: string[] = [];
  const isForArchives = isArchive(standard);

  if (security && isForArchives) {
    problems.push("The document: it is protected. Remove that with unprotectPdf()");
  } else if (security?.dict.number("R") === 6 && standard === "PDF/UA-1") {
    problems.push('The document: its protection is newer than PDF/UA-1. Use "aes-128"');
  } else if (security?.permissions.accessibility === false) {
    problems.push("The document: its protection does not allow screen readers");
  }

  if (!incremental && isForArchives && pdf.isSigned && !pdf.isSigning) {
    problems.push("The document: it is signed, and that ends when the file is written anew");
  }

  return problems;
}

/** What only a file that is written anew can put right */
const problemsOfUpdate = (pdf: PdfDocument, incremental: boolean): string[] =>
  incremental && (Number(pdf.version) > 1.7 || pdf.context.objects.source?.prefix.length)
    ? ["The document: the file has to be written anew, with savePdf(pdf, { incremental: false })"]
    : [];

/** Take away that a file says it follows some standards. */
export function removeClaims(info: PdfInfo, standards: readonly string[]): void {
  info.changeXmp(xmp => {
    if (standards.some(isArchive)) {
      xmp.set(PART, undefined);
      xmp.set(LEVEL, undefined);
    }

    if (!standards.every(isArchive)) {
      xmp.removeAll(ACCESS.namespace);
    }
  });
}

/** Say which standards a document follows, and that it follows no others. */
function writeClaim(info: PdfInfo, standards: readonly PdfStandard[]): void {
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
  broken: ReadonlyArray<{ standard: string; problems: readonly string[] }>,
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
