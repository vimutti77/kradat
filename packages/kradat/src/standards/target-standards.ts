import type { PdfDocument } from "../document/document";
import {
  type ArchiveStandard,
  checkOnSave,
  type PdfStandard,
  standardError,
} from "../document/standards";
import { needKind } from "../syntax/options";
import { ContentChecker } from "./pdf-a";
import { TagChecker } from "./pdf-ua";
import { rulesOf, STANDARDS } from "./rules";

/** The standards for a document: one version of PDF/A, PDF/UA, or both. An empty list means none */
export type StandardList =
  | readonly []
  | readonly [ArchiveStandard]
  | readonly ["PDF/UA-1"]
  | readonly [ArchiveStandard, "PDF/UA-1"]
  | readonly ["PDF/UA-1", ArchiveStandard];

/**
 * Set the standards that a document should follow: PDF/A for archives, and PDF/UA for accessible
 * documents. You can call this before or after you draw.
 *
 * `savePdf()` and `sign()` then add what the standards require, and check the rest. If the document
 * breaks a rule, there is a `PdfError` with the code `standard`, which lists all problems. In
 * production, there is a warning, and the file only declares the other standards. `pdf.standards`
 * lists them.
 *
 * PDF/UA also needs the `title` of `updateInfo()` and the `language` of `updatePdf()`.
 *
 * @param standards One version of PDF/A, `PDF/UA-1`, or both. With an empty list, the file no
 * longer declares any
 * @example
 * k.updateInfo(pdf, { title: "Bill" });
 * k.updatePdf(pdf, { language: "en" });
 * k.setTargetStandards(pdf, ["PDF/A-3a", "PDF/UA-1"]);
 */
export function setTargetStandards(pdf: PdfDocument, standards: StandardList): void {
  needKind(standards, "list", "standards");

  checkOnSave(pdf, knownOf(pdf, standards), (document, standard) => {
    const rules = rulesOf(standard)!;

    return [
      ...(rules.tags ? new TagChecker(document, rules).check() : []),
      ...new ContentChecker(document, rules).check(),
    ];
  });
}

/** The standards that a document can have as its target. Types keep the others out, but JavaScript has none */
function knownOf(pdf: PdfDocument, standards: readonly PdfStandard[]): PdfStandard[] {
  const [archive] = standards.filter(name => rulesOf(name)?.archive);
  const known: PdfStandard[] = [];
  const broken: Array<{ standard: string; problems: string[] }> = [];

  for (const standard of new Set(standards)) {
    const rules = rulesOf(standard);

    if (!rules) {
      broken.push({ standard, problems: [`Kradat can only create ${STANDARDS.join(", ")}`] });
    } else if (rules.archive && standard !== archive) {
      const problem = `A document can only follow one version of PDF/A, and the list already has ${archive}`;

      broken.push({ standard, problems: [problem] });
    } else {
      known.push(standard);
    }
  }

  if (broken.length > 0) {
    const error = standardError(broken);

    pdf.context.report(error, [error.message], "\nThe file will not say that it does");
  }

  return known;
}
