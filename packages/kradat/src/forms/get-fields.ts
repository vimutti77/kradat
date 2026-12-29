import type { PdfDocument } from "../document/document";
import { PdfError } from "../syntax/errors";
import { PdfDropdown, PdfListField } from "./choice-fields";
import { type AnyField, toField } from "./fields";
import { formOf } from "./form";
import { PdfPushButton } from "./push-button";
import { PdfSignatureField } from "./signature-field";
import { PdfTextField } from "./text-field";
import { PdfCheckbox, PdfRadioGroup } from "./toggle-fields";

/** A class for fields */
type Kind<T extends AnyField> = abstract new (...args: never[]) => T;

/** More are too many for a message */
const MAX_NAMES = 20;

/** All fields of the form, in the order of the file. */
export function getFields(pdf: PdfDocument): AnyField[] {
  const form = formOf(pdf.context);

  return form.nodes.map(node => toField(form, node));
}

/**
 * The field with a name, or undefined.
 *
 * @param name The full name, with a dot between its parts, such as `address.city`
 */
export function getField(pdf: PdfDocument, name: string): AnyField | undefined {
  const form = formOf(pdf.context);
  const node = form.index.byName.get(name);

  return node && toField(form, node);
}

/**
 * The text field with a name. Like the functions for other kinds, it throws if there is none.
 *
 * @param name The full name, such as `address.city`
 */
export const getTextField = (pdf: PdfDocument, name: string): PdfTextField =>
  need(pdf, name, "text", PdfTextField);

/**
 * The check box with a name. An error if there is none.
 *
 * @param name The full name, such as `address.city`
 */
export const getCheckbox = (pdf: PdfDocument, name: string): PdfCheckbox =>
  need(pdf, name, "checkbox", PdfCheckbox);

/**
 * The radio buttons with a name. An error if there are none.
 *
 * @param name The full name, such as `address.city`
 */
export const getRadioGroup = (pdf: PdfDocument, name: string): PdfRadioGroup =>
  need(pdf, name, "radio", PdfRadioGroup);

/**
 * The dropdown with a name. An error if there is none.
 *
 * @param name The full name, such as `address.city`
 */
export const getDropdown = (pdf: PdfDocument, name: string): PdfDropdown =>
  need(pdf, name, "dropdown", PdfDropdown);

/**
 * The list with a name. An error if there is none.
 *
 * @param name The full name, such as `address.city`
 */
export const getListField = (pdf: PdfDocument, name: string): PdfListField =>
  need(pdf, name, "list", PdfListField);

/**
 * The button with a name. An error if there is none.
 *
 * @param name The full name, such as `address.city`
 */
export const getButton = (pdf: PdfDocument, name: string): PdfPushButton =>
  need(pdf, name, "button", PdfPushButton);

/**
 * The field for a signature with a name. An error if there is none.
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
