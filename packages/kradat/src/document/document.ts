import type { TextDirection } from "../fonts/bidi";
import type { PdfTag } from "../graphics/tags";
import { PdfError } from "../syntax/errors";
import type { Permissions, Security } from "../syntax/security";
import type { ObjectStore, SourceFile } from "../syntax/store";
import { type PdfDict, type PdfValue, toDict } from "../syntax/values";
import type { WriteOptions } from "../syntax/writer";
import type { DocumentContext } from "./context";
import { PdfInfo } from "./info";
import type { PdfPage } from "./page";
import type { PageLabels } from "./page-labels";
import { PageList } from "./page-list";
import type { SavePdfOptions } from "./save";
import { claimedStandards } from "./standards";

/** The protection of a document */
export interface Protection {
  /** What people may do without the owner password */
  readonly permissions: Readonly<Required<Permissions>>;
  /** Whether the document was opened with the owner password */
  readonly isOwner: boolean;
}

/** A PDF document */
export class PdfDocument {
  /** Information about the document, such as its title */
  readonly info: PdfInfo;
  /** @internal */
  readonly list: PageList;
  /** @internal Differs from that of the file after `protectPdf()` and `unprotectPdf()` */
  security: Security | undefined;
  /**
   * @internal Looks whether the document still follows the standards that it says it does. Gives how
   * it has to be written for that. Undefined if it says nothing
   */
  followStandards: ((options: SavePdfOptions) => WriteOptions) | undefined;
  /** @internal The pages that `removePage()` has removed, by their references */
  readonly removedPages = new Map<PdfValue | undefined, PdfPage>();
  /**
   * @internal Leaves out what is left of them when the document is saved, and tells what leads to them, because an app can
   * still change that until then. Only `removePage()` brings it, so that apps without it are smaller
   */
  finishRemoval: ((pdf: PdfDocument, incremental: boolean) => void) | undefined;
  /** @internal Lets links with the number of a page lead to the page. Only files that were loaded can have some */
  nameNumberedPages: ((pdf: PdfDocument) => void) | undefined;
  /**
   * @internal Tells of changes that the signatures do not allow. Only files that were loaded or signed can have some, so
   * that apps without them are smaller
   */
  tellRefusedChanges: ((pdf: PdfDocument, file: SourceFile) => void) | undefined;
  /** @internal Whether a signature is being made, which the file is waiting for */
  isSigning = false;

  /** @internal */
  constructor(
    /** @internal */
    readonly context: DocumentContext,
  ) {
    const { catalog } = this;
    const { objects } = context;

    this.info = new PdfInfo(objects, catalog);
    this.security = objects.security;
    this.list = new PageList(context, catalog);
    context.list = this.list;
    context.info = this.info;
  }

  /**
   * All raw objects of the document, for everything that Kradat does not cover. After you draw
   * something, read this property again, which updates the objects.
   */
  get objects(): ObjectStore {
    this.context.settle();

    return this.context.objects;
  }

  /** The dictionary at the root of the document */
  get catalog(): PdfDict {
    const catalog = this.context.objects.trailer.dict("Root");

    if (!catalog) {
      throw new PdfError("invalid-file", "The document has no catalog");
    }

    return catalog;
  }

  /**
   * All pages, in their order. To change them, use `addPage()`, `movePage()` and `removePage()`.
   */
  get pages(): readonly PdfPage[] {
    return this.list.share();
  }

  /**
   * The language of the text, such as `th` or `en-US`. Screen readers need it to pronounce the
   * text.
   */
  get language(): string | undefined {
    return this.catalog.text("Lang");
  }

  /**
   * Whether most of the text runs from left to right, or from right to left. Viewers use it to show
   * pages side by side, and Chrome needs it to copy Arabic and Hebrew. Lines of text find their own
   * direction.
   */
  get direction(): TextDirection | undefined {
    const direction = this.catalog.dict("ViewerPreferences")?.name("Direction");

    return direction === "R2L" ? "rtl" : direction === "L2R" ? "ltr" : undefined;
  }

  /**
   * The page labels: how viewers number the pages, such as "i, ii, iii" before the first chapter.
   * Empty if the numbers start at 1. The number of a single page is its `label`.
   *
   * The labels stay correct when you add, move or remove pages.
   */
  get pageLabels(): ReadonlyArray<Readonly<Required<PageLabels>>> {
    return this.list.numbers.all;
  }

  /**
   * Whether the document has tags. If it does, everything that you draw on its pages gets a tag
   * too, even if you opened the document from a file.
   */
  get tagged(): boolean {
    return this.context.tags !== undefined;
  }

  /**
   * The tag that contains all others. Add your own tags to draw one paragraph in several parts, or
   * to change the reading order.
   */
  get tags(): PdfTag {
    const { tags } = this.context;

    if (!tags) {
      throw new PdfError(
        "invalid-use",
        "The document has no tags. Create it with createPdf({ tagged: true })",
      );
    }

    return tags.root;
  }

  /**
   * The standards that the file declares, such as `PDF/A-3u`. For a file that you opened, this does
   * not prove that the file follows them.
   *
   * To make a document that follows a standard, use `setTargetStandards()`. After `savePdf()`, this
   * lists the standards that the document follows.
   */
  get standards(): readonly string[] {
    return claimedStandards(this.info);
  }

  /** The protection of the document with passwords. Undefined if it has none. */
  get protection(): Protection | undefined {
    return (
      this.security && { permissions: this.security.permissions, isOwner: this.security.isOwner }
    );
  }

  /** Whether the document has a signature. Writing a completely new file would break it. */
  get isSigned(): boolean {
    // Every signature is in a field, and this is said here for all of them (12.7.2)
    const form = this.catalog.dict("AcroForm");

    return ((form?.number("SigFlags") ?? 0) & 1) === 1 && hasSignature(form?.array("Fields") ?? []);
  }

  /**
   * Whether `savePdf()` can add the changes at the end of the original file, with `incremental:
   * true`.
   */
  get canSaveIncrementally(): boolean {
    const { isCleaned, objects } = this.context;

    return (
      objects.source?.xrefStart !== undefined && this.security === objects.security && !isCleaned
    );
  }

  /** The PDF version of the file, such as `1.7` */
  get version(): string {
    const { source } = this.objects;
    const header = source
      ? /^%PDF-(\d\.\d)/.exec(String.fromCharCode(...source.bytes.subarray(0, 8)))?.[1]
      : undefined;
    const version = this.catalog.name("Version") ?? "";

    // The catalog can raise it, for updates that cannot change the header
    return [header ?? "1.7", /^\d\.\d$/.test(version) ? version : "1.0"].toSorted()[1];
  }
}

/** Whether one of the fields, or one below them, has a signature as its value. */
function hasSignature(fields: readonly PdfValue[]): boolean {
  // Each only once: in damaged files, several fields can have the same ones below them
  const all = new Set(fields.map(toDict));

  for (const field of all) {
    if (field?.dict("V")?.has("ByteRange")) {
      return true;
    }

    field?.array("Kids")?.forEach(kid => all.add(toDict(kid)));
  }

  return false;
}
