import { dateOf } from "../graphics/values";
import { PdfError, reportValue, whatIs } from "../syntax/errors";
import { type ChangeKind, changesOf, madeOf } from "../syntax/options";
import type { PdfDocument } from "./document";

/**
 * The changes to the information about a document. Properties that you leave out stay as they are,
 * and `null` removes one.
 */
export interface InfoChanges {
  /**
   * The title of the document, which viewers can show instead of the file name. `null` removes it
   */
  title?: string | null | undefined;
  /** The author of the document. `null` removes it */
  author?: string | null | undefined;
  /** What the document is about, in a few words. `null` removes it */
  subject?: string | null | undefined;
  /**
   * Keywords for searching, which replace the old ones. Files store them as one text, so a keyword
   * cannot contain a comma or a semicolon. `null` or an empty list removes them
   */
  keywords?: readonly string[] | null | undefined;
  /** The program that created the content. `null` removes it */
  creator?: string | null | undefined;
  /**
   * The program that created the PDF file from the content. `createPdf()` sets it to `kradat`.
   * `null` removes it
   */
  producer?: string | null | undefined;
  /** The date when the document was created. `createPdf()` sets it. `null` removes it */
  created?: Date | null | undefined;
  /** The date of the last change. `savePdf()` does not set it. `null` removes it */
  modified?: Date | null | undefined;
}

const KINDS: { readonly [name in keyof InfoChanges]-?: ChangeKind } = {
  ...{ title: "text or nothing", author: "text or nothing", subject: "text or nothing" },
  ...{ keywords: "any or nothing", creator: "text or nothing", producer: "text or nothing" },
  ...{ created: "any or nothing", modified: "any or nothing" },
};

/** What they are called in files (Table 317) */
const NAMES = [
  ["title", "Title"],
  ["author", "Author"],
  ["subject", "Subject"],
  ["keywords", "Keywords"],
  ["creator", "Creator"],
  ["producer", "Producer"],
  ["created", "CreationDate"],
  ["modified", "ModDate"],
] as const;

/**
 * Change the information about a document, such as its title. Properties that you leave out stay as
 * they are, and `null` removes one. For other entries, use `setInfoEntry()`.
 *
 * @example
 * k.updateInfo(pdf, { title: "Water bill", author: "City works" });
 */
export function updateInfo(pdf: PdfDocument, changes: InfoChanges): void {
  const { context, info } = pdf;
  const { keywords, created, modified, ...texts } = changesOf(
    changes,
    KINDS,
    "a document",
    context,
  );
  // Everything that can be wrong comes first, so that nothing changes then
  const given = {
    ...texts,
    keywords: madeOf(keywords, words => wordsFrom(pdf, words)),
    created: madeOf(created, date => dateOf(date, context, DATE_AS_BEFORE)),
    modified: madeOf(modified, date => dateOf(date, context, DATE_AS_BEFORE)),
  };
  const entries = NAMES.flatMap(([name, entry]) =>
    given[name] === undefined ? [] : [[entry, given[name] ?? undefined] as const],
  );

  if (entries.length > 0) {
    info.write(Object.fromEntries(entries));
  }
}

const DATE_AS_BEFORE = ". Kradat keeps the old date";

/** The text that files have for them. Undefined for what is no list of texts, and null for an empty one. */
function wordsFrom({ context }: PdfDocument, keywords: readonly string[]) {
  if (!Array.isArray(keywords) || !keywords.every(keyword => typeof keyword === "string")) {
    reportValue(
      context,
      "The keywords of a document have to be a list of texts",
      ". Kradat keeps the old keywords",
    );

    return undefined;
  }

  const several = keywords.find(keyword => /[,;]/.test(keyword));

  if (several !== undefined) {
    const message = `The keyword "${several}" becomes several keywords in the file, because it contains a comma or a semicolon`;

    context.warn(new PdfError("unsupported", message), [message]);
  }

  return keywords.join(", ") || null;
}
