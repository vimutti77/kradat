/** What all functions that draw have in common. */

import { PdfError, reportValue, wordOf } from "../syntax/errors";
import { PdfDict, PdfName, type PdfRef, PdfStream } from "../syntax/values";
import type { Canvas, Clip, DrawingTarget, DrawOptions, Extent, Group, PlacedLink } from "./canvas";
import {
  BLEND_MODES,
  type BlendMode,
  ContentWriter,
  type DrawingState,
  PlaceError,
  Resources,
} from "./content";
import { type Box, intersect, Matrix, type Point } from "./matrix";
import type { DrawingKind, PdfTag, TaggedOptions } from "./tags";
import { opacityOf } from "./values";

export const LEFT_OUT = ". Kradat leaves the drawing out";

const NOWHERE: Box = { x: 0, y: 0, width: 0, height: 0 };

export const newTarget = (): DrawingTarget => ({
  out: new ContentWriter(),
  resources: new Resources(new PdfDict()),
  matrix: Matrix.identity,
});

/** A group for what only says how something looks. Tags and links in it would mean nothing */
export const decoration = (
  target: DrawingTarget,
  matrix: Matrix,
  area: Box | undefined,
): Group => ({
  ...{ target, matrix, area },
  ...{ tag: undefined, layers: [], links: [], extent: undefined, clips: [] },
  space: undefined,
});

/**
 * Draw something that leaves the state as it was. The function gives the box that it is in, and this
 * one what turns its units into those of the canvas. Both give undefined if there is nothing to draw.
 */
export function paint(
  canvas: Canvas,
  kind: DrawingKind,
  options: DrawOptions & Partial<Point>,
  draw: (target: DrawingTarget) => Box | undefined,
): Matrix | undefined {
  const { x = 0, y = 0, rotate = 0 } = options;
  const { current, group } = canvas;
  const { marks, resources } = current;
  const turn = Matrix.translate(-x, -y)
    .andThen(Matrix.rotate(rotate))
    .andThen(Matrix.translate(x, y));
  // Most drawings are not turned, so this has to be quick
  const [toCanvas, toContent] = [group?.matrix ?? Matrix.identity, current.matrix];
  const matrix = rotate === 0 ? toCanvas : turn.andThen(toCanvas);
  // What goes in front of a drawing with a tag says where it is, so that is written apart
  const out = marks ? new ContentWriter() : current.out;
  const { length } = out;
  const target = { out, resources, matrix: rotate === 0 ? toContent : turn.andThen(toContent) };
  let box: Box | undefined;

  try {
    out.op("q");
    setState(canvas, target, options);

    if (rotate !== 0) {
      out.transform(turn);
    }

    box = draw(target);
    out.op("Q");
  } catch (error) {
    // Half a drawing would change how the next ones look
    out.cut(length);
    leaveOut(canvas, error);

    return undefined;
  }

  if (!box) {
    out.cut(length);

    return undefined;
  }

  takeSpace(canvas, box, matrix);

  if (marks) {
    marks.begin(current.out, tagFor(canvas, kind, current, options), matrix.applyToBox(box));
    current.out.raw(out.bytes).op("EMC");
  }

  return matrix;
}

/**
 * Say that a drawing takes space, which can be more than what can be seen of it.
 *
 * @param matrix From the units of the box to those of the canvas. Defaults to that of the group
 */
export function takeSpace({ group }: Canvas, box: Box, matrix = group?.matrix): void {
  if (!group?.extent || !matrix) {
    return;
  }

  const { extent, clips } = group;
  const { x, y, width, height } =
    visiblePart(matrix.applyToBox(box), Matrix.identity, clips) ?? NOWHERE;

  extent.width = Math.max(extent.width, x + width);
  extent.height = Math.max(extent.height, y + height);
}

/**
 * How far a drawing goes, without a trace of it.
 *
 * @param width How wide the cell is that it is for, if somebody knows it already
 */
export function measure<T extends Canvas>(
  canvas: T,
  draw: (canvas: T) => void,
  width?: number,
): Extent {
  const extent = { width: 0, height: 0 };

  canvas.context.try(() =>
    drawNowhere(
      canvas,
      on => (width === undefined ? draw(on) : drawInside(on, width, draw)),
      extent,
    ),
  );

  return extent;
}

/**
 * Call what draws on something for a caller. TypeScript allows an `async` function there, but what it draws after its
 * first `await` would come too late: outside of the group, on the page itself.
 */
export function runDraw<T extends Canvas>(canvas: T, draw: (canvas: T) => void): void {
  const result: unknown = draw(canvas);

  if (typeof Object(result).then === "function") {
    reportValue(
      canvas.context,
      "A function that draws cannot be async. Load everything first, and then draw",
      ". What it draws after waiting is in the wrong place",
    );
  }
}

/** Draw in a cell, so that everything knows how wide it is. */
export function drawInside<T extends Canvas>(
  canvas: T,
  width: number,
  draw: (canvas: T) => void,
): void {
  const { group } = canvas;

  if (group) {
    canvas.group = { ...group, space: { matrix: group.matrix, width } };
  }

  try {
    runDraw(canvas, draw);
  } finally {
    canvas.group = group;
  }
}

