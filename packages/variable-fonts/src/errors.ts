import { PdfError } from "kradat";
import { isDevelopment } from "kradat/internal";

export const damaged = (what: string): PdfError =>
  new PdfError("invalid-file", `The font file is damaged: ${what}`);

/**
 * Tell about a value that a font does not have. It can come from data, so production has to go on.
 *
 * @param outcome How it goes on
 */
export function reportValue(message: string, outcome: string): void {
  if (isDevelopment()) {
    throw new PdfError("invalid-use", message);
  }

  console.warn(`kradat: ${message}. ${outcome}`);
}
