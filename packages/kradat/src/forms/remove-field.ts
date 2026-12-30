import type { PdfDocument } from "../document/document";
import { PdfError } from "../syntax/errors";
import type { PdfDict } from "../syntax/values";
import type { PdfField } from "./field";
import { toField } from "./fields";
import type { Form } from "./form";

/**
 * Remove a field from the document, with all places where it is. Nothing happens if it is not there anymore.
 *
 * @param field One of this document, such as from `getField()`
 */
export function removeField(pdf: PdfDocument, field: PdfField): void {
  if (isInForm(pdf, field)) {
    takeOut(field);
  }
}

/** Whether a field is still in its form. An error if that is not of the document that the caller names. */
export function isInForm(pdf: PdfDocument, field: PdfField): boolean {
  const { form, node } = field;

  if (form.objects.context !== pdf.context) {
    throw new PdfError("foreign-object", "The field belongs to another document");
  }

  return form.index.nodes.has(node);
}

export function takeOut(field: PdfField): void {
  const { form, node } = field;

  form.change();
  form.objects.remove(node);
  form.removed(node);
}

/**
 * Remove the fields that are at one of these places, with all others that they have, so that nobody
 * can find what was there.
 */
export function removeFieldsAt(form: Form, places: ReadonlySet<PdfDict>): void {
  // It has the text of the pages once more
  form.objects.dropXfa();

  for (const node of places.size > 0 ? form.nodes : []) {
    if (node.widgets.some(widget => places.has(widget))) {
      takeOut(toField(form, node));
    }
  }
}
