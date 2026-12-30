import type { AnyAnnotation } from "../annotations/annotation";
import { flattenAnnotations } from "../annotations/flatten-annotations";
import { flattenForm } from "../forms/flatten-form";
import type { PdfDocument } from "./document";

/**
 * Turn form fields and comments into page content, so that nobody can change them. Links and files
 * stay, and hidden comments are removed. Returns everything that is left on any page, because
 * Kradat cannot know how it looks.
 */
export function flattenPdf(pdf: PdfDocument): AnyAnnotation[] {
  const left = pdf.list.pages.flatMap(flattenAnnotations);

  // Viewers draw fields after all comments, wherever the page has them in its list
  flattenForm(pdf);

  return left;
}
