/** Extracts the text of pages, and searches in it. */

import type { PdfDocument } from "../document/document";
import type { PdfPage } from "../document/page";
import { PdfError, reportValue, whatIs } from "../syntax/errors";
import { optionsOf, reporterOf } from "../syntax/options";
import { joinAccents } from "./accents";
import type { FindTextOptions } from "./find-text";
import { matchesIn, PageText, type TextMatch } from "./page-text";
import { readGlyphs } from "./read-glyphs";

/** The options of `extractText()` */
export interface ExtractTextOptions {
  /**
   * Whether to detect columns, and to read one after the other. With `false`, all text at the same
   * height is one line, which is right for tables, and the fastest way. Defaults to true
   */
  detectColumns?: boolean;
}

/** A match, and its page */
export interface PageMatch extends TextMatch {
  /** The page of the match */
  readonly page: PdfPage;
}

/**
 * Extract the text that a page shows, with its positions. This includes text that you have just
 * drawn. Text in hidden layers, form fields and other annotations is left out.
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
    const message = "The text of a page has too many gaps to look for columns in all of them";

    context.warn(
      new PdfError("unsupported", message),
      [message],
      ". Kradat reads the rest row by row, as a table. With detectColumns: false, it does that for the whole page",
    );
  }

  return text;
}

/**
 * Find a text, or all matches of a regular expression, in a document or on one page.
 *
 * The search also finds text that continues on the next line, with or without a hyphen, and text
 * with other quotation marks or dashes. It ignores case, unless you set `matchCase`.
 *
 * A regular expression searches the `text` of `extractText()`, with its line breaks. It also finds
 * words that continue on the next line. To ignore case, use its flag `i`.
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
 * Search in text that you have already extracted, for example to search for several things, or to
 * use other options.
 *
 * @param from The result of `extractText()`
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
      `The query has to be a text or a regular expression, and cannot be ${whatIs(query)}`,
      ". Kradat finds nothing",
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
