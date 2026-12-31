import type { ObjectCopier } from "../syntax/copy";
import { PdfError } from "../syntax/errors";
import { needKind, optionsOf, reporterOf } from "../syntax/options";
import { PdfDict } from "../syntax/values";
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
import { copierFor } from "./layers";
import { loadPdf } from "./load";
import { updatePdf } from "./update-pdf";

export interface MergePdfsOptions
  extends
    Pick<AddPagesFromOptions, "continuePageLabels" | "keepPieceInfo" | "mergeFields">,
    Omit<CreatePdfOptions, "tagged"> {
  /**
   * Whether to keep the tags for screen readers. Defaults to true. With `false`, the file is
   * smaller
   */
  keepTags?: boolean;
}

/** The options of `createPdf()` default to those of the document that the pages come from */
export interface ExtractPagesOptions
  extends Pick<AddPagesFromOptions, "keepPieceInfo">, Omit<CreatePdfOptions, "tagged"> {
  /**
   * Whether the pages keep the numbers that viewers show, if the document has page labels. Defaults
   * to true
   */
  keepPageLabels?: boolean;
  /**
   * Whether to keep the tags for screen readers. Defaults to true. With `false`, the file is
   * smaller
   */
  keepTags?: boolean;
  /**
   * Whether to keep the `ViewerPreferences`: how viewers show and print the document, such as on both sides of the
   * paper. Defaults to true
   */
  keepViewerPreferences?: boolean;
  /**
   * Whether to keep the `OutputIntents`: the color profile of the paper or screen that the document is made for. Print
   * shops and PDF/A need it. Defaults to true
   */
  keepOutputIntents?: boolean;
}

/**
 * Merge several documents into one.
 *
 * - **Page numbers:** if one of the documents has page labels, all pages keep the numbers that
 *   viewers show. With `continuePageLabels`, they continue the numbers of the first document.
 * - **Pictures and fonts** that several documents contain are stored only once.
 * - **Tags:** if one of the documents has tags for screen readers, the merged document has them
 *   too. Screen readers skip pages without tags, so there is a warning that lists these pages.
 * - **Form fields and attachments** get another name if theirs is already taken, with a warning.
 *   With `mergeFields`, fields with the same name become one field.
 *
 * @param sources Files, or open documents, in this order
 */
export function mergePdfs(
  sources: ReadonlyArray<PdfDocument | Uint8Array | ArrayBuffer>,
  options: MergePdfsOptions = {},
): PdfDocument {
  const {
    continuePageLabels = false,
    keepPieceInfo,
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
    warnOfDifferent(pdf, "direction", "none, which means left to right");
  }

  const added = documents.map((document, i) =>
    copyPages(
      pdf,
      document,
      { continuePageLabels: continuePageLabels && i > 0, keepPieceInfo, mergeFields },
      lost,
      names,
    ),
  );

  warnOfLost(pdf, lost);
  warnOfRenamed(pdf, added);

  return pdf;
}

/**
 * Make a new document from some of the pages. If the document has page labels, page 5 is still page
 * 5 for viewers. With `keepPageLabels: false`, it is page 1.
 *
 * The settings for viewing and printing stay, and the color profile of the output too. The page that viewers open first does not.
 *
 * The new document has no password, so protect it with `protectPdf()` if you need one. It also has
 * no `info` such as the title, because that is about the whole document.
 *
 * @param pages The indexes of the pages, in this order. The first page is 0
 */
export function extractPages(
  pdf: PdfDocument,
  pages: readonly number[],
  options: ExtractPagesOptions = {},
): PdfDocument {
  const { given } = pdf.context;
  const {
    keepPageLabels = true,
    keepPieceInfo,
    keepTags = true,
    keepViewerPreferences = true,
    keepOutputIntents = true,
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
  const added = addPagesFrom(extract, pdf, {
    ...{ pages, keepPieceInfo },
    continuePageLabels: !keepPageLabels,
  });

  const copier = copierFor(pdf.context, extract.context, keepPieceInfo);

  if (keepViewerPreferences) {
    copyPreferences(pdf, extract, pages, copier);
  }

  if (keepOutputIntents) {
    const intents = pdf.catalog.array("OutputIntents");

    extract.catalog.set("OutputIntents", intents && copier.copy(intents));
  }

  warnOfRenamed(extract, [added]);

  return extract;
}

/** All that the standard has (ISO 32000-2, 12.2), because nobody knows what else a file can have there */
const PREFERENCES = [
  ...["HideToolbar", "HideMenubar", "HideWindowUI", "FitWindow", "CenterWindow", "DisplayDocTitle"],
  ...["NonFullScreenPageMode", "ViewArea", "ViewClip", "PrintArea", "PrintClip", "PrintScaling"],
  ...["Duplex", "PickTrayByPDFSize", "NumCopies", "Enforce"],
];

/** Copy how viewers show and print a document. The direction is always copied, because the pages are made for it. */
function copyPreferences(
  source: PdfDocument,
  target: PdfDocument,
  pages: readonly number[],
  copier: ObjectCopier,
): void {
  const from = source.catalog.dict("ViewerPreferences");

  if (!from || from.size === 0) {
    return;
  }

  const to = target.catalog.dict("ViewerPreferences") ?? new PdfDict();

  for (const key of PREFERENCES) {
    if (from.has(key)) {
      to.set(key, copier.copy(from.raw(key) ?? null));
    }
  }

  const printed = printedPages(from.numbers("PrintPageRange") ?? [], pages);

  to.set("PrintPageRange", printed.length > 0 ? printed : undefined);
  target.catalog.set("ViewerPreferences", to);
}

/** The first and the last page of each range that is printed, where the pages are now. The first page is 1. */
function printedPages(ranges: readonly number[], pages: readonly number[]): number[] {
  const left: number[] = [];

  for (const [i, page] of pages.entries()) {
    const isPrinted = ranges.some(
      (first, at) => at % 2 === 0 && first <= page + 1 && page + 1 <= ranges[at + 1],
    );

    if (isPrinted && left.at(-1) === i) {
      left[left.length - 1]++;
    } else if (isPrinted) {
      left.push(i + 1, i + 1);
    }
  }

  return left;
}

/** Tell that nothing says it for all pages of the new document, because the others do not say the same. */
function warnOfDifferent(pdf: PdfDocument, what: "language" | "direction", instead: string): void {
  const message = `The documents do not have the same ${what}, so the new document has ${instead}. To set one for all pages, use updatePdf()`;

  pdf.context.warn(new PdfError("invalid-use", message), [message]);
}

/** The language of a document, or that of all of its tags */
const mainLanguageOf = ({ language, context }: PdfDocument): string | undefined =>
  language ?? context.tags?.language;
