import type { AnyAnnotation } from "../annotations/annotation";
import { flattenAnnotations } from "../annotations/flatten-annotations";
import { flattenForm } from "../forms/flatten-form";
import type { PdfDocument } from "./document";

/**
 * Make form fields and comments a part of the pages, so that nobody can change them. Links and
 * files stay, and comments that are hidden go. The result has what else is left, of all pages, because nobody can say
 * how it looks.
 */
export function flattenPdf(pdf: PdfDocument): AnyAnnotation[] {
  const left = pdf.list.pages.flatMap(flattenAnnotations);

  // Viewers draw fields after all comments, wherever the page has them in its list
  flattenForm(pdf);

  return left;
}
