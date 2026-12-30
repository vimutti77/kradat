/** What bookmarks and links lead to: a place, or a web address (ISO 32000-1, 12.3.2 and 12.6). */

import type { PdfPage } from "../document/page";
import type { PageList } from "../document/page-list";
import { targetOf } from "../graphics/values";
import { PdfError, type Reporter, reportValue, wordOf } from "../syntax/errors";
import type { ObjectStore } from "../syntax/store";
import { type PdfArray, PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";
import {
  type Destination,
  findDestination,
  FITS,
  pageOf,
  readDestination,
  writeDestination,
} from "./destination";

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

const placeIn = (dict: PdfDict, catalog: PdfDict): PdfArray | undefined =>
  findDestination(dict.raw("Dest") ?? actionOf(dict, "GoTo")?.raw("D"), catalog);

export function destinationOf(
  dict: PdfDict,
  catalog: PdfDict,
  list: PageList,
): Destination | undefined {
  const place = placeIn(dict, catalog);

  return place && readDestination(place, list);
}

/** Only the page that something leads to. That is less work than to find out what of it is shown. */
export function pageLedTo(dict: PdfDict, catalog: PdfDict, list: PageList): PdfPage | undefined {
  const place = placeIn(dict, catalog);

  return place && pageOf(place, list);
}

const urlAction = (url: string): PdfDict =>
  new PdfDict({ S: PdfName.of("URI"), URI: PdfString.ofText(plainUrl(url)) });

/** What leads to a target when somebody clicks on something. Undefined for what is no target. */
export function actionTo(
  target: LinkTarget,
  context: Context,
  outcome?: string,
): PdfDict | undefined {
  const usable = usableTarget(target, context, outcome);

  if (!usable) {
    return undefined;
  }

  return "url" in usable
    ? urlAction(usable.url)
    : new PdfDict({ S: PdfName.of("GoTo"), D: writePlace(usable, context) });
}

/** Let a link or a bookmark lead to a target. It stays as it is with what is no target. */
export function setTarget(dict: PdfDict, target: LinkTarget, context: Context): void {
  const usable = usableTarget(target, context);

  if (!usable) {
    return;
  }

  if ("url" in usable) {
    dict.set("A", urlAction(usable.url));
    dict.delete("Dest");
  } else {
    dict.set("Dest", writePlace(usable, context));
    dict.delete("A");
  }
}

/** A target that is there. Undefined for others. */
function usableTarget(
  target: LinkTarget,
  context: Context,
  outcome = ". It is as without it",
): LinkTarget | undefined {
  const usable = targetOf(target, context, outcome);

  if (!usable || "url" in usable) {
    return usable;
  }

  const { page } = usable;

  if (page.ref.document !== context.objects) {
    throw new PdfError("foreign-object", "The page that it leads to belongs to another document");
  }

  if (page.isRemoved) {
    reportValue(context, "The page that it leads to is not in the document anymore", outcome);

    return undefined;
  }

  return usable;
}

/** What cannot be is left out: no document with such numbers can be saved. */
function writePlace(place: Destination, context: Context): PdfValue[] {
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
