/** What bookmarks and links lead to: a place, or a web address (ISO 32000-1, 12.3.2 and 12.6). */

import type { PdfPage } from "../document/page";
import { PdfError, type Reporter, reportValue, wordOf } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";
import { type Destination, FITS, readDestination, writeDestination } from "./destination";

/** What targets need to know of their document */
interface Context extends Reporter {
  objects: ObjectStore;
}

const NUMBERS = ["x", "y", "width", "height", "zoom"] as const;

/** A place in the same document, or a web address. */
export type LinkTarget = Destination | { url: string };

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
export const actionTo = (target: LinkTarget, context: Context): PdfDict =>
  new PdfDict(
    "url" in target
      ? { S: PdfName.of("URI"), URI: PdfString.ofText(plainUrl(target.url)) }
      : { S: PdfName.of("GoTo"), D: writePlace(target, context) },
  );

export function setTarget(dict: PdfDict, target: LinkTarget, context: Context): void {
  if ("url" in target) {
    dict.set("A", actionTo(target, context));
    dict.delete("Dest");
  } else {
    dict.set("Dest", writePlace(target, context));
    dict.delete("A");
  }
}

/** What cannot be is left out: no document with such numbers can be saved. */
function writePlace(place: Destination, context: Context): PdfValue[] {
  if (place.page.ref.document !== context.objects) {
    throw new PdfError("foreign-object", "The page that it leads to belongs to another document");
  }

  const usable = { ...place, fit: wordOf(FITS, place.fit, "fit of a place", context) };

  for (const name of NUMBERS) {
    const value = place[name];

    if (value !== undefined && !Number.isFinite(value)) {
      reportValue(context, `The ${name} of a place cannot be ${value}`, ". It is as without it");
      usable[name] = undefined;
    }
  }

  return writeDestination(usable);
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
