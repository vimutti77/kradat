/** What annotations look like (ISO 32000-1, 12.5.5). */

import type { DocumentContext } from "../document/context";
import type { PdfPage } from "../document/page";
import { drawGroup } from "../graphics/draw-group";
import { drawObject } from "../graphics/draw-image";
import { boxFromArray, Matrix } from "../graphics/matrix";
import { PdfStamp } from "../graphics/stamp";
import type { Tag } from "../graphics/tags";
import { PdfDict, PdfName, PdfStream } from "../syntax/values";

/** Bits of `/F` (12.5.3) */
export const HIDDEN = 1 << 1;
export const PRINT = 1 << 2;
export const NO_VIEW = 1 << 5;
export const READ_ONLY = 1 << 6;

/**
 * The drawing for how an annotation looks when nothing happens to it.
 *
 * Gives null if the file says that there is nothing to see in the state that it has, and
 * undefined if the file does not say how it looks.
 */
export function appearanceOf(dict: PdfDict): PdfStream | null | undefined {
  const normal = dict.dict("AP")?.get("N");

  if (normal instanceof PdfStream) {
    return normal;
  }

  return normal instanceof PdfDict ? (normal.stream(dict.name("AS") ?? "Off") ?? null) : undefined;
}

/**
 * Make a drawing for an annotation. It stands upright for people who see the page, also if that
 * is turned, or as many degrees clockwise from that as `turn` says.
 */
export function newAppearance(
  context: DocumentContext,
  size: { width: number; height: number },
  page: Matrix,
  turn = 0,
): PdfStamp {
  const stamp = new PdfStamp(context, size.width, size.height, true);
  // Only the direction matters: viewers move it to where the annotation is, and stretch it
  const { a, b, c, d } = Matrix.scale(1, -1).andThen(Matrix.rotate(turn)).andThen(page);

  if (a !== 1 || b !== 0 || c !== 0 || d !== 1) {
    stamp.dict.set("Matrix", new Matrix(a, b, c, d, 0, 0).toArray());
  }

  return stamp;
}

/**
 * Make what an annotation looks like a part of its page, with a tag that is only asked for if there
 * is something to draw. Gives false if the file does not say how it looks.
 */
export function drawAppearance(page: PdfPage, dict: PdfDict, tag: () => Tag): boolean {
  const stream = appearanceOf(dict);

  if (stream === undefined) {
    return false;
  }

  const rect = boxFromArray(dict.numbers("Rect"));
  const inverse = page.matrix.inverse;

  if (!stream || !rect || !inverse || ((dict.number("F") ?? 0) & (HIDDEN | NO_VIEW)) !== 0) {
    return true;
  }

  // Algorithm 8.1: turn the drawing, and stretch the box around the result to the rectangle
  const box = boxFromArray(stream.dict.numbers("BBox")) ?? { ...rect, x: 0, y: 0 };
  const turned = (Matrix.from(stream.dict.numbers("Matrix")) ?? Matrix.identity).applyToBox(box);

  if (turned.width === 0 || turned.height === 0 || rect.width === 0 || rect.height === 0) {
    return true;
  }

  // Annotations do not need them, but other objects do
  stream.dict.set("Type", PdfName.of("XObject")).set("Subtype", PdfName.of("Form"));

  const { objects } = page.context;
  const drawing = {
    ref: objects.refOf(stream) ?? objects.add(stream),
    width: 1,
    height: 1,
    toUnit: Matrix.translate(-turned.x, -turned.y)
      .andThen(Matrix.scale(rect.width / turned.width, rect.height / turned.height))
      .andThen(Matrix.translate(rect.x, rect.y))
      .andThen(inverse),
  };
  const layer = dict.ref("OC");

  drawGroup(page, layer ? { layer: { ref: layer } } : {}, group =>
    drawObject(group, drawing, { x: 0, y: 0 }, { tag: tag() }),
  );

  return true;
}
