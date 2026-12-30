import type { PdfDocument } from "kradat";
import {
  type ArchiveStandard,
  claimStandards,
  type PdfStandard,
  type StandardCheck,
} from "kradat/internal";

import { ContentChecker } from "./pdf-a";
import { TagChecker } from "./pdf-ua";
import { rulesOf } from "./rules";

/** The standards for a document: one kind of PDF/A, PDF/UA, or both. An empty list is for none */
export type StandardList =
  | readonly []
  | readonly [ArchiveStandard]
  | readonly ["PDF/UA-1"]
  | readonly [ArchiveStandard, "PDF/UA-1"]
  | readonly ["PDF/UA-1", ArchiveStandard];

/** What a document has to say about itself. PDF/UA needs both, and PDF/A can do without */
export interface VerifyStandardsOptions {
  /** The title of the document, which becomes `pdf.info.title` */
  title: string;
  /** The code of the language that it is in, such as `en`, which becomes `pdf.language` */
  language: string;
}

/** With a list that is wrong, all options are optional, so that the error is about the list */
type OptionsFor<List extends StandardList> = StandardList extends List
  ? [options?: Partial<VerifyStandardsOptions>]
  : "PDF/UA-1" extends List[number]
    ? [options: VerifyStandardsOptions]
    : [options?: Partial<VerifyStandardsOptions>];

/**
 * Make a document follow standards: PDF/A, for documents that are kept for years, and PDF/UA, for
 * documents that everyone can read. Call it when everything is drawn.
 *
 * It adds what the standards ask for, and looks for what they do not allow. If there is something,
 * that is a `PdfError` with the code `standard`, which lists all of it. In production, it is a
 * warning, and the document only says that it follows the standards of the result.
 *
 * `savePdf()` looks again, because the document can have changed until then.
 *
 * @param standards One kind of PDF/A, `PDF/UA-1`, or both. With an empty list, the document no
 * longer says that it follows any
 * @returns Those that the document follows
 *
 * @example
 * const passed = verifyStandards(pdf, ["PDF/A-3a", "PDF/UA-1"], { title: "Bill", language: "en" });
 */
export function verifyStandards<const List extends StandardList>(
  pdf: PdfDocument,
  standards: List,
  ...[options]: OptionsFor<List>
): PdfStandard[] {
  const { title, language } = options ?? {};
  const [archive] = standards.filter(name => rulesOf(name)?.archive);

  // It can have a title for each of several languages, which stay if it is one of them
  if (title && title !== pdf.info.title) {
    pdf.info.title = title;
  }

  if (language) {
    pdf.language = language;
  }

  const check: StandardCheck = (document, standard) => {
    const rules = rulesOf(standard);

    // Types keep these two out, but JavaScript has none
    if (!rules) {
      return ["Kradat can make PDF/A-2a, PDF/A-2u, PDF/A-3a, PDF/A-3u and PDF/UA-1, but not this"];
    }

    if (rules.archive && standard !== archive) {
      return [`A document can only be one kind of PDF/A, and ${archive} comes first`];
    }

    return [
      ...(rules.tags ? new TagChecker(document, rules).check() : []),
      ...new ContentChecker(document, rules).check(),
    ];
  };

  return claimStandards(pdf, standards, check);
}
