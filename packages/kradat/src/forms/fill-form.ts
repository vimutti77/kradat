import type { PdfDocument } from "../document/document";
import { PdfError } from "../syntax/errors";
import { needKind } from "../syntax/options";
import type { FieldValue } from "./field";
import { prepareValue } from "./fields";
import { getField, getFields, unknownField } from "./get-fields";

/**
 * Get the values of all fields that can have one, by their names. `null` says that nothing is chosen. So all of it can
 * be saved as JSON, and given to `fillForm()` again.
 */
export function getFormValues(pdf: PdfDocument): Record<string, NonNullable<FieldValue> | null> {
  return Object.fromEntries(
    getFields(pdf)
      .filter(({ type }) => type !== "button" && type !== "signature")
      .map(({ name, value }) => [name, value ?? null]),
  );
}

/**
 * Fill in several fields by their names: texts, `true` and `false` for check boxes, the value of
 * an option for fields with options, and `null` to clear a field. Texts and options can also be numbers.
 * Fields that are not in the values stay as they are, and so do those with `undefined`. If one of the values cannot
 * be, that is an error, and nothing is filled in.
 *
 * @param values Such as `{ name: "Mali", age: 42, agree: true }`
 */
export function fillForm(
  pdf: PdfDocument,
  values: Readonly<Record<string, FieldValue | number | null>>,
): void {
  needKind(values, "object", "values of a form");

  // These look right, but have no properties, so nothing would be filled in
  if (Symbol.iterator in values) {
    throw new PdfError(
      "invalid-use",
      "The values of a form have to be an object with the names of the fields. Make one with Object.fromEntries() of a Map, FormData or URLSearchParams",
    );
  }

  const given = Object.entries(values).filter(([, value]) => value !== undefined);
  // Before anything is filled in, so that nothing is if one of them is wrong
  const changes = given.map(([name, value]) => {
    const field = getField(pdf, name) ?? unknownField(pdf, name);

    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new PdfError("invalid-use", `The field "${name}" cannot be ${value}`);
    }

    return prepareValue(field, value ?? undefined);
  });

  changes.forEach(change => change());
}
