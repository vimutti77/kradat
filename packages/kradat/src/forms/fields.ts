import { PdfError } from "../syntax/errors";
import { formatNumber } from "../syntax/serialize";
import { PdfName } from "../syntax/values";
import { PdfDropdown, PdfListField } from "./choice-fields";
import { type FieldValue, Flag } from "./field";
import type { Form } from "./form";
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

/** The field for a node, which is always the same. */
export function toField(form: Form, node: FieldNode): AnyField {
  let field = form.fields.get(node);

  if (!field) {
    field = newField(form, node);
    form.fields.set(node, field);
    letRedraw(form);
  }

  return field;
}

/** Called before something changes that is not a field. */
export function changeForm(form: Form): void {
  letRedraw(form);
  form.change();
}

function letRedraw(form: Form): void {
  form.redraw = () => {
    form.isOutdated = true;
    form.objects.isLeftToViewer = false;
    drawForViewer(form, () => redrawAll(form, form.nodes));
  };
}

/**
 * Draw fields that come from a document that leaves this to the viewer. If this one said so as well,
 * the viewer would draw all of its other fields again.
 */
export function drawCopied(form: Form, draw: () => void): void {
  const { isOutdated } = form;

  // Only these are. The others keep what the file draws, also if they are changed later
  form.isOutdated = true;
  drawForViewer(form, draw);
  form.isOutdated = isOutdated;
}

export function redrawAll(form: Form, nodes: readonly FieldNode[]): void {
  for (const node of nodes) {
    toField(form, node).redraw();
  }
}

/** Draw fields for the viewer, or leave all to it if there are letters that no font has. */
export function drawForViewer(form: Form, draw: () => void): void {
  const { objects } = form;
  const { context } = objects;

  form.isRedrawing = true;
  // The viewer may know the letters that the fonts do not have
  context.isStrict = true;

  try {
    draw();
  } catch (error) {
    if (!(error instanceof PdfError)) {
      throw error;
    }

    objects.isLeftToViewer = true;
  } finally {
    context.isStrict = false;
    form.isRedrawing = false;
  }
}

function newField(form: Form, node: FieldNode): AnyField {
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
export function setValue(field: AnyField, value: FieldValue | number): void {
  const wrong = (expected: string) =>
    new PdfError(
      "invalid-use",
      `The field "${field.name}" is a ${field.type}: give it ${expected}`,
    );

  // Check boxes have none, although their value in the file can be `1`
  if (typeof value === "number" && field.type !== "checkbox") {
    setValue(field, formatNumber(value));

    return;
  }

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
      if (typeof value === "boolean" || typeof value === "number") {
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
