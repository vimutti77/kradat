import { PdfError } from "../syntax/errors";
import { PdfName } from "../syntax/values";
import { PdfDropdown, PdfListField } from "./choice-fields";
import { type FieldContext, type FieldValue, Flag, PdfField } from "./field";
import { type FieldNode, valueIn } from "./form-objects";
import { PdfTextField } from "./text-field";
import { PdfCheckbox, PdfRadioGroup } from "./toggle-fields";

/** A field without a value: a button that does something, or a signature. */
export class PdfOtherField extends PdfField {
  /** @internal */
  constructor(
    form: FieldContext,
    node: FieldNode,
    readonly type: "button" | "signature",
  ) {
    super(form, node);
  }

  get value(): undefined {
    return undefined;
  }

  set value(_value: undefined) {
    throw new PdfError("invalid-use", `The field "${this.name}" cannot have a value`);
  }

  redraw(): void {
    // Its look is all that there is
  }
}

export type AnyField =
  PdfTextField | PdfCheckbox | PdfRadioGroup | PdfDropdown | PdfListField | PdfOtherField;

export function toField(form: FieldContext, node: FieldNode): AnyField {
  const { chain, widgets } = node;
  const type = valueIn(chain, "FT");
  const flags = valueIn(chain, "Ff");
  const has = (flag: number) => typeof flags === "number" && (flags & flag) !== 0;

  switch (type instanceof PdfName ? type.text : "") {
    case "Btn": {
      if (has(Flag.pushButton)) {
        return new PdfOtherField(form, node, "button");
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
      return new PdfOtherField(form, node, "signature");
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
      throw new PdfError("invalid-use", `The field "${field.name}" cannot have a value`);
  }
}
