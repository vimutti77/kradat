import { PdfError } from "../syntax/errors";
import { PdfName } from "../syntax/values";
import { PdfDropdown, PdfListField } from "./choice-fields";
import { type FieldContext, type FieldValue, Flag, PdfField } from "./field";
import { type FieldNode, valueIn } from "./form-objects";
import { PdfSignatureField } from "./signature-field";
import { PdfTextField } from "./text-field";
import { PdfCheckbox, PdfRadioGroup } from "./toggle-fields";

/** A button that does something, such as sending the form. It has no value. */
export class PdfPushButton extends PdfField {
  readonly type = "button";

  /** Always undefined, because buttons have no value. */
  get value(): undefined {
    return undefined;
  }

  set value(_value: undefined) {
    throw new PdfError("invalid-use", `The field "${this.name}" cannot have a value`);
  }

  /** @internal */
  redraw(): void {
    // Its look is all that there is
  }
}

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

/** Set a value of any type, and complain if it is not one for the field. */
export function setValue(field: AnyField, value: FieldValue): void {
  const wrong = (expected: string) =>
    new PdfError(
      "invalid-use",
      `The field "${field.name}" is a ${field.type}: give it ${expected}`,
    );

  switch (field.type) {
    case "checkbox":
      if (value !== undefined && typeof value !== "boolean") {
        throw wrong("true or false");
      }

      field.value = value ?? false;
      break;
    case "list":
      if (typeof value === "boolean") {
        throw wrong("a text, or a list of them");
      }

      field.value = value;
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
        field.value = value;
      }

      break;
    default:
      // Says why it cannot have one
      field.value = undefined;
  }
}
