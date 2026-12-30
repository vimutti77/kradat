import { dateOf } from "../graphics/values";
import { PdfError, reportValue, whatIs } from "../syntax/errors";
import { type ChangeKind, changesOf, madeOf } from "../syntax/options";
import type { PdfDocument } from "./document";

/** What to change of the information about a document. What you leave out stays as it is, and `null` takes it away. */
export interface InfoChanges {
  /** The title of the document, which viewers can show instead of the name of the file. With `null`, it has none */
  title?: string | null | undefined;
  /** Who wrote it. With `null`, nobody is named */
  author?: string | null | undefined;
  /** What it is about, in a few words. With `null`, it does not say it */
  subject?: string | null | undefined;
  /**
   * Words to find it by, which take the place of the old ones. Files have them as one text, so none of them can have a
   * comma or a semicolon. With `null` or an empty list, there are none
   */
  keywords?: readonly string[] | null | undefined;
  /** The program that the content was made with. With `null`, the document does not say it */
  creator?: string | null | undefined;
  /** The program that made the PDF out of it. `createPdf()` says `kradat`. With `null`, the document does not say it */
  producer?: string | null | undefined;
  /** When the document was made. `createPdf()` says when that was. With `null`, the document does not say it */
  created?: Date | null | undefined;
  /** When the document was changed for the last time. `savePdf()` does not set it. With `null`, the document does not say it */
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
 * Change what a document says about itself, such as its title. What you leave out stays as it is, and `null` takes
 * something away. For other entries, there is `setInfoEntry()`.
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

const DATE_AS_BEFORE = ". The date stays as it was";

/** The text that files have for them. Undefined for what is no list of texts, and null for an empty one. */
function wordsFrom({ context }: PdfDocument, keywords: readonly string[]) {
  if (!Array.isArray(keywords) || !keywords.every(keyword => typeof keyword === "string")) {
    reportValue(
      context,
      "The keywords of a document have to be a list of texts",
      ". They stay as they were",
    );

    return undefined;
  }

  const several = keywords.find(keyword => /[,;]/.test(keyword));

  if (several !== undefined) {
    const message = `The keyword "${several}" is several ones in a file, because a comma or a semicolon is between them`;

    context.warn(new PdfError("unsupported", message), [message]);
  }

  return keywords.join(", ") || null;
}
