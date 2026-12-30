/** What all annotations need that are added to a page (ISO 32000-1, 12.5.2). */

import type { PdfPage } from "../document/page";
import { findNoPlace, PlaceError } from "../graphics/content";
import { type Box, boxToArray, type Point } from "../graphics/matrix";
import type { PdfStamp } from "../graphics/stamp";
import type { PdfTag } from "../graphics/tags";
import { opacityOf } from "../graphics/values";
import { PdfError } from "../syntax/errors";
import { type DictEntries, PdfDict, PdfName, PdfString } from "../syntax/values";
import type { Area, Quad } from "../text/page-text";
import type { PdfAnnotation } from "./annotation";
import { newAppearance, PRINT } from "./appearance";

/** What all comments have in common. */
export interface AnnotationOptions {
  /** The text that viewers show for it */
  contents?: string;
  /** Who wrote it */
  author?: string;
  /** From 0 for invisible to 1. Defaults to 1 */
  opacity?: number;
  /** The tag to put it in, for screen readers. Only documents with tags have that */
  tag?: PdfTag;
}

type Kind<T extends PdfAnnotation> = new (page: PdfPage, dict: PdfDict) => T;

/**
 * Make an annotation, and put it on the page. If something is wrong with its place or the page, and that is no
 * reason to stop, it is not there.
 *
 * @param complete Gives it what it has besides. Not called for one without a place
 */
export function addAnnotation<T extends PdfAnnotation>(
  page: PdfPage,
  Kind: Kind<T>,
  type: string,
  place: Box | PdfError,
  tag: PdfTag | undefined,
  complete: (annotation: T, box: Box) => void,
  after?: PdfDict,
): T {
  const { context } = page;
  const dict = new PdfDict({ Type: PdfName.of("Annot"), Subtype: PdfName.of(type) });
  const annotation = new Kind(page, dict);
  const box = page.isRemoved
    ? new PdfError(
        "invalid-use",
        "The page is not in the document anymore, so nothing can be on it",
      )
    : place instanceof PdfError
      ? place
      : checkPlace(place);

  if (box instanceof PdfError) {
    context.report(box, [box.message], ". It is not added to the page");

    return annotation;
  }

  if (tag) {
    context.tags?.checkAnnotation(tag);
  }

  assign(dict, { Rect: boxToArray(page.matrix.applyToBox(box)), P: page.ref, F: PRINT });
  complete(annotation, box);
  context.tags?.addAnnotation(dict, page, tag, after);
  page.dict.set("Annots", [
    ...(page.dict.array("Annots") ?? []),
    context.objects.refOf(dict) ?? context.objects.add(dict),
  ]);
  page.known.set(dict, annotation);

  return annotation;
}

/** Add a comment, and draw it for viewers that do not know what it looks like. */
export function addComment<T extends PdfAnnotation>(
  page: PdfPage,
  Kind: Kind<T>,
  type: string,
  place: Box | PdfError,
  options: AnnotationOptions,
  entries: () => DictEntries,
  draw: (look: PdfStamp, comment: { annotation: T; box: Box; opacity?: number }) => void,
): T {
  const { context, matrix } = page;

  return addAnnotation(page, Kind, type, place, options.tag, (annotation, box) => {
    const opacity = opacityOf(options.opacity, context);
    const look = newAppearance(context, box, matrix);

    assign(annotation.dict, {
      ...commentEntries({ ...options, opacity }),
      ...entries(),
      AP: new PdfDict({ N: look.ref }),
    });
    draw(look, { annotation, box, opacity });
  });
}

/** The entries of comments (Table 170) */
export function commentEntries({ contents, author, opacity }: AnnotationOptions): DictEntries {
  const now = PdfString.ofDate(new Date());

  return {
    Contents: contents === undefined ? undefined : PdfString.ofText(contents),
    T: author === undefined ? undefined : PdfString.ofText(author),
    CA: opacity,
    CreationDate: now,
    M: now,
  };
}

export function assign(dict: PdfDict, entries: DictEntries): void {
  for (const [key, value] of Object.entries(entries)) {
    dict.set(key, value);
  }
}

/** Points as PDF files have them */
export const numbersOf = ({ matrix }: PdfPage, points: readonly Point[]): number[] =>
  points.flatMap(point => {
    const { x, y } = matrix.apply(point);

    return [x, y];
  });

/** In the order that programs expect, see `PdfTextMarkup` */
export const quadPoints = (page: PdfPage, quads: readonly Quad[]): number[] =>
  quads.flatMap(([topLeft, topRight, bottomRight, bottomLeft]) =>
    numbersOf(page, [topLeft, topRight, bottomLeft, bottomRight]),
  );

/** Make sure that an area is not from another page, such as what `findText()` has found there. */
export function checkArea(page: PdfPage, area: Area): void {
  const { page: own = page }: { page?: PdfPage } = Object(area);

  if (own !== page) {
    throw new PdfError("foreign-object", "The area is on another page");
  }
}

/** Gives the box again if it is one that a file can have. */
function checkPlace(box: Box): Box | PdfError {
  const noPlace = findNoPlace([box.x, box.y, box.width, box.height]);

  return noPlace === undefined ? box : new PlaceError(noPlace);
}
