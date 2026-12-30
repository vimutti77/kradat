/** Extracts the text of pages, and searches in it. */

import type { PdfDocument } from "../document/document";
import type { PdfPage } from "../document/page";
import { PdfError, reportValue, whatIs } from "../syntax/errors";
import { optionsOf, reporterOf } from "../syntax/options";
import { joinAccents } from "./accents";
import type { FindTextOptions } from "./find-text";
import { matchesIn, PageText, type TextMatch } from "./page-text";
import { readGlyphs } from "./read-glyphs";

/** Options of `extractText()`. */
export interface ExtractTextOptions {
  /**
   * Whether to look for columns of text, and to read one after the other. With `false`, all text at
   * the same height is one line, which is right for tables and takes the least time. Defaults to true
   */
  detectColumns?: boolean;
}

/** Text that was found, and its page. */
export interface PageMatch extends TextMatch {
  /** Where it was found */
  readonly page: PdfPage;
}

/**
 * Extract the text that a page shows, as it is now, with the positions of all of it. Text
 * in hidden layers, form fields and other annotations is not part of it.
 *
 * @param page A page of a document, such as `pdf.pages[0]`
 */
export function extractText(page: PdfPage, options: ExtractTextOptions = {}): PageText {
  const { context } = page;
  const { detectColumns = true } = optionsOf(options, context);
  let isComplete = true;
  const text = new PageText(
    page,
    joinAccents(readGlyphs(page.shownContent, { ...page.walkOptions, fonts: context.fontCache })),
    {
      detectColumns,
      onLimit: () => {
        isComplete = false;
      },
    },
  );

  if (!isComplete) {
    const message = "A page has too many gaps in its text to look for columns in all of them";

    context.warn(
      new PdfError("unsupported", message),
      [message],
      ". Kradat reads the rest row by row, as a table. With detectColumns: false, it does that for all of the page",
    );
  }

  return text;
}

/**
 * Find a text, or all that a regular expression matches: on all pages of a document, or on one page.
 *
 * A text is also found if it goes on in the next line, with or without a hyphen, and with other quotation marks or
 * dashes. Capital letters make no difference, unless `matchCase` is set. A regular expression sees the
 * text as in the `text` of `extractText()`, with the line breaks, and also finds words that go on in the next line. It has
 * a flag for capital letters itself.
 *
 * @param from The document, or a page of it
 * @param query The text, or a regular expression
 */
export function findText(
  from: PdfDocument | PdfPage,
  query: string | RegExp,
  options?: FindTextOptions,
): PageMatch[];
/**
 * Find something in a text that was read already, such as to look for several things, or to read it
 * with options.
 *
 * @param from What `extractText()` has given
 * @param query The text, or a regular expression
 */
export function findText(
  from: PageText,
  query: string | RegExp,
  options?: FindTextOptions,
): TextMatch[];
export function findText(
  from: PdfDocument | PdfPage | PageText,
  query: string | RegExp,
  options?: FindTextOptions,
): TextMatch[] {
  if (typeof query !== "string" && !(query instanceof RegExp)) {
    reportValue(
      from instanceof PageText ? reporterOf() : from.context,
      `Nobody can look for ${whatIs(query)}, only for a text or a regular expression`,
      ". Nothing is found",
    );

    return [];
  }

  if (from instanceof PageText) {
    return matchesIn(from, query, optionsOf(options, reporterOf()));
  }

  options = optionsOf(options, from.context);

  return ("pages" in from ? from.pages : [from]).flatMap(page =>
    matchesIn(extractText(page), query, options).map(match => ({ ...match, page })),
  );
}
