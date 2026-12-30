import type { PdfDocument } from "../document/document";
import { PdfError } from "../syntax/errors";
import { needKind } from "../syntax/options";
import type { FieldValue } from "./field";
import { setValue } from "./fields";
import { getField, getFields, unknownField } from "./get-fields";

/** Get the values of all fields that can have one, by their names. */
export function getFormValues(pdf: PdfDocument): Record<string, FieldValue> {
  return Object.fromEntries(
    getFields(pdf)
      .filter(({ type }) => type !== "button" && type !== "signature")
      .map(({ name, value }) => [name, value]),
  );
}

/**
 * Fill in several fields by their names: texts, `true` and `false` for check boxes, the value of
 * an option for fields with options, and `undefined` or `null` to clear a field. Texts and options can
 * also be numbers.
 *
 * @param values Such as `{ name: "Mali", age: 42, agree: true }`
 */
export function fillForm(
  pdf: PdfDocument,
  values: Readonly<Record<string, FieldValue | number | null>>,
): void {
  needKind(values, "object", "values of a form");

  // Before anything is filled in, so that nothing is if one of them is unknown, or no number
  const fields = Object.entries(values).map(([name, value]) => {
    const field = getField(pdf, name) ?? unknownField(pdf, name);

    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new PdfError("invalid-use", `The field "${name}" cannot be ${value}`);
    }

    return { field, value: value ?? undefined };
  });

  for (const { field, value } of fields) {
    setValue(field, value);
  }
}
