import { flattenAnnotations } from "../annotations/flatten-annotations";
import { flattenForm } from "../forms/flatten-form";
import type { PdfDocument } from "./document";

/**
 * Make form fields and comments a part of the pages, so that nobody can change them. Links and
 * files stay, and so do annotations whose look the file does not have.
 */
export function flattenPdf(pdf: PdfDocument): void {
  for (const page of pdf.list.pages) {
    flattenAnnotations(page);
  }

  // Viewers draw fields after all comments, wherever the page has them in its list
  flattenForm(pdf);
}
