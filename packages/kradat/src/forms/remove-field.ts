import type { PdfDict } from "../syntax/values";
import type { PdfField } from "./field";
import { toField } from "./fields";
import type { Form } from "./form";

/** Remove a field from the document, with all places where it is. */
export function removeField(field: PdfField): void {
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
      removeField(toField(form, node));
    }
  }
}
