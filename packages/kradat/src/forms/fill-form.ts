import type { PdfDocument } from "../document/document";
import { reportValue } from "../syntax/errors";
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
 * an option for fields with options, and `undefined` or `null` to clear a field. Texts and options can
 * also be numbers.
 *
 * @param values Such as `{ name: "Mali", age: 42, agree: true }`
 */
export function fillForm(
  pdf: PdfDocument,
  values: Readonly<Record<string, FieldValue | number | null>>,
): void {
  // Before anything is filled in, so that nothing is if one of them is unknown
  const fields = Object.entries(values).flatMap(([name, value]) => {
    const field = getField(pdf, name) ?? unknownField(pdf, name);

    if (typeof value === "number" && !Number.isFinite(value)) {
      reportValue(pdf.context, `The field "${name}" cannot be ${value}`, ". It stays as it is");

      return [];
    }

    return [{ field, value: value ?? undefined }];
  });

  for (const { field, value } of fields) {
    setValue(field, value);
  }
}
