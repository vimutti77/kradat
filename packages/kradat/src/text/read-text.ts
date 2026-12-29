/**
 * Reads the text of pages. These are functions and not methods of the page, so that bundlers leave them
 * out of apps that do not read.
 */

import type { PdfDocument } from "../document/document";
import type { PdfPage } from "../document/page";
import { reportValue } from "../syntax/errors";
import { joinAccents } from "./accents";
import type { FindOptions } from "./find-text";
import { matchesIn, PageText, type TextMatch } from "./page-text";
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
 * Find a text, or all that a regular expression matches: on all pages of a document, or on one page.
 *
 * A text is also found if it goes on in the next line, and with other quotation marks or dashes.
 * Capital letters make no difference, unless `matchCase` is set. A regular expression sees the
 * text as in the `text` of `readText()`, with the line breaks.
 *
 * @param from The document, or a page of it
 * @param query The text, or a regular expression
 */
export function findText(
  from: PdfDocument | PdfPage,
  query: string | RegExp,
  options?: FindOptions,
): PageMatch[];
/**
 * Find something in a text that was read already, such as to look for several things, or to read it
 * with options.
 *
 * @param from What `readText()` has given
 */
export function findText(
  from: PageText,
  query: string | RegExp,
  options?: FindOptions,
): TextMatch[];
export function findText(
  from: PdfDocument | PdfPage | PageText,
  query: string | RegExp,
  options?: FindOptions,
): TextMatch[] {
  if (from instanceof PageText) {
    return matchesIn(from, query, options);
  }

  return ("pages" in from ? from.pages : [from]).flatMap(page =>
    matchesIn(readText(page), query, options).map(match => ({ ...match, page })),
  );
}
