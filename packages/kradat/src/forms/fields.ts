import { PdfError } from "../syntax/errors";
import { PdfName } from "../syntax/values";
import { PdfDropdown, PdfListField } from "./choice-fields";
import { type FieldContext, type FieldValue, Flag } from "./field";
import { type FieldNode, valueIn } from "./form-objects";
import { PdfPushButton } from "./push-button";
import { PdfSignatureField } from "./signature-field";
import { PdfTextField } from "./text-field";
import { PdfCheckbox, PdfRadioGroup } from "./toggle-fields";

/** A field of any kind. Its `type` tells which one it is. */
export type AnyField =
  | PdfTextField
  | PdfCheckbox
  | PdfRadioGroup
  | PdfDropdown
  | PdfListField
  | PdfPushButton
  | PdfSignatureField;

export function toField(form: FieldContext, node: FieldNode): AnyField {
  const { chain, widgets } = node;
  const type = valueIn(chain, "FT");
  const flags = valueIn(chain, "Ff");
  const has = (flag: number) => typeof flags === "number" && (flags & flag) !== 0;

  switch (type instanceof PdfName ? type.text : "") {
    case "Btn": {
      if (has(Flag.pushButton)) {
        return new PdfPushButton(form, node);
      }

      const states = new Set(widgets.flatMap(widget => widget.dict("AP")?.dict("N")?.keys() ?? []));

      states.delete("Off");

      return has(Flag.radio) || states.size > 1
        ? new PdfRadioGroup(form, node)
        : new PdfCheckbox(form, node);
    }

    case "Ch":
      return has(Flag.dropdown) ? new PdfDropdown(form, node) : new PdfListField(form, node);
    case "Sig":
      return new PdfSignatureField(form, node);
    default:
      return new PdfTextField(form, node);
  }
}

const hasOption = ({ options }: PdfRadioGroup | PdfDropdown | PdfListField, value: string) =>
  options.some(option => (typeof option === "string" ? option : option.value) === value);

/**
 * Set a value of any type, and complain if it is not one for the field. What viewers and web pages
 * send is also one: "Off" or an empty text if nothing is chosen, and the state of a check box.
 */
export function setValue(field: AnyField, value: FieldValue): void {
  const wrong = (expected: string) =>
    new PdfError(
      "invalid-use",
      `The field "${field.name}" is a ${field.type}: give it ${expected}`,
    );

  switch (field.type) {
    case "checkbox":
      if (typeof value === "boolean") {
        field.value = value;
      } else if (value === undefined || value === "" || value === "Off") {
        field.value = false;
      } else if (typeof value === "string" && field.isOn(value)) {
        field.value = true;
      } else {
        throw wrong("true or false");
      }

      break;
    case "list":
      if (typeof value === "boolean") {
        throw wrong("a text, or a list of them");
      }

      field.value = value === "" && !hasOption(field, value) ? undefined : value;
      break;
    case "text":
    case "radio":
    case "dropdown":
      if (value !== undefined && typeof value !== "string") {
        throw wrong("a text");
      }

      if (field.type === "text") {
        field.value = value ?? "";
      } else {
        const isNothing = value === "" || (value === "Off" && field.type === "radio");

        field.value = isNothing && !hasOption(field, value) ? undefined : value;
      }

      break;
    default:
      if (value !== undefined && value !== "") {
        // Says why it cannot have one
        field.value = undefined;
      }
  }
}
