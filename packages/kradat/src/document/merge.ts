import { PdfError } from "../syntax/errors";
import { needKind, optionsOf, reporterOf } from "../syntax/options";
import {
  addPagesFrom,
  type AddPagesFromOptions,
  copyPages,
  nothingLost,
  warnOfLost,
  warnOfRenamed,
} from "./add-pages-from";
import { createPdf, type CreatePdfOptions } from "./create";
import { PdfDocument } from "./document";
import { namesForCopies } from "./free-names";
import { loadPdf } from "./load";
import { updatePdf } from "./update-pdf";

export interface MergePdfsOptions
  extends
    Pick<AddPagesFromOptions, "continuePageLabels" | "mergeFields">,
    Omit<CreatePdfOptions, "tagged"> {
  /**
   * Whether the tags for screen readers come along. Defaults to true. With `false`, the file is
   * smaller
   */
  keepTags?: boolean;
}

/** What `createPdf()` takes as well is as for the document that the pages come from, if it is not given. */
export interface ExtractPagesOptions extends Omit<CreatePdfOptions, "tagged"> {
  /**
   * Whether viewers show the same numbers as before for the pages, if the document has others than 1, 2, 3. Defaults to
   * true
   */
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
 * Form fields and attachments get another name if theirs is taken, and there is a warning too. With `mergeFields`,
 * fields with the same name become one.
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
    ...settings
  } = optionsOf(options, reporterOf(options));
  const { onError, onWarning } = settings;

  needKind(sources, "list", "documents to merge");

  const documents = sources.map(source =>
    source instanceof PdfDocument ? source : loadPdf(source, { onError, onWarning }),
  );
  const tagged = keepTags && documents.some(document => document.tagged);
  const languages = new Set(documents.map(mainLanguageOf));
  const pdf = createPdf({ ...settings, tagged });
  const lost = nothingLost();
  const names = namesForCopies(pdf);

  // Tags can say that a part is in another language
  if (tagged || languages.size === 1) {
    updatePdf(pdf, { language: [...languages].find(language => language !== undefined) });
  } else if (languages.size > 1) {
    warnOfDifferent(pdf, "language", "none");
  }

  const directions = new Set(documents.map(({ direction }) => direction));

  if (directions.size === 1) {
    const [direction] = directions;

    updatePdf(pdf, { direction });
  } else if (directions.has("rtl")) {
    warnOfDifferent(pdf, "direction", "none, which is from left to right");
  }

  const added = documents.map((document, i) =>
    copyPages(
      pdf,
      document,
      { continuePageLabels: continuePageLabels && i > 0, mergeFields },
      lost,
      names,
    ),
  );

  warnOfLost(pdf, lost);
  warnOfRenamed(pdf, added);

  return pdf;
}

/**
 * Make a new document from some of the pages. Page 5 of a book with numbers of its own stays page
 * 5 for viewers. With `keepPageLabels: false`, it is page 1.
 *
 * Passwords do not come along: give the new document its own with `protectPdf()`. The `info` with the title does
 * not either, because that is about all of the pages.
 *
 * @param pages The places of the pages to take, in this order: 0 is the first one
 */
export function extractPages(
  pdf: PdfDocument,
  pages: readonly number[],
  options: ExtractPagesOptions = {},
): PdfDocument {
  const { given } = pdf.context;
  const {
    keepPageLabels = true,
    keepTags = true,
    plugins = given.plugins,
    onError = given.onError,
    onWarning = given.onWarning,
    autoTag = given.autoTag,
    linkStyle = given.linkStyle,
  } = optionsOf(options, reporterOf({ ...given, ...options }));
  needKind(pages, "list", "pages to extract");

  const extract = createPdf({
    ...{ plugins, onError, onWarning, autoTag, linkStyle },
    tagged: keepTags && pdf.tagged,
  });

  updatePdf(extract, { language: mainLanguageOf(pdf), direction: pdf.direction });

  // Nothing is in front of them, so that going on means to begin with 1
  const added = addPagesFrom(extract, pdf, { pages, continuePageLabels: !keepPageLabels });

  warnOfRenamed(extract, [added]);

  return extract;
}

/** Tell that nothing says it for all pages of the new document, because the others do not say the same. */
function warnOfDifferent(pdf: PdfDocument, what: "language" | "direction", instead: string): void {
  const message = `The documents do not have the same ${what}, so the new one has ${instead}. If one fits all pages, set it with updatePdf()`;

  pdf.context.warn(new PdfError("invalid-use", message), [message]);
}

/** The language of a document, or that of all of its tags */
const mainLanguageOf = ({ language, context }: PdfDocument): string | undefined =>
  language ?? context.tags?.language;
