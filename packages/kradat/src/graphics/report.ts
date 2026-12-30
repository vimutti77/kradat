import type { PdfError } from "../syntax/errors";
import type { Canvas } from "./canvas";

/**
 * Tell about something that cannot be drawn as it should be, for packages that draw. This throws
 * the error during development, and otherwise is a warning. If the caller has `onError`, that
 * decides instead.
 *
 * @param error What is wrong
 * @param outcome What the warning says besides, about how it went on, such as ". It is left out"
 */
export function reportError(canvas: Canvas, error: PdfError, outcome = ""): void {
  canvas.context.report(error, [error.message], outcome);
}

/**
 * The same as `reportError()` for what is no mistake, but can look a little different: a warning
 * during development too, and never an error. It goes to `onWarning`, or to the console.
 *
 * @param error What is different
 * @param outcome What the warning says besides, about how it went on
 */
export function reportWarning(canvas: Canvas, error: PdfError, outcome = ""): void {
  canvas.context.warn(error, [error.message], outcome);
}
