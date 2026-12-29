/** Makes documents that follow standards. */

import type { PdfPlugin } from "kradat";

import { ArchiveChecker } from "./pdf-a";

/**
 * Let documents follow PDF/A, the standard for documents that are kept for years.
 *
 * @example
 * const pdf = PdfDocument.create({ plugins: [standards()] });
 *
 * pdf.standards = ["PDF/A-3u"];
 */
export function standards(): PdfPlugin {
  return {
    name: "standards",
    followStandards: (document, [standard]) => new ArchiveChecker(document, standard).check(),
  };
}
