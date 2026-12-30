import { PdfError } from "../syntax/errors";
import { PdfName } from "../syntax/values";
import type { Canvas, DrawGroupOptions } from "./canvas";
import { ContentWriter, findNoPlace, PlaceError } from "./content";
import { hasLayer } from "./layer-rules";
import { type Box, intersect, Matrix } from "./matrix";
import {
  addGroup,
  blendOf,
  decoration,
  drawNowhere,
  leaveOut,
  LEFT_OUT,
  newTarget,
  NOWHERE,
  placeLink,
  setState,
  tagFor,
} from "./paint";
import { PathWriter } from "./path";
import type { DrawingKind } from "./tags";
import { fillRuleOf } from "./values";

/**
 * Draw several things with something in common, such as a layer, or a turn.
 *
 * @param draw Gets what to draw on. Its positions count from the `x` and `y` of the group
 */
export function drawGroup<T extends Canvas>(
  canvas: T,
  options: DrawGroupOptions,
  draw: (canvas: T) => void,
): void {
  drawAs("group", canvas, options, draw);
}

/** The same for a group that is a picture as a whole, such as an SVG file, so that it needs an `alt`. */
export function drawPicture<T extends Canvas>(
  canvas: T,
  options: DrawGroupOptions,
  draw: (canvas: T) => void,
): void {
  drawAs("picture", canvas, options, draw);
}

function drawAs<T extends Canvas>(
  kind: DrawingKind,
  canvas: T,
  options: DrawGroupOptions,
  draw: (canvas: T) => void,
): void {
  const { context } = canvas;
  const { x = 0, y = 0, rotate = 0, scale = 1, transform, opacity } = options;
  const { clip, mask, isolate = false, layer } = options;
  const matrix = (transform ?? Matrix.identity)
    .then(Matrix.scale(scale))
    .then(Matrix.rotate(rotate))
    .then(Matrix.translate(x, y));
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
  const inner = matrix.then(above?.matrix ?? Matrix.identity);
  const tag = tagFor(canvas, kind, target, options);
  const extent = above?.extent;
  // It is mixed as a whole, not each part of it with the ones below
  const isMixed =
    !extent &&
    (isolate || (opacity ?? 1) !== 1 || (blend ?? "Normal") !== "Normal" || mask !== undefined);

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
    : { ...target, matrix: matrix.then(target.matrix) };

  const links = isMixed ? [] : above?.links;

  canvas.group = {
    target: inside,
    matrix: inner,
    tag,
    layers: [...(above?.layers ?? []), ...(layer ? [layer.ref] : [])],
    links,
    area: above?.area,
    extent,
    frame: extent && frame ? frameOf(canvas, inner.applyToBox(frame.box)) : above?.frame,
    space: above?.space,
  };

  try {
    draw(canvas);

    if (isMixed) {
      const shown = mask && newTarget();

      if (shown) {
        canvas.group = decoration(shown, inner, above?.area);
        mask(canvas);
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
    if (isMixed) {
      inside.marks?.discard();
    }

    throw error;
  } finally {
    canvas.group = above;
    out.op("Q");

    if (layer) {
      out.op("EMC");
    }
  }

  if (isMixed) {
    links?.forEach(link => placeLink(canvas, link));
  }
}

/** What can be seen of a box in the group that is drawn now */
function frameOf({ group }: Canvas, box: Box): Box {
  return (group?.frame ? intersect(box, group.frame) : box) ?? NOWHERE;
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
      path.rectangle(clip.x, clip.y, clip.width, clip.height, clip.radius);
    }
  } catch (error) {
    if (!(error instanceof PdfError)) {
      throw error;
    }

    context.report(error, [error.message], ". Nothing is cut off");

    return undefined;
  }

  return { outline: out.bytes, box: path.box };
}
