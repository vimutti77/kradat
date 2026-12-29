/** What bookmarks and links lead to: a place, or a web address (ISO 32000-1, 12.3.2 and 12.6). */

import type { PdfPage } from "../document/page";
import { PdfError } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, PdfString } from "../syntax/values";
import { type Destination, readDestination, writeDestination } from "./destination";

/** Open a web page. */
export interface UriAction {
  /** The web address */
  URI: string;
}

/** A place in the same document, or a web address. */
export type LinkTarget = Destination | UriAction;

const actionOf = (dict: PdfDict, type: string): PdfDict | undefined => {
  const action = dict.dict("A");

  return action?.name("S") === type ? action : undefined;
};

export const urlOf = (dict: PdfDict): string | undefined => actionOf(dict, "URI")?.text("URI");

export const destinationOf = (
  dict: PdfDict,
  catalog: PdfDict,
  pages: readonly PdfPage[],
): Destination | undefined =>
  readDestination(dict.raw("Dest") ?? actionOf(dict, "GoTo")?.raw("D"), catalog, pages);

/** What leads to a target when somebody clicks on something. */
export const actionTo = (target: LinkTarget): PdfDict =>
  new PdfDict(
    "URI" in target
      ? { S: PdfName.of("URI"), URI: PdfString.ofText(plainUrl(target.URI)) }
      : { S: PdfName.of("GoTo"), D: writeDestination(target) },
  );

export function checkTarget(target: LinkTarget, objects: ObjectStore): void {
  if ("page" in target && target.page.ref.document !== objects) {
    throw new PdfError("foreign-object", "The page that it leads to belongs to another document");
  }
}

export function setTarget(dict: PdfDict, target: LinkTarget, objects: ObjectStore): void {
  checkTarget(target, objects);

  if ("URI" in target) {
    dict.set("A", actionTo(target));
    dict.delete("Dest");
  } else {
    dict.set("Dest", writeDestination(target));
    dict.delete("A");
  }
}

/** Addresses in PDF files have to be in ASCII (12.6.4.7). */
export function plainUrl(url: string): string {
  if (/^[\x21-\x7e]*$/.test(url)) {
    return url;
  }

  try {
    // Domain names have a way of their own to write other letters
    return new URL(url).href;
  } catch {
    return url
      .replace(/\p{Surrogate}/gu, "\ufffd") // Halves of letters, which would be an error
      .replace(/[^\x21-\x7e]+/g, part => encodeURIComponent(part));
  }
}
