import type { PdfPage } from "../document/page";
import type { Canvas } from "../graphics/canvas";
import { drawGroup } from "../graphics/draw-group";
import type { Tag } from "../graphics/tags";
import { PdfName } from "../syntax/values";
import {
  getAnnotations,
  isOnPage,
  type PdfAnnotation,
  PdfTextMarkup,
  removeAll,
} from "./annotation";
import { drawAppearance } from "./appearance";
import { drawMarkup } from "./markup";
import { shapeOf } from "./shapes";
import { textBoxOf } from "./text-box";

/**
 * Make what an annotation looks like a part of the page, and remove it with its answers, and with its
 * file if it has one. Gives false, and changes nothing, if nobody can say how it looks, or if it is not on
 * the page anymore.
 *
 * @param annotation One of this page, such as from `getAnnotations()`
 */
export function flattenAnnotation(page: PdfPage, annotation: PdfAnnotation): boolean {
  const isDrawn = isOnPage(page, annotation) && draw(annotation);

  if (isDrawn) {
    removeAll(page, [annotation]);
  }

  return isDrawn;
}

/**
 * Make what the annotations of a page look like a part of it, so that nobody can change them. Links and
 * files stay, because nobody could open them after that. The result has what else is left, because the
 * file does not say how it looks, and Kradat cannot draw it as viewers do: such as a note, or a text box
 * with letters that no font of the file has. Answers go or stay with their comment.
 */
export function flattenAnnotations(page: PdfPage): PdfAnnotation[] {
  const annotations = getAnnotations(page).filter(({ type, file }) => type !== "Link" && !file);
  const drawn = new Set(annotations.filter(draw));
  const left = annotations.filter(annotation => !drawn.has(annotation) && !annotation.replyTo);

  removeAll(page, [...drawn]);

  return left;
}

/** Draw what it looks like on the page. Gives false if nobody can say it. */
function draw(annotation: PdfAnnotation): boolean {
  const { page, dict, visible, box } = annotation;

  // Viewers only list most answers. If they were gone, nothing on the page would have their text
  if (annotation.replyTo && !(visible && box.width > 0 && box.height > 0)) {
    return false;
  }

  if (drawAppearance(page, dict, () => tagFor(annotation))) {
    return true;
  }

  // Some programs leave it to the viewer how it looks
  const look = usualLook(annotation);

  if (look && visible) {
    const layer = dict.ref("OC");

    drawGroup(page, { layer: layer && { ref: layer }, tag: tagFor(annotation) }, look);
  }

  return look !== undefined;
}

/** What it is for screen readers when it is a part of the page */
function tagFor({ page, type, contents, dict }: PdfAnnotation): Tag {
  const { tags } = page.context;
  const isText = type === "FreeText";

  if (!tags || !(isText || contents)) {
    return "Artifact";
  }

  const tag = tags.tagOf(dict);

  if (tag.dict.name("S") === "Annot") {
    tag.dict
      .set("S", PdfName.of(isText ? "P" : "Figure"))
      .set("Alt", isText ? undefined : dict.raw("Contents"));
  }

  return tag;
}

/** How viewers draw it if the file does not say how it looks. */
function usualLook(annotation: PdfAnnotation): ((canvas: Canvas) => void) | undefined {
  const { page, dict, type, opacity } = annotation;
  const { inverse } = page.matrix;

  if (annotation instanceof PdfTextMarkup) {
    const { type: style, color, quads } = annotation;

    return canvas => {
      drawMarkup(canvas, quads, { style, color, opacity });
    };
  }

  const shape =
    inverse &&
    (type === "FreeText" ? textBoxOf(dict, inverse, page.context) : shapeOf(dict, inverse));

  return shape && (canvas => drawGroup(canvas, { opacity }, shape));
}
