import { type Box, boxToArray, toBox } from "../graphics/matrix";
import { type Reporter, reportValue } from "../syntax/errors";
import { type ChangeKind, changesOf } from "../syntax/options";
import { isRotation, type PdfPage, type Rotation } from "./page";

/**
 * What to change of a page. What you leave out stays as it is.
 *
 * The boxes use the coordinates of PDF files: they count from the bottom left corner, with `y` going up.
 */
export interface PageChanges {
  /** How far viewers turn it, clockwise: 0, 90, 180 or 270 degrees */
  rotation?: Rotation | undefined;
  /** The sheet that the page is printed on */
  mediaBox?: Box | undefined;
  /** The part that viewers show. With `null`, that is all of the `mediaBox` */
  cropBox?: Box | null | undefined;
  /** What to print, with a margin for cutting. With `null`, that is the `cropBox` */
  bleedBox?: Box | null | undefined;
  /** The size after cutting. With `null`, that is the `cropBox` */
  trimBox?: Box | null | undefined;
  /** The part with content that matters. With `null`, that is the `cropBox` */
  artBox?: Box | null | undefined;
}

const AS_BEFORE = ". It stays as it was";

const KINDS: { readonly [name in keyof PageChanges]-?: ChangeKind } = {
  ...{ rotation: "any", mediaBox: "any", cropBox: "any or nothing" },
  ...{ bleedBox: "any or nothing", trimBox: "any or nothing", artBox: "any or nothing" },
};

/** What they are called in files (Table 30) */
const BOXES = {
  ...{ mediaBox: "MediaBox", cropBox: "CropBox", bleedBox: "BleedBox" },
  ...{ trimBox: "TrimBox", artBox: "ArtBox" },
} as const;

/**
 * Change how a page is turned, and which part of it viewers show. What you leave out stays as it is, and `null` takes
 * a box away.
 *
 * @example
 * k.updatePage(pdf.pages[0], { rotation: 90 });
 */
export function updatePage(page: PdfPage, changes: PageChanges): void {
  const { context, dict } = page;
  const { rotation, ...boxes } = changesOf(changes, KINDS, "a page", context);
  const steps: Array<() => void> = [];

  // Everything that can be wrong comes first, so that nothing changes then
  if (rotation !== undefined && isRotation(rotation, context, AS_BEFORE)) {
    steps.push(() => dict.set("Rotate", rotation));
  }

  for (const name of ["mediaBox", "cropBox", "bleedBox", "trimBox", "artBox"] as const) {
    const box = boxes[name];

    if (box === null) {
      steps.push(() => removeBox(page, BOXES[name]));
    } else if (box && canBe(box, name, context)) {
      steps.push(() => dict.set(BOXES[name], boxToArray(box)));
    }
  }

  if (steps.length > 0) {
    page.checkThere();
    steps.forEach(step => step());
  }
}

/** Without it, the page can still have one from above, which counts for several pages (7.7.3.4). */
function removeBox({ dict, entry, mediaBox }: PdfPage, key: string): void {
  dict.set(key, entry.inherited.has(key) ? boxToArray(mediaBox) : undefined);
}

/** No document can be saved with numbers that are none. */
function canBe(box: Box, name: string, reporter: Reporter): boolean {
  const { x, y, width, height } = toBox(box);
  const isRight = [x, y, width, height].every(value => Number.isFinite(value));

  if (!isRight) {
    reportValue(
      reporter,
      `The ${name} of a page cannot be ${width} × ${height} at ${x}, ${y}`,
      AS_BEFORE,
    );
  }

  return isRight;
}
