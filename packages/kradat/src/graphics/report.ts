import type { PdfError } from "../syntax/errors";
import { optionsOf } from "../syntax/options";
import type { Canvas } from "./canvas";

export interface ReportOptions {
  /**
   * A text for the end of the warning, which says what happened instead, such as ". It is left
   * out". Without it, there is none
   */
  outcome?: string;
}

/**
 * Report something that cannot be drawn correctly, for packages that draw. This throws the error
 * during development, and gives a warning otherwise. If the caller has `onError`, that decides
 * instead.
 *
 * @param error What is wrong
 */
export function reportError(canvas: Canvas, error: PdfError, options: ReportOptions = {}): void {
  options = optionsOf(options, canvas.context);

  canvas.context.report(error, [error.message], options.outcome);
}

/**
 * Report something that is not a mistake, but can look a little different, for packages that draw.
 * This is always a warning, also during development. It goes to `onWarning`, or to the console.
 *
 * @param error What is different
 */
export function reportWarning(canvas: Canvas, error: PdfError, options: ReportOptions = {}): void {
  options = optionsOf(options, canvas.context);

  canvas.context.warn(error, [error.message], options.outcome);
}
