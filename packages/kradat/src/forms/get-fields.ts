import type { PdfDocument } from "../document/document";
import { PdfError } from "../syntax/errors";
import { PdfDropdown, PdfListBox } from "./choice-fields";
import { type AnyField, toField } from "./fields";
import { formOf } from "./form";
import { PdfButton } from "./push-button";
import { PdfSignatureField } from "./signature-field";
import { PdfTextField } from "./text-field";
import { PdfCheckbox, PdfRadioGroup } from "./toggle-fields";

/** A class for fields */
type Kind<T extends AnyField> = abstract new (...args: never[]) => T;

/** More are too many for a message */
const MAX_NAMES = 20;

/** Get all fields of the form, in the order of the file */
export function getFields(pdf: PdfDocument): AnyField[] {
  const form = formOf(pdf.context);

  return form.nodes.map(node => toField(form, node));
}

/**
 * Get the field with this name, or undefined.
 *
 * @param name The full name, with a dot between its parts, such as `address.city`
 */
export function getField(pdf: PdfDocument, name: string): AnyField | undefined {
  const form = formOf(pdf.context);
  const node = form.index.byName.get(name);

  return node && toField(form, node);
}

/**
 * Get the text field with this name. Throws an error if there is none, like the functions for the
 * other types.
 *
 * @param name The full name, such as `address.city`
 */
export const getTextField = (pdf: PdfDocument, name: string): PdfTextField =>
  need(pdf, name, "text", PdfTextField);

/**
 * Get the checkbox with this name. Throws an error if there is none.
 *
 * @param name The full name, such as `address.city`
 */
export const getCheckbox = (pdf: PdfDocument, name: string): PdfCheckbox =>
  need(pdf, name, "checkbox", PdfCheckbox);

/**
 * Get the radio group with this name. Throws an error if there is none.
 *
 * @param name The full name, such as `address.city`
 */
export const getRadioGroup = (pdf: PdfDocument, name: string): PdfRadioGroup =>
  need(pdf, name, "radio", PdfRadioGroup);

/**
 * Get the dropdown with this name. Throws an error if there is none.
 *
 * @param name The full name, such as `address.city`
 */
export const getDropdown = (pdf: PdfDocument, name: string): PdfDropdown =>
  need(pdf, name, "dropdown", PdfDropdown);

/**
 * Get the list box with this name. Throws an error if there is none.
 *
 * @param name The full name, such as `address.city`
 */
export const getListBox = (pdf: PdfDocument, name: string): PdfListBox =>
  need(pdf, name, "list", PdfListBox);

/**
 * Get the button with this name. Throws an error if there is none.
 *
 * @param name The full name, such as `address.city`
 */
export const getButton = (pdf: PdfDocument, name: string): PdfButton =>
  need(pdf, name, "button", PdfButton);

/**
 * Get the signature field with this name. Throws an error if there is none.
 *
 * @param name The full name, such as `address.city`
 */
export const getSignatureField = (pdf: PdfDocument, name: string): PdfSignatureField =>
  need(pdf, name, "signature", PdfSignatureField);

function need<T extends AnyField>(
  pdf: PdfDocument,
  name: string,
  type: T["type"],
  kind: Kind<T>,
): T {
  const field = getField(pdf, name) ?? unknownField(pdf, name);

  if (!(field instanceof kind)) {
    throw new PdfError("invalid-use", `The field "${name}" is a ${field.type}, not a ${type}`);
  }

  return field;
}

/** An error that says which fields there are. */
export function unknownField(pdf: PdfDocument, name: string): never {
  const names = [...formOf(pdf.context).index.byName.keys()];
  const shown = names.slice(0, MAX_NAMES).map(other => `"${other}"`);

  throw new PdfError(
    "invalid-use",
    names.length === 0
      ? "The document has no form fields"
      : `There is no field "${name}", only ${shown.join(", ")}` +
          (names.length > shown.length ? ` and ${names.length - shown.length} more` : ""),
  );
}
