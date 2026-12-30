import type { PdfDocument } from "../document/document";
import type { PdfError, Reporter } from "../syntax/errors";
import { optionsOf } from "../syntax/options";
import type { Canvas } from "./canvas";

/**
 * Who hears of what is wrong in a document or on a page. This is for our other packages: the types that are
 * published do not have `context`.
 */
export const reporterIn = (target: Canvas | PdfDocument): Reporter => target.context;

export interface ReportOptions {
  /** What the warning says besides, about how it went on, such as ". It is left out". Without it, that is nothing */
  outcome?: string;
}

/**
 * Tell about something that cannot be drawn as it should be, for packages that draw. This throws
 * the error during development, and otherwise is a warning. If the caller has `onError`, that
 * decides instead.
 *
 * @param error What is wrong
 */
export function reportError(canvas: Canvas, error: PdfError, options: ReportOptions = {}): void {
  options = optionsOf(options, canvas.context);

  canvas.context.report(error, [error.message], options.outcome);
}

/**
 * The same as `reportError()` for what is no mistake, but can look a little different: a warning
 * during development too, and never an error. It goes to `onWarning`, or to the console.
 *
 * @param error What is different
 */
export function reportWarning(canvas: Canvas, error: PdfError, options: ReportOptions = {}): void {
  options = optionsOf(options, canvas.context);

  canvas.context.warn(error, [error.message], options.outcome);
}
