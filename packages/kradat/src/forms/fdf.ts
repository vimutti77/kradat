/** Parses what viewers send when somebody presses a button for that (ISO 32000-1, 12.7.7). */

import { plainBytes } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { ObjectReader } from "../syntax/objects";
import { findObjects } from "../syntax/recover";
import { deref, PdfDict, PdfRef, type PdfValue } from "../syntax/values";
import { textOf } from "./field";

/** Files can have fields that contain themselves */
const MAX_DEPTH = 32;

/** The content of an FDF file */
export interface FdfData {
  /**
   * The values, by the names of the fields, for `fillForm()`. All of them are strings, including
   * those of checkboxes. Fields without a value have `null`
   */
  readonly values: Readonly<Record<string, string | readonly string[] | null>>;
}

/**
 * Parse the values that a form sent as FDF. An FDF file can also contain comments, which are
 * ignored.
 *
 * @param file The bytes that the viewer sent, such as the body of the request
 * @example
 * k.fillForm(pdf, k.parseFdf(fdfFile).values);
 */
export function parseFdf(file: Uint8Array | ArrayBuffer): FdfData {
  const bytes = plainBytes(file);
  const known = new Map<number, PdfValue>();
  const document = { get: (num: number) => known.get(num) ?? null };
  const refTo = (num: number) => PdfRef.to(document, num);
  const { objects, trailers, catalogs } = findObjects(bytes, refTo);

  const reader = new ObjectReader(bytes, refTo);

  for (const [num, { pos }] of objects) {
    known.set(num, reader.read(pos)?.value ?? null);
  }

  const roots = [...trailers.map(trailer => trailer.get("Root")), ...catalogs.map(deref)];
  const [data] = roots.flatMap(root => (root instanceof PdfDict && root.dict("FDF")) || []);

  if (!data) {
    throw new PdfError("invalid-file", "This is not FDF, or it is too damaged to read");
  }

  const values = new Map<string, string | string[] | null>();
  const seen = new Set<PdfDict>();

  const visit = (fields: readonly PdfValue[], above: string, depth: number): void => {
    for (const item of fields) {
      const field = deref(item);

      if (!(field instanceof PdfDict) || seen.has(field) || depth > MAX_DEPTH) {
        continue;
      }

      seen.add(field);

      const name = [above, field.text("T") ?? ""].filter(Boolean).join(".");
      const kids = field.array("Kids");
      const value = field.get("V");

      // With others below it, it can be only a part of their names
      if (name && (!kids || value !== undefined)) {
        values.set(
          name,
          Array.isArray(value)
            ? value.map(textOf).filter(text => text !== undefined)
            : (textOf(value) ?? null),
        );
      }

      visit(kids ?? [], name, depth + 1);
    }
  };

  visit(data.array("Fields") ?? [], "", 0);

  return { values: Object.fromEntries(values) };
}
