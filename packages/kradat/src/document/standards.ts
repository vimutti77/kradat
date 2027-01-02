/**
 * Standards that a document can say it follows: PDF/A (ISO 19005) and PDF/UA (ISO 14289). Their rules are in
 * `standards/`, so that apps without them do not have to load them.
 */

import { PdfError } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import type { PdfDict } from "../syntax/values";
import type { PdfDocument } from "./document";
import type { PdfInfo } from "./info";
import type { PageEntry } from "./page-tree";
import type { PropertySet, XmpProperty, XmpValue } from "./xmp";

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
  readProperties: (namespace: string) => Record<string, XmpValue>;
  /**
   * Say in the metadata what the properties are that programs have added. Gives those where that
   * cannot be said.
   */
  describeProperties: () => string[];
}

/** Adds what a standard asks for, and gives what it does not allow. */
export type StandardCheck = (document: CheckedDocument, standard: PdfStandard) => string[];

/** What a file says that it follows, such as `PDF/A-1b`. */
export function claimedStandards(info: PdfInfo): string[] {
  const archive = info.getXmp(PART);
  const access = info.xmp?.getAll(ACCESS.namespace).part;

  return [
    ...(archive ? [`PDF/A-${archive}${(info.getXmp(LEVEL) ?? "").toLowerCase()}`] : []),
    ...(typeof access === "string" && access ? [`PDF/UA-${access}`] : []),
  ];
}

/**
 * Have `savePdf()` say in the file which of these standards it follows: those that `check` finds nothing
 * against. This is for `setTargetStandards()`, which knows the rules.
 */
export function checkOnSave(
  pdf: PdfDocument,
  standards: readonly PdfStandard[],
  check: StandardCheck,
): void {
  pdf.followStandards = ({ incremental = false }) => {
    // Otherwise nobody would look at pages that a damaged file has, but does not list
    pdf.list.tree.repair();

    const passed = checkStandards(pdf, standards, check, incremental);

    // PDF/A-2 and 3 are based on this version. Files that say 2.0 seldom use anything of it
    return { version: passed.length > 0 ? "1.7" : undefined };
  };
}

/** Look which standards the document follows, and say that in its metadata. */
function checkStandards(
  pdf: PdfDocument,
  standards: readonly PdfStandard[],
  check: StandardCheck,
  incremental: boolean,
): PdfStandard[] {
  const { context, info, catalog, list } = pdf;
  const document: CheckedDocument = {
    ...{ catalog, info },
    objects: context.objects,
    pages: list.tree.entries,
    readProperties: namespace => info.xmp?.getAll(namespace) ?? {},
    describeProperties: () => info.describeProperties(),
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

    context.report(error, [error.message], "\nThe file does not say that it does");
  }

  // Others would trust a file that says it, although it is not true
  writeClaim(info, passed);

  return passed;
}

/** What PDF/UA asks of each document (7.1 and 7.2) */
export const NO_TITLE = "it has no title. Set it with updateInfo()";
export const NO_LANGUAGE =
  'it does not say which language it is in. Set it with updatePdf(), such as to "en"';

/** What a standard does not allow in how the file is written, and not in what it has */
export function problemsOfFile(pdf: PdfDocument, standard: string, incremental: boolean): string[] {
  const { security } = pdf;
  const problems: string[] = [];
  const isForArchives = isArchive(standard);

  if (security && isForArchives) {
    problems.push("The document: it is protected. Remove the protection with unprotectPdf()");
  } else if (security?.dict.number("R") === 6 && standard === "PDF/UA-1") {
    problems.push('The document: its protection is newer than PDF/UA-1. Use "aes-128"');
  } else if (security?.permissions.accessibility === false) {
    problems.push("The document: its protection does not allow screen readers");
  }

  if (!incremental && isForArchives && pdf.isSigned && !pdf.isSigning) {
    problems.push("The document: it is signed, and a new file would make the signatures invalid");
  }

  return problems;
}

/** What only a file that is written anew can put right */
const problemsOfUpdate = (pdf: PdfDocument, incremental: boolean): string[] =>
  incremental && (Number(pdf.version) > 1.7 || pdf.context.objects.source?.prefix.length)
    ? ["The document: it has to be saved as a new file, with savePdf(pdf, { incremental: false })"]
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

    if (standards.includes("PDF/UA-1")) {
      xmp.removeAll(ACCESS.namespace, ["part"]);
      xmp.setAll({ ...ACCESS, values: { part: "1" } });
    } else {
      xmp.removeAll(ACCESS.namespace);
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
      `The document does not follow ${standard}:`,
      ...problems.slice(0, MAX_LISTED).map(problem => `- ${problem}`),
      ...(more > 0 ? [`- and ${more} more`] : []),
    ];
  });

  return new PdfError("standard", lines.join("\n"));
}
