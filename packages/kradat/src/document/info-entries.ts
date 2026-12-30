import { PdfError, reportValue, whatIs } from "../syntax/errors";
import { needKind } from "../syntax/options";
import type { PdfDocument } from "./document";
import { isKnownPrefix, type PropertySet } from "./xmp";

/** What the names of elements can be (https://www.w3.org/TR/xml-names/), without rare characters */
const XML_NAME = /^[\p{L}_][\p{L}\p{N}._-]*$/u;

/**
 * Get any entry of the information about a document, also one that a program made up. What all documents
 * can have is in `pdf.info`.
 *
 * @param name The name of the entry, such as `Department`
 */
export const getInfoEntry = (pdf: PdfDocument, name: string): string | undefined =>
  pdf.info.get(name);

/** An entry of the information about a document. */
export interface InfoEntry {
  /** What it is called in the file, such as `Department` */
  name: string;
  /** The text, or undefined to remove the entry */
  value: string | undefined;
}

/**
 * Set any entry of the information about a document.
 *
 * @example
 * k.setInfoEntry(pdf, { name: "Department", value: "Sales" });
 */
export function setInfoEntry(pdf: PdfDocument, entry: InfoEntry): void {
  const { name, value } = entry;

  needKind(name, "text", "name of an entry");

  pdf.info.set(name, value);
}

/** Give a document XMP metadata if it has none. Standards such as PDF/A ask for it. */
export function addXmp(pdf: PdfDocument): void {
  pdf.info.createXmp();
}

/**
 * Read the properties that a standard has for its files, by its namespace. For example, those of
 * Factur-X say what kind of invoice is attached.
 *
 * @param namespace Such as `urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#`
 */
export const readXmpProperties = (pdf: PdfDocument, namespace: string): Record<string, string> =>
  pdf.info.xmp?.getAll(namespace) ?? {};

/** Set some of the properties of a standard. Others that it has stay as they are. */
export function setXmpProperties(pdf: PdfDocument, properties: PropertySet): void {
  const { namespace, prefix, description, values } = properties;

  needKind(namespace, "text", "namespace of properties");
  needKind(prefix, "text", "prefix of properties");
  needKind(description, "text", "description of properties");
  needKind(values, "object", "values of properties");
  Object.entries(values).forEach(([name, value]) => needKind(value, "text", `value of "${name}"`));

  const wrong = [prefix, ...Object.keys(values)].find(name => !XML_NAME.test(name));

  if (wrong !== undefined) {
    throw new PdfError("invalid-use", `XML does not allow this name: ${wrong}`);
  }

  if (namespace === "" || isKnownPrefix(prefix)) {
    throw new PdfError(
      "invalid-use",
      namespace === ""
        ? "The properties need a namespace"
        : `The prefix ${prefix} belongs to the properties that every file can have`,
    );
  }

  pdf.info.changeXmp(xmp => xmp.setAll(properties));
}
