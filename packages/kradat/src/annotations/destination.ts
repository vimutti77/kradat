/** Places in a document that bookmarks and links lead to (ISO 32000-1, 12.3.2). */

import type { PdfPage } from "../document/page";
import { findInNameTree } from "../syntax/name-tree";
import { deref, PdfDict, PdfName, PdfString, type PdfValue } from "../syntax/values";

/** A place in the document. */
export interface Destination {
  /** The page to show */
  page: PdfPage;
  /**
   * What to show at the left edge, as a position on the page. Without it, viewers do not move to
   * the side
   */
  x?: number;
  /** What to show at the top. Defaults to the top of the page */
  y?: number;
  /** Show the whole page, or its whole width. Without it, `zoom` decides */
  fit?: "page" | "width";
  /** Such as 1.5 for 150%. Without it, viewers keep the zoom that they have */
  zoom?: number;
}

/** Destinations are arrays: the page, and how to show it (Table 151). */
export function writeDestination({ page, x, y, fit, zoom }: Destination): PdfValue[] {
  if (fit === "page") {
    return [page.ref, PdfName.of("Fit")];
  }

  const position = page.matrix.apply({ x: x ?? 0, y: y ?? 0 });
  // On a page that lies on its side, across is up in the file
  const upright = page.rotation % 180 === 0;
  const left = upright && x === undefined ? null : position.x;
  const top = !upright && x === undefined ? null : position.y;

  return fit === "width"
    ? [page.ref, PdfName.of("FitH"), top]
    : [page.ref, PdfName.of("XYZ"), left, top, zoom ?? null];
}

/** Read a destination: an array, a dictionary with one, or the name of one. */
export function readDestination(
  value: PdfValue | undefined,
  catalog: PdfDict,
  pages: readonly PdfPage[],
): Destination | undefined {
  let target = deref(value);

  if (target instanceof PdfString) {
    target = deref(findInNameTree(catalog.dict("Names")?.dict("Dests"), target));
  } else if (target instanceof PdfName) {
    // How it was done before PDF 1.2
    target = catalog.dict("Dests")?.get(target.text) ?? null;
  }

  if (target instanceof PdfDict) {
    target = target.get("D") ?? null;
  }

  if (!Array.isArray(target)) {
    return undefined;
  }

  const [first, kind, ...rest] = target;
  // Links to other files count the pages, and so do some that should not
  const page = typeof first === "number" ? pages[first] : pages.find(({ ref }) => ref === first);

  if (!page) {
    return undefined;
  }

  const numbers = rest.map(item => {
    const number = deref(item);

    return typeof number === "number" ? number : undefined;
  });
  const type = deref(kind);

  switch (type instanceof PdfName ? type.text : "") {
    case "XYZ":
      return {
        page,
        ...positionOn(page, numbers[0], numbers[1]),
        ...(numbers[2] && { zoom: numbers[2] }),
      };
    case "FitH":
    case "FitBH":
      return { page, ...positionOn(page, undefined, numbers[0]), fit: "width" };
    default:
      return { page, fit: "page" };
  }
}

/** The position on the page, as far as it is known. */
function positionOn(
  page: PdfPage,
  left: number | undefined,
  top: number | undefined,
): { x?: number; y?: number } {
  const position = page.matrix.inverse?.apply({ x: left ?? 0, y: top ?? 0 });
  const upright = page.rotation % 180 === 0;
  const [across, down] = upright ? [left, top] : [top, left];

  return {
    ...(position && across !== undefined && { x: position.x }),
    ...(position && down !== undefined && { y: position.y }),
  };
}
