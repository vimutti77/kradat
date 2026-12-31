import { PdfError, type Reporter, reportValue } from "../syntax/errors";
import { optionsOf } from "../syntax/options";
import { PdfName, type PdfRef } from "../syntax/values";
import type { Canvas, DrawGroupOptions, PlacedLink } from "./canvas";
import { ContentWriter, findNoPlace, PlaceError } from "./content";
import { hasLayer } from "./layer-rules";
import { type Box, Matrix, toBox } from "./matrix";
import {
  addGroup,
  blendOf,
  decoration,
  drawNowhere,
  keepLink,
  leaveOut,
  LEFT_OUT,
  newTarget,
  runDraw,
  setState,
  tagFor,
} from "./paint";
import { PathWriter } from "./path";
import type { DrawingKind, TaggedOptions } from "./tags";
import { cornerRadiusOf, fillRuleOf } from "./values";

/** Files also have rules about layers there, such as that another one is hidden (8.11.2.2) */
interface GroupOptions extends Omit<DrawGroupOptions, "layer"> {
  layer?: { readonly ref: PdfRef };
}

/**
 * Draw several things together, for example on the same layer, or with the same rotation.
 *
 * Links in texts move with the group. Comments, form fields and `addLink()` do not, because they
 * lie on top of the page: you add them to the page, and their positions are measured from its
 * corner.
 *
 * @param draw Draws the content on the canvas that it gets. Positions are measured from the `x` and
 * `y` of the group
 */
export function drawGroup(
  canvas: Canvas,
  options: DrawGroupOptions,
  draw: (canvas: Canvas) => void,
): void {
  drawAs("group", canvas, options, draw);
}

/** The same for a group that is a picture as a whole, such as an SVG file, so that it needs an `alt`. */
export function drawPicture(
  canvas: Canvas,
  options: DrawGroupOptions,
  draw: (canvas: Canvas) => void,
): void {
  drawAs("picture", canvas, options, draw);
}

/** The same for something that a file has on a layer already, or shows by a rule about layers. */
export function drawOnLayer(
  canvas: Canvas,
  layer: PdfRef | undefined,
  options: TaggedOptions,
  draw: (canvas: Canvas) => void,
): void {
  drawAs("group", canvas, { ...options, layer: layer && { ref: layer } }, draw);
}

function drawAs(
  kind: DrawingKind,
  canvas: Canvas,
  options: GroupOptions,
  draw: (canvas: Canvas) => void,
): void {
  const { context } = canvas;

  options = optionsOf(options, context);

  const { x = 0, y = 0, rotate = 0, scale = 1, opacity } = options;
  const { clip, mask, isolate = false, layer } = options;
  const matrix = matrixOf(options.transform, context)
    .andThen(Matrix.scale(scale))
    .andThen(Matrix.rotate(rotate))
    .andThen(Matrix.translate(x, y));
  const noPlace = findNoPlace(matrix.toArray());

  if (noPlace !== undefined) {
    leaveOut(canvas, new PlaceError(noPlace));
    drawNowhere(canvas, draw);

    return;
  }

  // Before anything is written, so that nothing is left of it if there is an error
  if (layer && !hasLayer(layer, context, LEFT_OUT)) {
    drawNowhere(canvas, draw);

    return;
  }

  const blend = blendOf(options.blend, canvas);
  const clipRule = fillRuleOf(options.clipRule, "clipRule", context);
  const frame = clip === undefined ? undefined : clipOf(canvas, clip);
  const above = canvas.group;
  const target = canvas.current;
  const { out, resources } = target;
  const inner = matrix.andThen(above?.matrix ?? Matrix.identity);
  const tag = tagFor(canvas, kind, target, options);
  const extent = above?.extent;
  // It is mixed as a whole, not each part of it with the ones below
  const isMixed =
    !extent &&
    (isolate || (opacity ?? 1) !== 1 || (blend ?? "Normal") !== "Normal" || mask !== undefined);

  /** What there was before it, because nothing of it may be left if there is an error in the middle */
  const { length } = out;
  const marks = target.marks?.count;

  if (layer) {
    out.op("BDC", "/OC", `/${resources.nameOf("Properties", layer.ref)}`);
  }

  out.op("q");

  if (matrix.toArray().some((value, i) => value !== Matrix.identity.toArray()[i])) {
    out.transform(matrix);
  }

  if (frame) {
    out
      .raw(frame.outline)
      .op(clipRule === "evenodd" ? "W*" : "W")
      .op("n");
  }

  const inside = isMixed
    ? { ...newTarget(), marks: target.marks?.inside() }
    : { ...target, matrix: matrix.andThen(target.matrix) };

  const links: PlacedLink[] = [];

  canvas.group = {
    target: inside,
    matrix: inner,
    tag,
    layers: [...(above?.layers ?? []), ...(layer ? [layer.ref] : [])],
    links,
    area: above?.area,
    extent,
    clips: [...(above?.clips ?? []), ...(frame ? [{ box: frame.box, matrix: inner }] : [])],
    space: above?.space,
  };

  try {
    runDraw(canvas, draw);

    if (isMixed) {
      const shown = mask && newTarget();

      if (shown) {
        canvas.group = decoration(shown, inner, above?.area);
        runDraw(canvas, mask);
      }

      setState(canvas, target, {
        opacity,
        blend,
        // Its colors have to be in one color space (11.4.7)
        mask: shown && addGroup(canvas, shown, inner, { CS: PdfName.of("DeviceRGB") }),
      });

      const group = addGroup(canvas, inside, inner, isolate ? { I: true } : {});

      out.op("Do", `/${resources.nameOf("XObject", group)}`);
    }
  } catch (error) {
    target.marks?.discard(marks);
    out.cut(length);

    throw error;
  } finally {
    canvas.group = above;
  }

  out.op("Q");

  if (layer) {
    out.op("EMC");
  }

  links.forEach(link => keepLink(canvas, link));
}

/** A list of six numbers looks right as well, because PDF files have it like that. */
function matrixOf(transform: Matrix | undefined, reporter: Reporter): Matrix {
  if (transform === undefined || transform instanceof Matrix) {
    return transform ?? Matrix.identity;
  }

  reportValue(
    reporter,
    "The transform has to be a Matrix, such as Matrix.scale(2, 1). For a list of six numbers, use Matrix.from()",
    ". Kradat ignores it",
  );

  return Matrix.identity;
}

/** The outline of what a group shows. Undefined for all of it, if nobody can say what the outline is. */
function clipOf(
  { context }: Canvas,
  clip: NonNullable<DrawGroupOptions["clip"]>,
): { outline: Uint8Array; box: Box } | undefined {
  const out = new ContentWriter();
  const path = new PathWriter(out);

  try {
    if (typeof clip === "string") {
      path.svg(clip);
    } else {
      const { x, y, width, height } = toBox(clip);

      const { radius } = optionsOf({ radius: clip.radius }, context);

      path.rectangle(x, y, width, height, cornerRadiusOf(radius, context));
    }
  } catch (error) {
    if (!(error instanceof PdfError)) {
      throw error;
    }

    context.report(error, [error.message], ". Kradat cuts nothing off");

    return undefined;
  }

  return { outline: out.bytes, box: path.box };
}
