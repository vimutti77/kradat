/** What buttons do when somebody presses them (ISO 32000-1, 12.6.4 and 12.7.5). */

import { actionTo, type LinkTarget, plainUrl } from "../annotations/target";
import type { DocumentContext } from "../document/context";
import { reportValue, wordOf, type Words } from "../syntax/errors";
import { PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";

/**
 * - `FDF`: the names and the values in a format for PDF forms, which `parseFdf()` reads
 * - `XFDF`: the same as XML
 * - `HTML`: the format that forms on web pages use
 * - `PDF`: the whole document
 */
export type SubmitFormat = "FDF" | "XFDF" | "HTML" | "PDF";

/** Send the form. Nothing is sent if a `required` field is empty. */
export interface SubmitFormAction {
  /** The name of this action in the PDF standard */
  type: "SubmitForm";
  /** The web address that gets the values, with a POST request */
  url: string;
  /** Defaults to `"FDF"`. Chrome and Edge send that in any case */
  format?: SubmitFormat;
  /** The names of the fields to send. Defaults to all of them */
  fields?: readonly string[];
}

/** Reset fields to the value that they had when they were added, or make them empty */
export interface ResetFormAction {
  /** The name of this action in the PDF standard */
  type: "ResetForm";
  /** The names of the fields. Defaults to all of them */
  fields?: readonly string[];
}

/** Open the print dialog of the viewer */
export interface PrintAction {
  /** This name is not in the PDF standard, but common viewers know it */
  type: "Print";
}

/**
 * What happens when people click a button. It can also open a web page or a place in the document,
 * as links do.
 */
export type ButtonAction = LinkTarget | SubmitFormAction | ResetFormAction | PrintAction;

/** Bits of `/Flags` for sending (Table 237) */
const WITHOUT_VALUE = 1 << 1;
const WITHOUT_PATH = 1 << 11;
const FORMATS: Words<SubmitFormat> & Readonly<Record<SubmitFormat, number>> = {
  // Where the file is on the computer of somebody is not for others
  FDF: WITHOUT_VALUE | WITHOUT_PATH,
  XFDF: WITHOUT_VALUE | (1 << 5),
  HTML: WITHOUT_VALUE | (1 << 2),
  PDF: 1 << 8,
};

const TYPES: Words<Extract<ButtonAction, { type: string }>["type"]> = {
  SubmitForm: true,
  ResetForm: true,
  Print: true,
};

/** With names and not references: Chrome knows only these */
const namesOf = (fields: readonly string[] | undefined): PdfValue | undefined =>
  fields?.map(name => PdfString.ofText(name));

const areNames = (fields: readonly string[] = []): boolean =>
  Array.isArray(fields) && fields.every(name => typeof name === "string");

const newAction = (type: string, entries: Record<string, PdfValue | undefined>): PdfDict =>
  new PdfDict({ S: PdfName.of(type), ...entries });

/** An action for the file. Undefined for one that nobody knows, or that leads to no place. */
export function writeAction(
  action: ButtonAction,
  context: DocumentContext,
  outcome = ". Nothing happens when somebody presses the button",
): PdfDict | undefined {
  if (typeof action !== "object" || action === null) {
    reportValue(
      context,
      'The action of a button has to be an object, such as { url: "https://…" }',
      outcome,
    );

    return undefined;
  }

  if (!("type" in action)) {
    return actionTo(action, context, outcome);
  }

  // Without its type, an address to send a form to would look like a link
  if (action.type === undefined) {
    reportValue(context, "The type of an action cannot be undefined", outcome);

    return undefined;
  }

  if (!wordOf(TYPES, action.type, "type of an action", context, outcome)) {
    return undefined;
  }

  if (action.type === "Print") {
    // Table 211 has other names, and allows viewers to know more. The common ones know this
    return newAction("Named", { N: PdfName.of("Print") });
  }

  // Without names it is for all fields, and so would send or empty more than somebody wanted
  if (!areNames(action.fields)) {
    reportValue(context, `The fields of "${action.type}" have to be a list of names`, outcome);

    return undefined;
  }

  if (action.type === "ResetForm") {
    return newAction("ResetForm", { Fields: namesOf(action.fields) });
  }

  const { url, fields } = action;

  if (typeof url !== "string" || url === "") {
    reportValue(context, 'The url of "SubmitForm" has to be a text, such as "https://…"', outcome);

    return undefined;
  }

  const format =
    wordOf(FORMATS, action.format, "format of a form", context, ". Kradat uses FDF instead") ??
    "FDF";

  return newAction("SubmitForm", {
    F: new PdfDict({ FS: PdfName.of("URL"), F: PdfString.ofText(plainUrl(url)) }),
    Fields: namesOf(fields),
    Flags: FORMATS[format],
    // From PDF 2.0. Otherwise the letters depend on the computer
    CharSet: format === "HTML" ? PdfString.ofText("utf-8") : undefined,
  });
}
