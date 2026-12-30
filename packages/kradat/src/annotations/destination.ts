/** Places in a document that bookmarks and links lead to (ISO 32000-1, 12.3.2). */

import type { PdfPage } from "../document/page";
import type { PageList } from "../document/page-list";
import { boxFromArray } from "../graphics/matrix";
import type { Words } from "../syntax/errors";
import { findInNameTree } from "../syntax/name-tree";
import {
  deref,
  type PdfArray,
  PdfDict,
  PdfName,
  PdfRef,
  PdfString,
  type PdfValue,
} from "../syntax/values";

/**
 * The part of a page that fits into the window (Table 151):
 *
 * - `Fit`: the whole page
 * - `FitH`: its width, with `y` at the top
 * - `FitV`: its height, with `x` at the left edge
 * - `FitR`: the area of `x`, `y`, `width` and `height`
 * - `FitB`, `FitBH`, `FitBV`: like the first three, but without the empty margins of the page
 *
 * PDF files have a limit here: for a page that is rotated by 90 or 270 degrees, they can only store
 * its `x` with `FitH`, and its `y` with `FitV`.
 */
export type DestinationFit = "Fit" | "FitH" | "FitV" | "FitR" | "FitB" | "FitBH" | "FitBV";

export const FITS: Words<DestinationFit> = {
  Fit: true,
  FitH: true,
  FitV: true,
  FitR: true,
  FitB: true,
  FitBH: true,
  FitBV: true,
};

/** A place in the document */
export interface Destination {
  /** The page to show */
  page: PdfPage;
  /**
   * The position on the page to show at the left edge. Without it, viewers do not scroll sideways
   */
  x?: number;
  /** The position on the page to show at the top. Defaults to the top of the page */
  y?: number;
  /** Only for `FitR`. Defaults to the space to the right of `x` */
  width?: number;
  /** Only for `FitR`. Defaults to the space below `y` */
  height?: number;
  /**
   * Fit the page, or a part of it, into the window. You cannot combine this with `zoom`. Without
   * both, viewers keep the current zoom
   */
  fit?: DestinationFit;
  /** The zoom, such as 1.5 for 150%. Without it, viewers keep the current zoom */
  zoom?: number;
}

/** Destinations are arrays: the page, and how to show it (Table 151). */
export function writeDestination(destination: Destination): PdfValue[] {
  const { page, x, y, fit, zoom } = destination;
  const write = (name: string, ...values: PdfValue[]) => [page.ref, PdfName.of(name), ...values];
  const position = page.matrix.apply({ x: x ?? 0, y: y ?? 0 });
  // On a page that lies on its side, across is up in the file
  const upright = page.rotation % 180 === 0;
  const left = upright && x === undefined ? null : position.x;
  const top = !upright && x === undefined ? null : position.y;

  switch (fit) {
    case "Fit":
    case "FitB":
      return write(fit);
    case "FitH":
    case "FitBH":
      return write(fit, top);
    case "FitV":
    case "FitBV":
      return write(fit, left);
    case "FitR": {
      const [across, down] = [x ?? 0, y ?? 0];
      const { width = page.width - across, height = page.height - down } = destination;
      const area = page.matrix.applyToBox({ x: across, y: down, width, height });

      return write(fit, area.x, area.y, area.x + area.width, area.y + area.height);
    }
    default:
      return write("XYZ", left, top, zoom ?? null);
  }
}

/** Find a destination: an array, a dictionary with one, or the name of one. */
export function findDestination(
  value: PdfValue | undefined,
  catalog: PdfDict,
): PdfArray | undefined {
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

  return Array.isArray(target) ? target : undefined;
}

/** The page of a destination. */
export function pageOf([first]: PdfArray, list: PageList): PdfPage | undefined {
  // Links to other files count the pages, and so do some that should not
  const ref = typeof first === "number" ? list.numbered(first)?.ref : first;

  return ref instanceof PdfRef ? list.withRef(ref) : undefined;
}

export function readDestination(target: PdfArray, list: PageList): Destination | undefined {
  const page = pageOf(target, list);

  if (!page) {
    return undefined;
  }

  const [, kind, ...rest] = target;
  const numbers = rest.map(item => {
    const number = deref(item);

    return typeof number === "number" ? number : undefined;
  });
  const type = deref(kind);
  const fit = type instanceof PdfName ? type.text : "";

  switch (fit) {
    case "XYZ":
      return {
        page,
        ...positionOn(page, numbers[0], numbers[1]),
        ...(numbers[2] && { zoom: numbers[2] }),
      };
    case "FitH":
    case "FitBH":
      return { page, ...positionOn(page, undefined, numbers[0]), fit };
    case "FitV":
    case "FitBV":
      return { page, ...positionOn(page, numbers[0], undefined), fit };
    case "FitR": {
      const corners = numbers.filter(number => number !== undefined);
      const area = boxFromArray(corners);
      const box = area && page.matrix.inverse?.applyToBox(area);

      return box ? { page, ...box, fit } : { page, fit: "Fit" };
    }
    case "FitB":
      return { page, fit };
    default:
      return { page, fit: "Fit" };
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
