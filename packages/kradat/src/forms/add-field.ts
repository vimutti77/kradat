import { writeDefaultAppearance } from "../annotations/default-appearance";
import type { PdfDocument } from "../document/document";
import { type Font, fontsFrom, getStandardFont } from "../fonts/font";
import { PdfError } from "../syntax/errors";
import { type DictEntries, PdfDict, PdfName, PdfString } from "../syntax/values";
import { writeAction } from "./button-action";
import type { PdfDropdown, PdfListField } from "./choice-fields";
import { fieldSizeOf, type FieldStyle, type FieldValue, quaddingOf } from "./field";
import { setValue, toField } from "./fields";
import { type Form, formOf } from "./form";
import { chainOf } from "./form-objects";
import {
  getButton,
  getCheckbox,
  getDropdown,
  getListField,
  getRadioGroup,
  getSignatureField,
  getTextField,
} from "./get-fields";
import { markStyleOf } from "./marks";
import {
  type AddButtonOptions,
  type AddCheckboxOptions,
  type AddDropdownOptions,
  type AddListFieldOptions,
  type AddRadioGroupOptions,
  type AddSignatureFieldOptions,
  type AddTextFieldOptions,
  addTo,
  type FieldOptions,
  type FieldPosition,
  flagsOf,
  type NewField,
  newWidget,
  writeOptions,
} from "./new-field";
import type { PdfPushButton } from "./push-button";
import { removeField } from "./remove-field";
import type { PdfSignatureField } from "./signature-field";
import type { PdfTextField } from "./text-field";
import type { PdfCheckbox, PdfRadioGroup } from "./toggle-fields";

/**
 * Add a field for text.
 *
 * @param name What the field is called in the values of the form. A dot puts it below another one, as
 * in `address.city`
 */
export function addTextField(
  pdf: PdfDocument,
  name: string,
  options: AddTextFieldOptions,
): PdfTextField {
  const { value = "", multiline, password, maxLength, comb } = options;

  if (comb && maxLength === undefined) {
    throw new PdfError("invalid-use", "A field with cells needs a maxLength");
  }

  add(pdf, name, options, value, {
    positions: [options],
    flags: { multiline, password, comb },
    entries: { FT: PdfName.of("Tx"), MaxLen: maxLength },
  });

  return getTextField(pdf, name);
}

/**
 * Add a box that people can check.
 *
 * @param name What the field is called in the values of the form, such as `address.city`
 */
export function addCheckbox(
  pdf: PdfDocument,
  name: string,
  options: AddCheckboxOptions,
): PdfCheckbox {
  const { value = false } = options;
  const mark = markStyleOf(options.mark, pdf.context) ?? "check";

  add(pdf, name, options, value, {
    positions: [options],
    mark,
    entries: { FT: PdfName.of("Btn") },
  });

  return getCheckbox(pdf, name);
}

/**
 * Add buttons of which only one can be on.
 *
 * @param name What the field is called in the values of the form, such as `address.city`
 */
export function addRadioGroup(
  pdf: PdfDocument,
  name: string,
  options: AddRadioGroupOptions,
): PdfRadioGroup {
  const { value } = options;
  const mark = markStyleOf(options.mark, pdf.context) ?? "circle";
  const values = options.options.map(option => option.value);

  if (new Set(values).size !== values.length || values.length === 0) {
    throw new PdfError("invalid-use", "Radio buttons need values that differ from each other");
  }

  add(pdf, name, options, value, {
    isGroup: true,
    positions: options.options,
    mark,
    flags: { radio: true, staysOn: true },
    entries: {
      FT: PdfName.of("Btn"),
      // The states are only numbers, because not all programs know names with other letters
      Opt: values.map(item => PdfString.ofText(item)),
    },
  });

  return getRadioGroup(pdf, name);
}

/**
 * Add a field that opens a list to choose one option from.
 *
 * @param name What the field is called in the values of the form, such as `address.city`
 */
export function addDropdown(
  pdf: PdfDocument,
  name: string,
  options: AddDropdownOptions,
): PdfDropdown {
  const { value, editable } = options;

  add(pdf, name, options, value, {
    positions: [options],
    flags: { dropdown: true, editable },
    entries: {
      FT: PdfName.of("Ch"),
      Opt: writeOptions(options.options),
    },
  });

  return getDropdown(pdf, name);
}

/**
 * Add a field that shows its options as a list.
 *
 * @param name What the field is called in the values of the form, such as `address.city`
 */
export function addListField(
  pdf: PdfDocument,
  name: string,
  options: AddListFieldOptions,
): PdfListField {
  const { value, multiple } = options;

  add(pdf, name, options, value, {
    positions: [options],
    flags: { multiple },
    entries: {
      FT: PdfName.of("Ch"),
      Opt: writeOptions(options.options),
    },
  });

  return getListField(pdf, name);
}

/**
 * Add a button that does something, such as sending the form.
 *
 * @param name What the field is called in the values of the form, such as `address.city`
 */
