import type { PdfDocument } from "../document/document";
import { PdfError } from "../syntax/errors";
import { needKind } from "../syntax/options";
import type { PdfDict } from "../syntax/values";
import { changeForm } from "./draw-field";
import type { PdfField } from "./field";
import { toField } from "./fields";
import type { Form } from "./form";

/**
 * Remove a field from the document, in all of its places. Nothing happens if it is not in the
 * document anymore.
 *
 * @param field A field of this document, such as from `getField()`
 */
export function removeField(pdf: PdfDocument, field: PdfField): void {
  checkOwner(pdf, field);
  pdf.context.noteRemoval("field", field.dict);
  takeOut(field);
}

/** A field changes its own document, and that has to be the one that the caller names. */
export function checkOwner(pdf: PdfDocument, field: PdfField): void {
  needKind(field, "object", "field");

  if (field.form.objects.context !== pdf.context) {
    throw new PdfError("foreign-object", "The field belongs to another document");
  }
}

export function takeOut(field: PdfField): void {
  const { form, node } = field;

  changeForm(form);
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
      form.tellSigned(node);
      takeOut(toField(form, node));
    }
  }
}
