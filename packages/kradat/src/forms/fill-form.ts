import type { PdfDocument } from "../document/document";
import type { FieldValue } from "./field";
import { setValue } from "./fields";
import { getField, getFields, unknownField } from "./get-fields";

/** The values of all fields that can have one, by their names. */
export function readFormValues(pdf: PdfDocument): Record<string, FieldValue> {
  return Object.fromEntries(
    getFields(pdf)
      .filter(({ type }) => type !== "button" && type !== "signature")
      .map(({ name, value }) => [name, value]),
  );
}

/**
 * Fill in several fields by their names: texts, `true` and `false` for check boxes, the value of
 * an option for fields with options, and `undefined` to clear a field.
 *
 * @param values Such as `{ name: "Mali", agree: true }`
 */
export function fillForm(pdf: PdfDocument, values: Readonly<Record<string, FieldValue>>): void {
  // Before anything is filled in, so that nothing is if one of them is unknown
  const fields = Object.entries(values).map(([name, value]) => ({
    field: getField(pdf, name) ?? unknownField(pdf, name),
    value,
  }));

  for (const { field, value } of fields) {
    setValue(field, value);
  }
}
