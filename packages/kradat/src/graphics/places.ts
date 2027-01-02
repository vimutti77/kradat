/**
 * Where something is now that Kradat found on a page before. Apps turn and crop pages after they have read them, and
 * then the same numbers mean another place: `redact()` would remove something else.
 */

import type { PdfPage } from "../document/page";
import type { Matrix } from "./matrix";

/** How a page was turned and cropped when somebody read it: from the shown page to its content */
export interface View {
  /** Weak, because apps keep the texts of many files, which would keep all of these files in memory */
  page: WeakRef<PdfPage>;
  matrix: Matrix;
}

/** By boxes and corners, because apps copy what these are in */
const views = new WeakMap<object, View>();
/** The last one of each page, which is the same for most of what is on it */
const latest = new WeakMap<PdfPage, View>();

const isSame = (a: Matrix, b: Matrix): boolean => {
  const numbers = b.toArray();

  return a.toArray().every((value, i) => value === numbers[i]);
};

/** How a page is turned and cropped now. */
export function viewOf(page: PdfPage): View {
  const { matrix } = page;
  const last = latest.get(page);

  if (last && isSame(last.matrix, matrix)) {
    return last;
  }

  const view = { page: new WeakRef(page), matrix };

  latest.set(page, view);

  return view;
}

/** Remember that these boxes and corners are places on a page that looks like that. Returns the first one. */
export function placedIn<T extends object>(view: View, place: T, ...others: object[]): T {
  views.set(place, view);

  for (const other of others) {
    views.set(other, view);
  }

  return place;
}

/**
 * From where a box or corners were on their page to where they are now. Undefined if that is the same place, or if these are
 * numbers of the caller.
 */
export function moveOf(
  place: unknown,
  page: PdfPage | undefined,
  now: Matrix | undefined,
): Matrix | undefined {
  const before = place instanceof Object ? views.get(place) : undefined;

  if (!before || !page || before.page.deref() !== page || !now?.inverse) {
    return undefined;
  }

  // Without a change, the numbers stay exactly as they are
  return isSame(before.matrix, now) ? undefined : before.matrix.andThen(now.inverse);
}