export function addButton(
  pdf: PdfDocument,
  name: string,
  options: AddButtonOptions,
): PdfPushButton {
  const { text = "", label = text || undefined, action, print = true } = options;

  add(pdf, name, { ...options, label }, text, {
    positions: [options],
    flags: { pushButton: true },
    entries: {
      FT: PdfName.of("Btn"),
      // Looks as if it goes down while somebody presses it
      H: PdfName.of("P"),
      A: action && writeAction(action, pdf.context),
      ...(!print && { F: undefined }),
    },
  });

  return getButton(pdf, name);
}

/**
 * Add a field to sign the document in, now or later.
 *
 * @param name What the field is called in the values of the form, such as `address.city`
 */
export function addSignatureField(
  pdf: PdfDocument,
  name: string,
  options: AddSignatureFieldOptions,
): PdfSignatureField {
  const { x = 0, y = 0, width = 0, height = 0, page, label, tag } = options;

  add(pdf, name, { label }, undefined, {
    isEmpty: true,
    positions: [{ page, x, y, width, height, tag }],
    entries: { FT: PdfName.of("Sig") },
  });

  return getSignatureField(pdf, name);
}

/** Put a new field into the form, and on its pages. */
function add(
  { context }: PdfDocument,
  name: string,
  options: FieldOptions,
  value: FieldValue,
  { positions, isGroup, isEmpty, mark, flags = {}, entries }: NewField,
): void {
  const form = formOf(context);
  const { objects } = form;
  const parts = name.split(".");

  checkName(form, name);
  positions.forEach(place => checkPosition(form, place, isEmpty));

  // Before anything is added, because all of this can be a reason to stop
  const widgets = positions.map(place => newWidget(place, options, mark));
  const fonts = isEmpty ? [] : fontsFrom(options.font, context);
  // The sign of a button is a letter of this font
  const [first = getStandardFont("Helvetica")] = mark ? [getStandardFont("ZapfDingbats")] : fonts;
  const text = isEmpty ? {} : textEntries(form, first, options);
  // Buttons that belong together are below their field. Others are the field themselves
  const dict = isGroup ? new PdfDict() : widgets[0];
  const above = objects.parentFor(parts.slice(0, -1));
  const ref = context.objects.add(dict);

  for (const [key, entry] of Object.entries({
    ...entries,
    ...text,
    T: PdfString.ofText(parts[parts.length - 1]),
    TU: options.label === undefined ? undefined : PdfString.ofText(options.label),
    Ff: flagsOf({ readOnly: options.readOnly, required: options.required, ...flags }),
    Parent: above && context.objects.refOf(above),
  })) {
    dict.set(key, entry);
  }

  for (const [i, widget] of widgets.entries()) {
    const { page, tag, width, height } = positions[i];

    if (widget !== dict) {
      widget.set("Parent", ref);
      addTo(dict, "Kids", context.objects.add(widget));
    }

    addTo(page.dict, "Annots", context.objects.refOf(widget));
    objects.placed(widget, page);

    // Signatures that nobody can see are not a part of the page
    if (width > 0 && height > 0) {
      context.tags?.addAnnotation(widget, page, tag);
    }
  }

  addTo(above ?? objects.require(), above ? "Kids" : "Fields", ref);

  const field = toField(form, form.added({ name, chain: chainOf(dict), widgets }));

  if (isEmpty) {
    return;
  }

  try {
    field.useFonts(fonts);

    if (field.type === "button") {
      field.text = String(value);
    } else {
      setValue(field, value);
      // What it goes back to when somebody empties the form
      dict.set("DV", value ? dict.get("V") : undefined);
    }
  } catch (error) {
    removeField(field);
    throw error;
  }
}

function textEntries({ objects }: Form, font: Font, style: FieldStyle): DictEntries {
  const { size, color = "#000", align } = style;
  const { context } = objects;

  return {
    DA: writeDefaultAppearance(
      { font: objects.nameOfFont(font), size: fieldSizeOf(size, context), color },
      context,
    ),
    Q: quaddingOf(align, context) || undefined,
  };
}

function checkName({ index }: Form, name: string): void {
  if (name.split(".").includes("")) {
    throw new PdfError("invalid-use", `Not a name for a field: "${name}"`);
  }

  const { nodes, byName, parents } = index;
  const above = name.split(".").map((_, i, parts) => parts.slice(0, i + 1).join("."));

  // Most names are good, and that is quick to see
  if (!parents.has(name) && !above.some(other => byName.has(other))) {
    return;
  }

  for (const { name: other } of nodes) {
    // A field with a value cannot have others below it
    if (`${other}.`.startsWith(`${name}.`) || `${name}.`.startsWith(`${other}.`)) {
      throw new PdfError("invalid-use", `The document has a field "${other}" already`);
    }
  }
}

function checkPosition(
  { objects: { context } }: Form,
  { page, width, height, tag }: FieldPosition,
  canBeEmpty = false,
): void {
  if (!context.list.pages.includes(page)) {
    throw new PdfError("foreign-object", "The page is not in this document");
  }

  if (!(width > 0 && height > 0) && !(canBeEmpty && width === 0 && height === 0)) {
    throw new PdfError("invalid-use", `A field cannot be ${width} × ${height}`);
  }

  if (tag) {
    context.tags?.checkAnnotation(tag);
  }
}
