/** What buttons do when somebody presses them (ISO 32000-1, 12.6.4 and 12.7.5). */

import { actionTo, checkTarget, type LinkTarget, plainUrl } from "../annotations/target";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";

/**
 * - `fdf`: the names and the values in a format of PDF, which `readFdf()` reads
 * - `xfdf`: the same as XML
 * - `urlencoded`: as web pages send their forms
 * - `pdf`: the whole document
 */
export type SendFormat = "fdf" | "xfdf" | "urlencoded" | "pdf";

/** Send what is filled in, if nothing is missing that is `required`. */
export interface SendAction {
  /** The web address that gets it, with the method POST */
  sendTo: string;
  /** Defaults to `fdf`. Chrome and Edge send that in any case */
  format?: SendFormat;
  /** The names of the fields to send. Defaults to all of them */
  fields?: readonly string[];
}

/** Give fields the value again that they had when they were added, or none. */
export interface ResetAction {
  /** The names of the fields */
  reset: readonly string[];
}

/** `reset` is for all fields. */
export type ButtonAction = LinkTarget | SendAction | ResetAction | "reset" | "print";

/** Bits of `/Flags` for sending (Table 237) */
const WITHOUT_VALUE = 1 << 1;
const WITHOUT_PATH = 1 << 11;
const FORMATS: Record<SendFormat, number> = {
  // Where the file is on the computer of somebody is not for others
  fdf: WITHOUT_VALUE | WITHOUT_PATH,
  xfdf: WITHOUT_VALUE | (1 << 5),
  urlencoded: WITHOUT_VALUE | (1 << 2),
  pdf: 1 << 8,
};

/** With names and not references: Chrome knows only these */
const namesOf = (fields: readonly string[] | undefined): PdfValue | undefined =>
  fields?.map(name => PdfString.ofText(name));

const newAction = (type: string, entries: Record<string, PdfValue | undefined>): PdfDict =>
  new PdfDict({ S: PdfName.of(type), ...entries });

export function writeAction(action: ButtonAction, objects: ObjectStore): PdfDict {
  if (action === "print") {
    // Not in the standard, but all common viewers know it
    return newAction("Named", { N: PdfName.of("Print") });
  }

  if (action === "reset") {
    return newAction("ResetForm", {});
  }

  if ("reset" in action) {
    return newAction("ResetForm", { Fields: namesOf(action.reset) });
  }

  if ("sendTo" in action) {
    const { sendTo, format = "fdf", fields } = action;

    return newAction("SubmitForm", {
      F: new PdfDict({ FS: PdfName.of("URL"), F: PdfString.ofText(plainUrl(sendTo)) }),
      Fields: namesOf(fields),
      Flags: FORMATS[format],
      // From PDF 2.0. Otherwise the letters depend on the computer
      CharSet: format === "urlencoded" ? PdfString.ofText("utf-8") : undefined,
    });
  }

  checkTarget(action, objects);

  return actionTo(action);
}
