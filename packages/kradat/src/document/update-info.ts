import { dateOf } from "../graphics/values";
import { PdfError, reportValue, whatIs } from "../syntax/errors";
import { type ChangeKind, changesOf } from "../syntax/options";
import type { PdfDocument } from "./document";

/** What to change of the information about a document. What you leave out stays as it is, and `null` takes it away. */
export interface InfoChanges {
  /** The title of the document, which viewers can show instead of the name of the file */
  title?: string | null | undefined;
  /** Who wrote it */
  author?: string | null | undefined;
  /** What it is about */
  subject?: string | null | undefined;
  /**
   * Words to find it by, which take the place of the old ones. Files have them as one text, so none of them can have a
   * comma or a semicolon
   */
  keywords?: readonly string[] | null | undefined;
  /** The program that the content was made with */
  creator?: string | null | undefined;
  /** The program that made the PDF out of it. `createPdf()` says `kradat` */
  producer?: string | null | undefined;
  /** When the document was made. `createPdf()` says when that was */
  created?: Date | null | undefined;
  /** When the document was changed for the last time. `savePdf()` does not set it */
  modified?: Date | null | undefined;
}

const KINDS: { readonly [name in keyof InfoChanges]-?: ChangeKind } = {
  ...{ title: "text or nothing", author: "text or nothing", subject: "text or nothing" },
  ...{ keywords: "any or nothing", creator: "text or nothing", producer: "text or nothing" },
  ...{ created: "any or nothing", modified: "any or nothing" },
};

/** What they are called in files (Table 317) */
const NAMES = {
  ...{ title: "Title", author: "Author", subject: "Subject", keywords: "Keywords" },
  ...{ creator: "Creator", producer: "Producer" },
  ...{ created: "CreationDate", modified: "ModDate" },
} as const satisfies Record<keyof InfoChanges, string>;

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
    keywords: keywords ? wordsFrom(pdf, keywords) : keywords,
    created: created ? dateOf(created, context, DATE_AS_BEFORE) : created,
    modified: modified ? dateOf(modified, context, DATE_AS_BEFORE) : modified,
  };
  const names = (Object.keys(NAMES) as Array<keyof typeof NAMES>).filter(
    name => given[name] !== undefined,
  );

  if (names.length > 0) {
    info.write(Object.fromEntries(names.map(name => [NAMES[name], given[name] ?? undefined])));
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
