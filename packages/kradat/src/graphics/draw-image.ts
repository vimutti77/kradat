import { PdfError, reportValue } from "../syntax/errors";
import { needKind, optionsOf } from "../syntax/options";
import { deref, type PdfRef, PdfStream, type PdfValue } from "../syntax/values";
import type { Canvas, Drawable, PictureOptions, Place } from "./canvas";
import { imageFrom, PdfImage } from "./image";
import { type Box, Matrix, toPoint } from "./matrix";
import { checkObject, paint, placeLink } from "./paint";
import type { PdfStamp } from "./stamp";
import { checkPlace, fitOf } from "./values";

/** An image, and where to draw it */
export interface PlacedImage extends Place {
  /**
   * The bytes of a JPEG or PNG file, or an image from `loadImage()`. Plugins can add other formats
   */
  image: PdfImage | Uint8Array | ArrayBuffer;
}

/** A stamp, and where to draw it */
export interface PlacedStamp extends Place {
  /** A stamp from `createStamp()` */
  stamp: PdfStamp;
}

/**
 * Draw an image. Without a size, each pixel is one point wide. Returns the box that the image
 * takes, before any `rotate`.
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

  tellMissing(canvas, loaded);

  return drawObject(
    canvas,
    { ref: canvas.context.images.get(loaded), width, height, toUnit },
    image,
    options,
  );
}

/** Draw a stamp of this document. Returns the box that it takes, before any `rotate`. */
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

    context.report(error, [error.message], ". Kradat leaves the image out");

    return undefined;
  }
}

/** Tell about a file without all of its pixels, such as after an upload that was interrupted. */
function tellMissing({ context }: Canvas, { image: { missing } }: PdfImage): void {
  const outcome = ". Kradat draws the part that is there";

  if (missing === "cut" || missing === "damaged") {
    const error = new PdfError(
      "invalid-file",
      missing === "cut"
        ? "The PNG file ends too early"
        : "The PNG file is damaged, and a part of the image is missing",
    );

    context.report(error, [error.message], outcome);
  } else if (missing === "perhaps") {
    // Some programs only forget the marker for the end
    const error = new PdfError(
      "invalid-file",
      "The JPEG file has no end, so a part of the image can be missing",
    );

    context.warn(error, [error.message], outcome);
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

  // Not by its class, which would come into each app that draws an image
  const own = "ref" in canvas ? (canvas as PdfStamp).ref : undefined;

  if (own?.value instanceof PdfStream && isDrawnBy(object.ref, own)) {
    reportValue(canvas.context, "A stamp cannot contain itself", ". Kradat leaves it out");

    return shown;
  }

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

/** Whether a drawing has another one in it, or is the same. Viewers could not draw a stamp that contains itself. */
function isDrawnBy(drawing: PdfRef, other: PdfRef): boolean {
  const drawings = new Set<PdfValue>([drawing]);

  for (const item of drawings) {
    if (item === other) {
      return true;
    }

    const value = deref(item);
    const resources = value instanceof PdfStream ? value.dict.dict("Resources") : undefined;

    for (const kind of ["XObject", "Pattern"]) {
      resources
        ?.dict(kind)
        ?.entries()
        .forEach(([, inner]) => drawings.add(inner));
    }
  }

  return false;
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
