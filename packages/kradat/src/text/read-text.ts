/**
 * Reads the text of pages. These are functions and not methods of the page, so that bundlers leave them
 * out of apps that do not read.
 */

import type { PdfDocument } from "../document/document";
import type { PdfPage } from "../document/page";
import { reportValue } from "../syntax/errors";
import { joinAccents } from "./accents";
import type { FindOptions } from "./find-text";
import { PageText, type TextMatch } from "./page-text";
import { readGlyphs } from "./read-glyphs";

/** Options of `readText()`. */
export interface ReadTextOptions {
  /**
   * Whether to look for columns of text, and to read one after the other. With `false`, all text at
   * the same height is one line, which is right for tables and takes the least time.
   *
   * What takes too much effort to find out is read as a table. `searchEffortLimit` says how much that
   * is, in pieces of text to look at. A higher one finds columns on more pages with very large tables,
   * but can take seconds. Defaults to 50,000, which is enough for nearly all pages
   */
  columns?: boolean | { searchEffortLimit?: number };
}

/** Text that was found, and its page. */
export interface PageMatch extends TextMatch {
  /** Where it was found */
  readonly page: PdfPage;
}

/**
 * Read the text that a page shows, as it is now, with the positions of all of it. Text
 * in hidden layers, form fields and other annotations is not part of it.
 *
 * @param page A page of a document, such as `pdf.pages[0]`
 */
export function readText(page: PdfPage, { columns = true }: ReadTextOptions = {}): PageText {
  const { context } = page;
  let effortLimit = typeof columns === "object" ? columns.searchEffortLimit : undefined;

  if (effortLimit !== undefined && !(effortLimit >= 0)) {
    reportValue(
      context,
      `The searchEffortLimit for columns cannot be ${effortLimit}`,
      ". It is the usual one",
    );
    effortLimit = undefined;
  }

  return new PageText(
    joinAccents(readGlyphs(page.shownContent, { ...page.walkOptions, fonts: context.fontCache })),
    columns === false ? 0 : effortLimit,
  );
}

/**
 * Find text on all pages of a document. For one page, or to read it with options, there is
 * `readText(page).find()`, which finds the same.
 *
 * @param pdf The document
 * @param query The text, or a regular expression
 */
export function findText(
  pdf: PdfDocument,
  query: string | RegExp,
  options?: FindOptions,
): PageMatch[] {
  return pdf.pages.flatMap(page =>
    readText(page)
      .find(query, options)
      .map(match => ({ ...match, page })),
  );
}
