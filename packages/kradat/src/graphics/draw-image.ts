import { PdfError } from "../syntax/errors";
import { needKind, optionsOf } from "../syntax/options";
import type { Canvas, Drawable, PictureOptions, Place } from "./canvas";
import { imageFrom, PdfImage } from "./image";
import { type Box, Matrix, toPoint } from "./matrix";
import { checkObject, paint, placeLink } from "./paint";
import type { PdfStamp } from "./stamp";
import { checkPlace, fitOf } from "./values";

/** An image, and where to draw it. */
export interface PlacedImage extends Place {
  /**
   * The bytes of a JPEG or PNG file, or of another one that a plugin can decode, or what `loadImage()`
   * gives
   */
  image: PdfImage | Uint8Array | ArrayBuffer;
}

/** A stamp, and where to draw it. */
export interface PlacedStamp extends Place {
  /** What `createStamp()` has made */
  stamp: PdfStamp;
}

/**
 * Draw an image. Without a size, each pixel is a point wide. Gives the box that the image takes, before it is
 * turned if there is a `rotate`.
 *
 * @example
 * k.drawImage(page, { image: logo, x: 40, y: 40 }, { width: 200 });
 */
export function drawImage(canvas: Canvas, image: PlacedImage, options: PictureOptions = {}): Box {
  options = optionsOf(options, canvas.context);

  const { image: file } = image;
  const { x, y } = toPoint(image);
  const loaded = file instanceof PdfImage ? file : tryToLoad(canvas, file);

  if (!loaded) {
    const { width, height } = options;

    // The space for it stays as empty as it can be known
    return {
      x,
      y,
      width: width ?? height ?? 0,
      height: height ?? width ?? 0,
    };
  }

  const { width, height, toUnit } = loaded;

  return drawObject(
    canvas,
    { ref: canvas.context.images.get(loaded), width, height, toUnit },
    image,
    options,
  );
}

/** Draw a stamp of this document. Gives the box that it takes. */
export function drawStamp(canvas: Canvas, stamp: PlacedStamp, options: PictureOptions = {}): Box {
  needKind(stamp.stamp, "object", "stamp");

  return drawObject(canvas, stamp.stamp, stamp, options);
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
export function drawObject(
  canvas: Canvas,
  object: Drawable,
  place: Place,
  options: PictureOptions = {},
): Box {
  options = optionsOf(options, canvas.context);

  checkPlace(canvas, place);

  const { x, y } = toPoint(place);
  const fit = fitOf(canvas, options.fit);
  const ratio = object.width / object.height;
  const { width, height } = sizeFor(object, options);
  const isWider = ratio > width / height;
  const box =
    fit === "stretch" || width / height === ratio
      ? { x, y, width, height }
      : (fit === "contain") === isWider
        ? { x, y: y + (height - width / ratio) / 2, width, height: width / ratio }
        : { x: x + (width - height * ratio) / 2, y, width: height * ratio, height };

  const shown = fit === "cover" ? { x, y, width, height } : box;

  checkObject(canvas, object.ref);

  const matrix = paint(canvas, "picture", { ...options, x, y }, ({ out, resources }) => {
    if (fit === "cover") {
      out.op("re", x, y, width, height).op("W").op("n");
    }

    out.transform(object.toUnit.andThen(new Matrix(box.width, 0, 0, box.height, box.x, box.y)));
    out.op("Do", `/${resources.nameOf("XObject", object.ref)}`);

    return shown;
  });

  // Without a place, the links that a stamp gets later have none either
  if (!matrix || canvas.group?.extent) {
    return shown;
  }

  const layers = canvas.group?.layers ?? [];
  const toCanvas = Matrix.scale(box.width / object.width, box.height / object.height)
    .andThen(Matrix.translate(box.x, box.y))
    .andThen(matrix);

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
        matrix: link.matrix.andThen(toCanvas),
        layers: [...layers, ...link.layers],
      },
      clips,
    ),
  );

  return shown;
}

/** The size that something gets with these options. */
export function sizeFor(
  object: { width: number; height: number },
  options: { width?: number; height?: number },
): { width: number; height: number } {
  const ratio = object.width / object.height;
  const width = options.width ?? (options.height ?? object.height) * ratio;

  return { width, height: options.height ?? width / ratio };
}
