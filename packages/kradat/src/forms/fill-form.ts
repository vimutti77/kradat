import type { PdfDocument } from "../document/document";
import { needNames } from "../syntax/options";
import type { FieldValue } from "./field";
import { prepareValue } from "./field-value";
import { getField, getFields, unknownField } from "./get-fields";

/**
 * Get the values of all fields that can have one, by their names. If nothing is chosen, the value
 * is `null`. You can save the result as JSON, and pass it to `fillForm()` later.
 */
export function getFormValues(
  pdf: PdfDocument,
): Record<string, string | boolean | readonly string[] | null> {
  return Object.fromEntries(
    getFields(pdf)
      .filter(({ type }) => type !== "button" && type !== "signature")
      .map(({ name, value }) => [name, value ?? null]),
  );
}

/**
 * Fill in several fields by their names. Pass a text for a text field, `true` or `false` for a
 * checkbox, the value of an option for a field with options, and `null` to clear a field. Texts and
 * options can also be numbers. Fields that you leave out, or that are `undefined`, stay as they
 * are. If one of the values is invalid, there is an error, and nothing is filled in.
 *
 * @param values Such as `{ name: "Mali", age: 42, agree: true }`
 */
export function fillForm(
  pdf: PdfDocument,
  values: Readonly<Record<string, FieldValue | number | null>>,
): void {
  needNames(values, "values of a form");

  const given = Object.entries(values).filter(([, value]) => value !== undefined);
  // Before anything is filled in, so that nothing is if one of them is wrong
  const changes = given.map(([name, value]) =>
    prepareValue(getField(pdf, name) ?? unknownField(pdf, name), value ?? undefined),
  );

  changes.forEach(change => change());
}
