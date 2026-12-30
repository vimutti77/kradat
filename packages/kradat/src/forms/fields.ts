import { PdfName } from "../syntax/values";
import { PdfDropdown, PdfListBox } from "./choice-fields";
import { Flag } from "./field";
import type { Form } from "./form";
import { type FieldNode, valueIn } from "./form-objects";
import { PdfButton } from "./push-button";
import { PdfSignatureField } from "./signature-field";
import { PdfTextField } from "./text-field";
import { PdfCheckbox, PdfRadioGroup } from "./toggle-fields";

/** A field of any kind. Its `type` tells which one it is. */
export type AnyField =
  | PdfTextField
  | PdfCheckbox
  | PdfRadioGroup
  | PdfDropdown
  | PdfListBox
  | PdfButton
  | PdfSignatureField;

/** The field for a node, which is always the same. */
export function toField(form: Form, node: FieldNode): AnyField {
  let field = form.fields.get(node);

  if (!field) {
    field = newField(form, node);
    form.fields.set(node, field);
  }

  return field;
}

function newField(form: Form, node: FieldNode): AnyField {
  const { chain, widgets } = node;
  const type = valueIn(chain, "FT");
  const flags = valueIn(chain, "Ff");
  const has = (flag: number) => typeof flags === "number" && (flags & flag) !== 0;

  switch (type instanceof PdfName ? type.text : "") {
    case "Btn": {
      if (has(Flag.pushButton)) {
        return new PdfButton(form, node);
      }

      const states = new Set(widgets.flatMap(widget => widget.dict("AP")?.dict("N")?.keys() ?? []));

      states.delete("Off");

      return has(Flag.radio) || states.size > 1
        ? new PdfRadioGroup(form, node)
        : new PdfCheckbox(form, node);
    }

    case "Ch":
      return has(Flag.dropdown) ? new PdfDropdown(form, node) : new PdfListBox(form, node);
    case "Sig":
      return new PdfSignatureField(form, node);
    default:
      return new PdfTextField(form, node);
  }
}
