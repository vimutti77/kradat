/** What bookmarks and links lead to: a place, or a web address (ISO 32000-1, 12.3.2 and 12.6). */

import type { DocumentContext } from "../document/context";
import type { PdfPage } from "../document/page";
import type { PageList } from "../document/page-list";
import type { DrawingContext } from "../graphics/context";
import { targetOf } from "../graphics/values";
import { PdfError, reportValue, wordOf } from "../syntax/errors";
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
type Context = Pick<DrawingContext, "objects" | "report" | "warn">;

const NUMBERS = ["x", "y", "width", "height", "zoom"] as const;

/** A place in the same document, or a web address as `{ url }` */
export type LinkTarget = (Destination & { url?: undefined }) | { url: string; page?: undefined };

const actionOf = (dict: PdfDict, type: string): PdfDict | undefined => {
  const action = dict.dict("A");

  return action?.name("S") === type ? action : undefined;
};

export const urlOf = (dict: PdfDict): string | undefined => actionOf(dict, "URI")?.text("URI");

/** The place that a link, a button or a bookmark leads to, as the file has it. The page of it can be gone. */
export const placeIn = (dict: PdfDict, catalog: PdfDict): PdfArray | undefined =>
  findDestination(dict.raw("Dest") ?? actionOf(dict, "GoTo")?.raw("D"), catalog);

/** Where a link or a bookmark leads to. If a damaged file says both, viewers follow the address. */
export function targetIn(
  dict: PdfDict,
  { objects, list }: Pick<DocumentContext, "objects" | "list">,
): LinkTarget | undefined {
  const url = urlOf(dict);

  if (url !== undefined) {
    return { url };
  }

  const catalog = objects.trailer.dict("Root");
  const place = catalog && placeIn(dict, catalog);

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

  return usable.url !== undefined
    ? urlAction(usable.url)
    : new PdfDict({ S: PdfName.of("GoTo"), D: writePlace(usable, context) });
}

/**
 * Get what lets a link or a bookmark lead to a target. Undefined for what is no target.
 *
 * @param outcome What happens then, to tell it
 */
export function prepareTarget(
  target: LinkTarget,
  context: Context,
  outcome?: string,
): ((dict: PdfDict) => void) | undefined {
  const usable = usableTarget(target, context, outcome);

  if (!usable) {
    return undefined;
  }

  const { url } = usable;
  const action = url === undefined ? undefined : urlAction(url);
  const place = usable.url === undefined ? writePlace(usable, context) : undefined;

  return dict => {
    warnOfLostAction(dict, context);
    dict.set("A", action);
    dict.set("Dest", place);
  };
}

/** Let something lead to nowhere. */
export function removeTarget(dict: PdfDict, context: Context): void {
  warnOfLostAction(dict, context);
  dict.delete("A");
  dict.delete("Dest");
}

/** Whoever reads the target first, to put it back later, gets nothing for what only the file can say. */
function warnOfLostAction(dict: PdfDict, context: Context): void {
  const type = dict.dict("A")?.name("S");

  if (type !== undefined && type !== "URI" && type !== "GoTo") {
    const message = `The action "${type}" of a link or a bookmark cannot be a target. To restore this action later, keep a copy of its dictionary`;

    context.warn(new PdfError("unsupported", message), [message], ". Kradat removes the action");
  }
}

/** A target that is there. Undefined for others. */
function usableTarget(
  target: LinkTarget,
  context: Context,
  outcome = ". Kradat ignores it",
): LinkTarget | undefined {
  const usable = targetOf(target, context, outcome);

  if (!usable || usable.url !== undefined) {
    return usable;
  }

  const { page } = usable;

  if (page.ref.document !== context.objects) {
    throw new PdfError("foreign-object", "The page of the target belongs to another document");
  }

  if (page.isRemoved) {
    reportValue(context, "The page of the target was removed from the document", outcome);

    return undefined;
  }

  return usable;
}

/** What cannot be is left out: no document with such numbers can be saved. */
function writePlace(place: Destination, context: Context): PdfValue[] {
  const { page, zoom } = place;
  const fit = wordOf(FITS, place.fit, "fit of a target", context);
  const usable = { ...place, fit };

  for (const name of NUMBERS) {
    const value = place[name];

    if (value !== undefined && (!Number.isFinite(value) || (name === "zoom" && value <= 0))) {
      reportValue(context, `The ${name} of a target cannot be ${value}`, ". Kradat ignores it");
      usable[name] = undefined;
    }
  }

  if (fit !== undefined && zoom !== undefined) {
    reportValue(
      context,
      `A target cannot have both the fit "${fit}" and a zoom`,
      ". Viewers keep their current zoom",
    );
    usable.fit = undefined;
    usable.zoom = undefined;
  } else {
    checkTurned(usable, page.rotation, context);
  }

  return writeDestination(usable);
}

/** The numbers of these two count from the page as it is before viewers turn it (Table 151). */
function checkTurned({ fit, x, y }: Destination, rotation: number, context: Context): void {
  const isWide = fit === "FitH" || fit === "FitBH";
  const isTold = isWide ? y === undefined : (fit !== "FitV" && fit !== "FitBV") || x === undefined;

  if (rotation % 180 === 0 || isTold) {
    return;
  }

  const message = `On a page that is rotated by ${rotation} degrees, a target with the fit "${fit}" cannot have ${isWide ? "a y" : "an x"}`;

  context.warn(
    new PdfError("unsupported", message),
    [message],
    `. Viewers go to the ${isWide ? "top" : "left edge"} of the page`,
  );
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