/** How much space there is from a position to the right side of the page, or of the cell. Infinite if it is turned. */
export function spaceRightOf({ group, width }: Canvas, x: number): number {
  const space = group?.space ?? { matrix: Matrix.identity, width };
  const toSpace = space.matrix.inverse;
  const matrix = toSpace && (group?.matrix ?? Matrix.identity).andThen(toSpace);

  if (!matrix || !(matrix.a > 0) || Math.abs(matrix.b) > 1e-9 || Math.abs(matrix.c) > 1e-9) {
    return Infinity;
  }

  return (space.width - matrix.e) / matrix.a - x;
}

/** Run what draws a group that has no place, or none yet, because it can do more than that. */
export function drawNowhere<T extends Canvas>(
  canvas: T,
  draw: (canvas: T) => void,
  extent: Extent = { width: 0, height: 0 },
): void {
  const above = canvas.group;

  canvas.group = { ...decoration(newTarget(), Matrix.identity, undefined), extent };

  try {
    runDraw(canvas, draw);
  } finally {
    canvas.group = above;
  }
}

/** Go on without something that has no place. Other errors are a reason to stop. */
export function leaveOut({ context }: Canvas, error: unknown): void {
  if (!(error instanceof PlaceError)) {
    throw error;
  }

  context.report(error, [error.message], LEFT_OUT);
}

/** The tag for a drawing. Undefined for decoration, which includes all that is in it. */
export function tagFor(
  { context, group }: Canvas,
  kind: DrawingKind,
  { marks }: DrawingTarget,
  options: TaggedOptions,
): PdfTag | undefined {
  const above = group ? group.tag : context.tags?.root;

  return marks && above?.tagFor(options, kind);
}

/** How colors mix. The names are those of PDF files, and not those of CSS, which many know better */
export const blendOf = (blend: BlendMode | undefined, { context }: Canvas): BlendMode | undefined =>
  wordOf(BLEND_MODES, blend, "blend of a drawing", context);

export function setState(
  canvas: Canvas,
  { out, resources }: DrawingTarget,
  { mask, ...state }: DrawingState,
): void {
  const { context } = canvas;
  const opacity = opacityOf(state.opacity, context);
  const blend = blendOf(state.blend, canvas);

  if ((opacity ?? 1) !== 1 || (blend ?? "Normal") !== "Normal" || mask) {
    const ref = context.states.get({ opacity, blend, mask });

    out.op("gs", `/${resources.nameOf("ExtGState", ref)}`);
  }
}

/**
 * What can be seen of a box, in its own units. Undefined if nothing can. It can be a little more than that if the box
 * is turned and what cuts it off is not, or if that is the box around a path.
 */
function visiblePart(box: Box, matrix: Matrix, clips: readonly Clip[]): Box | undefined {
  let part: Box | undefined = box;

  for (const clip of clips) {
    part =
      part &&
      matrix.inverse &&
      intersect(part, clip.matrix.andThen(matrix.inverse).applyToBox(clip.box));
  }

  return part;
}

/**
 * Add a link where it can be seen: viewers cut off its text, but would still let people click where nothing is.
 *
 * @param clips What cuts it off. Defaults to that of the group
 */
export function placeLink(
  canvas: Canvas,
  link: PlacedLink,
  clips: readonly Clip[] = canvas.group?.clips ?? [],
): void {
  const box = visiblePart(link.box, link.matrix, clips);

  if (box) {
    keepLink(canvas, { ...link, box });
  }
}

/** Add a link, or keep it until the group that it is in is there. */
export function keepLink(canvas: Canvas, link: PlacedLink): void {
  if (canvas.group?.links) {
    canvas.group.links.push(link);
  } else {
    canvas.addTextLink(link);
  }
}

/** From the units that the content which is written now starts with to those of the canvas. */
export const contentToCanvas = ({ group, current }: Canvas): Matrix =>
  (current.matrix.inverse ?? Matrix.identity).andThen(group?.matrix ?? Matrix.identity);

/** What can be seen of a canvas, in the units that the content which is written now starts with. */
export function seenArea(canvas: Canvas): Box {
  const { group, width, height } = canvas;
  const { inverse = Matrix.identity } = contentToCanvas(canvas);

  return inverse.applyToBox(group?.area ?? { x: 0, y: 0, width, height });
}

export function checkObject({ context }: Pick<Canvas, "context">, ref: PdfRef): void {
  if (ref.document !== context.objects) {
    throw new PdfError("foreign-object", "The page, image or stamp belongs to another document");
  }
}

/** Make an object of what a group drew (11.6.6). */
export function addGroup(
  { context, group, width, height }: Canvas,
  { out, resources, marks }: DrawingTarget,
  matrix: Matrix,
  more: Record<string, PdfName | boolean> = {},
): PdfRef {
  const box = matrix.inverse?.applyToBox(group?.area ?? { x: 0, y: 0, width, height });
  const dict = new PdfDict({
    Type: PdfName.of("XObject"),
    Subtype: PdfName.of("Form"),
    BBox: box ? [box.x, box.y, box.x + box.width, box.y + box.height] : [0, 0, 0, 0],
    Group: new PdfDict({ S: PdfName.of("Transparency"), ...more }),
    Resources: resources.dict,
  });
  const ref = context.objects.add(new PdfStream(dict, out.bytes));

  marks?.finish(ref, dict);

  return ref;
}
