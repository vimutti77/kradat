import { formOf } from "../forms/form";
import { needKind, optionsOf, reporterOf } from "../syntax/options";
import {
  addPagesFrom,
  type AddPagesFromOptions,
  copyPages,
  type Lost,
  warnOfLost,
} from "./add-pages-from";
import { createPdf, type CreatePdfOptions } from "./create";
import { PdfDocument } from "./document";
import { FreeNames } from "./free-names";
import { loadPdf } from "./load";

export interface MergePdfsOptions
  extends
    Pick<AddPagesFromOptions, "continuePageLabels" | "mergeFields">,
    Pick<CreatePdfOptions, "onError" | "onWarning"> {
  /**
   * Whether the tags for screen readers come along. Defaults to true. With `false`, the file is
   * smaller
   */
  keepTags?: boolean;
}

export interface ExtractPagesOptions extends Pick<CreatePdfOptions, "onError" | "onWarning"> {
  /** Whether viewers show the same numbers as before for the pages. Defaults to true */
  keepPageLabels?: boolean;
  /**
   * Whether the tags for screen readers come along. Defaults to true. With `false`, the file is
   * smaller
   */
  keepTags?: boolean;
}

/**
 * Make one document of several. Each keeps the numbers that viewers show for its pages, if one of
 * them has others than 1, 2, 3. With `continuePageLabels`, the others go on with those of the
 * first. Pictures and fonts that are the same in several of them are in it only once.
 *
 * If one of them has tags for screen readers, the document has them too. Pages without any are left
 * out by screen readers, so there is a warning that says which.
 *
 * @param sources Files, or documents that are open, in this order
 */
export function mergePdfs(
  sources: ReadonlyArray<PdfDocument | Uint8Array | ArrayBuffer>,
  options: MergePdfsOptions = {},
): PdfDocument {
  const {
    continuePageLabels = false,
    mergeFields,
    keepTags = true,
    onError,
    onWarning,
  } = optionsOf(options, reporterOf(options));
  needKind(sources, "list", "documents to merge");

  const documents = sources.map(source =>
    source instanceof PdfDocument ? source : loadPdf(source),
  );
  const tagged = keepTags && documents.some(document => document.tagged);
  const languages = new Set(documents.map(mainLanguageOf));
  const pdf = createPdf({ tagged, onError, onWarning });
  const lost: Lost = { untagged: [], uncalculated: [] };
  const names = new FreeNames(formOf(pdf.context).objects);

  // Tags can say that a part is in another language
  if (tagged || languages.size === 1) {
    pdf.language = [...languages].find(language => language !== undefined);
  }

  for (const [i, document] of documents.entries()) {
    copyPages(
      pdf,
      document,
      { continuePageLabels: continuePageLabels && i > 0, mergeFields },
      lost,
      names,
    );
  }

  warnOfLost(pdf, lost);

  return pdf;
}

/**
 * Make a new document from some of the pages. Page 5 of a book with numbers of its own stays page
 * 5 for viewers. With `keepPageLabels: false`, it is page 1.
 *
 * @param pages The places of the pages to take, in this order: 0 is the first one
 */
export function extractPages(
  pdf: PdfDocument,
  pages: readonly number[],
  options: ExtractPagesOptions = {},
): PdfDocument {
  const {
    keepPageLabels = true,
    keepTags = true,
    onError,
    onWarning,
  } = optionsOf(options, reporterOf(options));
  needKind(pages, "list", "pages to extract");

  const extract = createPdf({ tagged: keepTags && pdf.tagged, onError, onWarning });

  extract.language = mainLanguageOf(pdf);

  // Nothing is in front of them, so that going on means to begin with 1
  addPagesFrom(extract, pdf, { pages, continuePageLabels: !keepPageLabels });

  return extract;
}

/** The language of a document, or that of all of its tags */
const mainLanguageOf = ({ language, context }: PdfDocument): string | undefined =>
  language ?? context.tags?.language;
