import { PdfError } from "../syntax/errors";
import type { Canvas, Drawable, Placement } from "./canvas";
import { imageFrom, PdfImage } from "./image";
import { type Box, Matrix } from "./matrix";
import { checkObject, paint, placeLink } from "./paint";
import type { PdfStamp } from "./stamp";

/**
 * Draw an image. Without a size, each pixel is a point wide. Gives the box that the image takes.
 *
 * @param image The bytes of a JPEG or PNG file, or of another one that a plugin can decode, or
 * what `loadImage()` gives
 */
export function drawImage(
  canvas: Canvas,
  image: PdfImage | Uint8Array | ArrayBuffer,
  placement: Placement,
): Box {
  const loaded = image instanceof PdfImage ? image : tryToLoad(canvas, image);

  if (!loaded) {
    const { x, y, width, height } = placement;

    // The space for it stays as empty as it can be known
    return { x, y, width: width ?? height ?? 0, height: height ?? width ?? 0 };
  }

  const { width, height, toUnit } = loaded;

  return drawObject(
    canvas,
    { ref: canvas.context.images.get(loaded), width, height, toUnit },
    placement,
  );
}

/**
 * Draw a stamp of this document. Gives the box that it takes.
 *
 * @param stamp What `createStamp()` has made
 */
export function drawStamp(canvas: Canvas, stamp: PdfStamp, placement: Placement): Box {
  return drawObject(canvas, stamp, placement);
}

/** Read an image. Many come from users, so one that is damaged is no reason to stop. */
function tryToLoad({ context }: Canvas, file: Uint8Array | ArrayBuffer): PdfImage | undefined {
  try {
    return imageFrom(file, context.plugins);
  } catch (error) {
    if (!(error instanceof PdfError)) {
      throw error;
    }

    context.report(error, [error.message], ". The image is left out");

    return undefined;
  }
}

/** Draw an object, and give the box that it takes. */
export function drawObject(canvas: Canvas, object: Drawable, placement: Placement): Box {
  const { x, y, fit = "contain" } = placement;
  const ratio = object.width / object.height;
  const { width, height } = sizeFor(object, placement);
  const isWider = ratio > width / height;
  const box =
    fit === "stretch" || width / height === ratio
      ? { x, y, width, height }
      : (fit === "contain") === isWider
        ? { x, y: y + (height - width / ratio) / 2, width, height: width / ratio }
        : { x: x + (width - height * ratio) / 2, y, width: height * ratio, height };

  const shown = fit === "cover" ? { x, y, width, height } : box;

  checkObject(canvas, object.ref);

  const matrix = paint(canvas, "picture", placement, ({ out, resources }) => {
    if (fit === "cover") {
      out.op("re", x, y, width, height).op("W").op("n");
    }

    out.transform(object.toUnit.then(new Matrix(box.width, 0, 0, box.height, box.x, box.y)));
    out.op("Do", `/${resources.nameOf("XObject", object.ref)}`);

    return shown;
  });

  // Without a place, the links that a stamp gets later have none either
  if (!matrix || canvas.group?.extent) {
    return shown;
  }

  const layers = canvas.group?.layers ?? [];
  const toCanvas = Matrix.scale(box.width / object.width, box.height / object.height)
    .then(Matrix.translate(box.x, box.y))
    .then(matrix);

  // Now, because the group is another one when a stamp gets links later
  const clips = [
    ...(canvas.group?.clips ?? []),
    ...(fit === "cover" ? [{ box: shown, matrix }] : []),
    { box: { x: 0, y: 0, width: object.width, height: object.height }, matrix: toCanvas },
  ];

  object.forEachLink?.(link =>
    placeLink(
      canvas,
      {
        ...link,
        matrix: link.matrix.then(toCanvas),
        layers: [...layers, ...link.layers],
      },
      clips,
    ),
  );

  return shown;
}

/** The size that a placement gives to something. */
export function sizeFor(
  object: { width: number; height: number },
  placement: { width?: number; height?: number },
): { width: number; height: number } {
  const ratio = object.width / object.height;
  const width = placement.width ?? (placement.height ?? object.height) * ratio;

  return { width, height: placement.height ?? width / ratio };
}
