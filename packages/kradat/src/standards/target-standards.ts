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

/** The standards for a document: one kind of PDF/A, PDF/UA, or both. An empty list is for none */
export type StandardList =
  | readonly []
  | readonly [ArchiveStandard]
  | readonly ["PDF/UA-1"]
  | readonly [ArchiveStandard, "PDF/UA-1"]
  | readonly ["PDF/UA-1", ArchiveStandard];

/**
 * Set which standards a document should follow: PDF/A, for documents that are kept for years, and
 * PDF/UA, for documents that everyone can read. It does not matter if that is before or after you draw.
 *
 * `savePdf()` and `sign()` add what the standards ask for, and look for what they do not allow. If there
 * is something, that is a `PdfError` with the code `standard`, which lists all of it. In production, it
 * is a warning, and the file only says that it follows the others. `pdf.standards` tells which.
 *
 * PDF/UA needs the `title` of `updateInfo()` and the `language` of `updatePdf()` as well.
 *
 * @param standards One kind of PDF/A, `PDF/UA-1`, or both. With an empty list, the file no longer
 * says that it follows any
 *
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
      broken.push({ standard, problems: [`Kradat can only make ${STANDARDS.join(", ")}`] });
    } else if (rules.archive && standard !== archive) {
      const problem = `A document can only be one kind of PDF/A, and ${archive} comes first`;

      broken.push({ standard, problems: [problem] });
    } else {
      known.push(standard);
    }
  }

  if (broken.length > 0) {
    const error = standardError(broken);

    pdf.context.report(error, [error.message], "\nThe file will not say that it is");
  }

  return known;
}
