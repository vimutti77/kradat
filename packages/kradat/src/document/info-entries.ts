import { PdfError, reportValue, whatIs } from "../syntax/errors";
import { canSet, needKind } from "../syntax/options";
import type { PdfDocument } from "./document";
import { isOurNamespace, isOurPrefix, type PropertySet, type XmpValue } from "./xmp";

/** What the names of elements can be (https://www.w3.org/TR/xml-names/), without rare characters */
const XML_NAME = /^[\p{L}_][\p{L}\p{N}._-]*$/u;

/**
 * Get any entry of the information about a document, including those that a program made up. The
 * entries that all documents can have are in `pdf.info`.
 *
 * @param name The name of the entry, such as `Department`
 */
export const getInfoEntry = (pdf: PdfDocument, name: string): string | undefined =>
  pdf.info.get(name);

/** An entry of the information about a document */
export interface InfoEntry {
  /** The name of the entry in the file, such as `Department` */
  name: string;
  /** The text, or `null` to remove the entry */
  value: string | null;
}

/**
 * Set any entry of the information about a document. For the title and other common entries, use
 * `updateInfo()`.
 *
 * @example
 * k.setInfoEntry(pdf, { name: "Department", value: "Sales" });
 */
export function setInfoEntry(pdf: PdfDocument, entry: InfoEntry): void {
  const { name, value } = entry;

  needKind(name, "text", "name of an entry");

  if (value === null || canSet(value, "text", `value of "${name}"`, pdf.context)) {
    pdf.info.write({ [name]: value ?? undefined });
  }
}

/**
 * Get the XMP properties of a standard, by its namespace. For example, the properties of Factur-X
 * say what kind of invoice is attached. If a property has a text for each language, you get the
 * default one. Properties that are more than texts, such as the history of a file, are left out
 * with a warning.
 *
 * @param namespace Such as `urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#`
 */
export const getXmpProperties = (pdf: PdfDocument, namespace: string): Record<string, XmpValue> =>
  pdf.info.xmp?.getAll(namespace, name => {
    const message = `The property "${name}" of the metadata is more complex than a text or a list of texts`;

    pdf.context.warn(new PdfError("unsupported", message), [message], ". Kradat leaves it out");
  }) ?? {};

/**
 * Change some of the XMP properties of a standard. Properties that you leave out stay as they are,
 * and `null` removes one.
 *
 * @param properties The standard, and the new values
 * @example
 * k.updateXmpProperties(pdf, {
 *   namespace: "urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#",
 *   prefix: "fx",
 *   description: "Factur-X",
 *   values: { DocumentType: "INVOICE" },
 * });
 */
export function updateXmpProperties(pdf: PdfDocument, properties: PropertySet): void {
  const { namespace, prefix, description, values: given } = properties;

  needKind(namespace, "text", "namespace of properties");
  needKind(prefix, "text", "prefix of properties");
  needKind(description, "text", "description of properties");
  needKind(given, "object", "values of properties");

  const canBe = (name: string, value: unknown): boolean =>
    (Array.isArray(value) ? value : [value]).every(text =>
      canSet(text, "text", `value of "${name}"`, pdf.context),
    );
  // What is not given stays as it is, as in `fillForm()`. And so does what is wrong
  const values = Object.fromEntries(
    Object.entries(given).flatMap(([name, value]) =>
      value === null || (value !== undefined && canBe(name, value)) ? [[name, value] as const] : [],
    ),
  );

  const wrong = [prefix, ...Object.keys(values)].find(name => !XML_NAME.test(name));

  if (wrong !== undefined) {
    throw new PdfError("invalid-use", `XML does not allow this name: ${wrong}`);
  }

  if (namespace === "") {
    throw new PdfError("invalid-use", "The properties need a namespace");
  }

  if (isOurNamespace(namespace)) {
    throw new PdfError(
      "invalid-use",
      `The namespace ${namespace} is reserved for the standard properties of a file. Use updateInfo() or setTargetStandards() to change these`,
    );
  }

  if (isOurPrefix(prefix)) {
    throw new PdfError(
      "invalid-use",
      `The prefix ${prefix} is reserved for the standard properties of a file. Use another prefix for the namespace ${namespace}`,
    );
  }

  pdf.info.changeXmp(xmp => xmp.setAll({ namespace, prefix, description, values }));
}
