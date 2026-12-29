/** What buttons do when somebody presses them (ISO 32000-1, 12.6.4 and 12.7.5). */

import type { Destination } from "../annotations/destination";
import { actionTo, checkTarget, plainUrl } from "../annotations/target";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";

/**
 * - `FDF`: the names and the values in a format of PDF, which `readFdf()` reads
 * - `XFDF`: the same as XML
 * - `HTML`: as web pages send their forms
 * - `PDF`: the whole document
 */
export type SubmitFormat = "FDF" | "XFDF" | "HTML" | "PDF";

/** Send what is filled in, if nothing is missing that is `required`. */
export interface SubmitFormAction {
  /** The web address that gets it, with the method POST */
  SubmitForm: string;
  /** Defaults to `"FDF"`. Chrome and Edge send that in any case */
  format?: SubmitFormat;
  /** The names of the fields to send. Defaults to all of them */
  fields?: readonly string[];
}

/** Give fields the value again that they had when they were added, or none. */
export interface ResetFormAction {
  /** The names of the fields */
  ResetForm: readonly string[];
}

/** Open a web page. */
export interface UriAction {
  /** The web address */
  URI: string;
}

/** Go to a place in the document. */
export interface GoToAction {
  /** The page, and where on it */
  GoTo: Destination;
}

/**
 * What a button does, with the names of the PDF standard (ISO 32000-1, table 198). `"ResetForm"`
 * alone is for all fields. With `"Print"`, the viewer asks how to print the document. That name is
 * not in the standard, but common viewers know it.
 */
export type ButtonAction =
  SubmitFormAction | ResetFormAction | UriAction | GoToAction | "ResetForm" | "Print";

/** Bits of `/Flags` for sending (Table 237) */
const WITHOUT_VALUE = 1 << 1;
const WITHOUT_PATH = 1 << 11;
const FORMATS: Record<SubmitFormat, number> = {
  // Where the file is on the computer of somebody is not for others
  FDF: WITHOUT_VALUE | WITHOUT_PATH,
  XFDF: WITHOUT_VALUE | (1 << 5),
  HTML: WITHOUT_VALUE | (1 << 2),
  PDF: 1 << 8,
};

/** With names and not references: Chrome knows only these */
const namesOf = (fields: readonly string[] | undefined): PdfValue | undefined =>
  fields?.map(name => PdfString.ofText(name));

const newAction = (type: string, entries: Record<string, PdfValue | undefined>): PdfDict =>
  new PdfDict({ S: PdfName.of(type), ...entries });

export function writeAction(action: ButtonAction, objects: ObjectStore): PdfDict {
  if (action === "Print") {
    // Table 211 has other names, and allows viewers to know more. The common ones know this
    return newAction("Named", { N: PdfName.of("Print") });
  }

  if (action === "ResetForm") {
    return newAction("ResetForm", {});
  }

  if ("ResetForm" in action) {
    return newAction("ResetForm", { Fields: namesOf(action.ResetForm) });
  }

  if ("SubmitForm" in action) {
    const { SubmitForm: url, format = "FDF", fields } = action;

    return newAction("SubmitForm", {
      F: new PdfDict({ FS: PdfName.of("URL"), F: PdfString.ofText(plainUrl(url)) }),
      Fields: namesOf(fields),
      Flags: FORMATS[format],
      // From PDF 2.0. Otherwise the letters depend on the computer
      CharSet: format === "HTML" ? PdfString.ofText("utf-8") : undefined,
    });
  }

  const target = "URI" in action ? { url: action.URI } : action.GoTo;

  checkTarget(target, objects);

  return actionTo(target);
}
