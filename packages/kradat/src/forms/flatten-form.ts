import { drawAppearance } from "../annotations/appearance";
import type { PdfDocument } from "../document/document";
import type { PdfPage } from "../document/page";
import type { Tag } from "../graphics/tags";
import { deref, PdfDict, PdfName, PdfStream, PdfString } from "../syntax/values";
import { changeForm, drawAt } from "./draw-field";
import type { FieldPlace, PdfField } from "./field";
import type { AnyField } from "./fields";
import { formOf } from "./form";
import { getFields } from "./get-fields";
import { checkOwner, takeOut } from "./remove-field";

/** What fields are that nobody can fill in any more. All others show a text (Table 348) */
const ROLES: Record<string, string> = { button: "pb", checkbox: "cb", radio: "rb" };

/**
 * Turn all fields into page content, so that nobody can change them. After that, the document has
 * no form.
 */
export function flattenForm(pdf: PdfDocument): void {
  const form = formOf(pdf.context);
  const fields = getFields(pdf);
  const pages = new Map<PdfPage, Map<PdfDict, AnyField>>();

  for (const field of fields) {
    for (const { page, dict } of finish(field)) {
      pages.set(page, (pages.get(page) ?? new Map()).set(dict, field));
    }
  }

  for (const [page, widgets] of pages) {
    // Those that come later on the page cover the others, whatever the order in the form is
    for (const item of page.dict.array("Annots") ?? []) {
      const dict = deref(item);
      const field = dict instanceof PdfDict && widgets.get(dict);

      if (field) {
        drawAppearance(page, dict, () => flatTag(field, dict));
        widgets.delete(dict);
      }
    }

    // Some files name a page for a field that the page does not know
    for (const [dict, field] of widgets) {
      drawAppearance(page, dict, () => flatTag(field, dict));
    }
  }

  for (const field of fields) {
    form.tellSigned(field.node);
    takeOut(field);
  }

  form.objects.catalog?.delete("AcroForm");
  form.changedAll();
}

/**
 * Turn a field into page content, and remove the field. Nothing happens if it is not in the
 * document anymore.
 *
 * @param field A field of this document, such as from `getField()`
 */
export function flattenField(pdf: PdfDocument, field: PdfField): void {
  checkOwner(pdf, field);

  for (const { page, dict } of finish(field)) {
    drawAppearance(page, dict, () => flatTag(field, dict));
  }

  field.form.tellSigned(field.node);
  takeOut(field);
}

/** Make sure that the file says how a field looks, also without a form. Gives where it is. */
function finish(field: PdfField): readonly FieldPlace[] {
  const { form, node } = field;

  changeForm(form);

  // Some files leave it to the viewer how they look, and there is nothing that it could draw after this
  node.widgets.filter(widget => form.isUndrawn(widget)).forEach(widget => drawAt(field, widget));

  const resources = form.objects.dict?.raw("DR");
  const { places } = field;

  for (const { dict } of places) {
    const look = dict.dict("AP")?.get("N");

    if (look instanceof PdfStream && resources && !look.dict.has("Resources")) {
      // The form has them for all of its fields, but will be gone
      look.dict.set("Resources", resources);
    }
  }

  return places;
}

/** What a place is for screen readers when it is a part of the page (14.8.5.6) */
function flatTag({ form, type, label }: PdfField, widget: PdfDict): Tag {
  const { tags } = form.objects.context;

  if (!tags) {
    return "Artifact";
  }

  const tag = tags.tagOf(widget);
  const role = ROLES[type] ?? "tv";
  const isOn = widget.name("AS") !== "Off";

  if (tag.dict.name("S") === "Form") {
    tag.dict.set(
      "A",
      new PdfDict({
        O: PdfName.of("PrintField"),
        Role: PdfName.of(role),
        checked: role === "tv" || role === "pb" ? undefined : PdfName.of(isOn ? "on" : "off"),
        Desc: label === undefined ? undefined : PdfString.ofText(label),
      }),
    );
  }

  return tag;
}
