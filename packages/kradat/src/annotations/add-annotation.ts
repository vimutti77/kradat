/** What all annotations need that are added to a page (ISO 32000-1, 12.5.2). */

import type { PdfPage } from "../document/page";
import { findNoPlace, PlaceError } from "../graphics/content";
import { type Box, boxToArray, type Point } from "../graphics/matrix";
import type { PdfStamp } from "../graphics/stamp";
import type { PdfTag } from "../graphics/tags";
import { opacityOf } from "../graphics/values";
import { PdfError } from "../syntax/errors";
import { type DictEntries, PdfDict, PdfName, PdfString } from "../syntax/values";
import type { Quad } from "../text/page-text";
import type { AnyAnnotation, PdfAnnotation } from "./annotation";
import { newAppearance, PRINT } from "./appearance";

/** The options that all comments have */
export interface AnnotationOptions {
  /** The text that viewers show for the comment. Without it, there is none */
  contents?: string;
  /** The author of the comment. Without it, there is no name */
  author?: string;
  /** The opacity, from 0 for invisible to 1 for solid. Defaults to 1 */
  opacity?: number;
  /**
   * The tag that the comment belongs to, for screen readers. Only documents with tags have this
   * option. Without it, screen readers read the comment after everything that is already in
   * `pdf.tags`
   */
  tag?: PdfTag;
}

type Kind<A extends PdfAnnotation> = new (page: PdfPage, dict: PdfDict) => A;

/**
 * Make an annotation, and put it on the page. If something is wrong with its place or the page, and that is no
 * reason to stop, it is not there.
 *
 * @param complete Gives it what it has besides. Not called for one without a place
 */
export function addAnnotation<A extends PdfAnnotation>(
  page: PdfPage,
  Kind: Kind<A>,
  type: A["type"],
  place: Box | PdfError,
  tag: PdfTag | undefined,
  complete: (annotation: A, box: Box) => void,
  after?: PdfDict,
): A {
  const { context } = page;
  const dict = new PdfDict({ Type: PdfName.of("Annot"), Subtype: PdfName.of(type) });
  const annotation = new Kind(page, dict);
  const box = page.isRemoved
    ? new PdfError(
        "invalid-use",
        "The page was removed from the document, so nothing can be added to it",
      )
    : place instanceof PdfError
      ? place
      : checkPlace(place);

  if (box instanceof PdfError) {
    context.report(box, [box.message], ". Kradat leaves it out");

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
  page.known.set(dict, annotation as AnyAnnotation);

  return annotation;
}

/** Add a comment, and draw it for viewers that do not know what it looks like. */
export function addComment<A extends PdfAnnotation>(
  page: PdfPage,
  Kind: Kind<A>,
  type: A["type"],
  place: Box | PdfError,
  options: AnnotationOptions,
  entries: () => DictEntries,
  draw: (look: PdfStamp, comment: { annotation: A; box: Box; opacity?: number }) => void,
): A {
  const { context, matrix } = page;
  // One by one, because another annotation can be these, and a copy with "..." would lose them
  const { author, contents } = options;

  return addAnnotation(page, Kind, type, place, options.tag, (annotation, box) => {
    const opacity = opacityOf(options.opacity, context);
    const look = newAppearance(context, box, matrix);

    assign(annotation.dict, {
      ...commentEntries({ author, contents, opacity }),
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

/** Gives the box again if it is one that a file can have. */
function checkPlace(box: Box): Box | PdfError {
  const noPlace = findNoPlace([box.x, box.y, box.width, box.height]);

  return noPlace === undefined ? box : new PlaceError(noPlace);
}
