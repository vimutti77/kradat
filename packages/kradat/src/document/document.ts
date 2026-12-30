import type { TextDirection } from "../fonts/bidi";
import type { PdfTag } from "../graphics/tags";
import { PdfError, wordOf, type Words } from "../syntax/errors";
import { canSet } from "../syntax/options";
import type { Permissions, Security } from "../syntax/security";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, PdfString, type PdfValue, toDict } from "../syntax/values";
import type { WriteOptions } from "../syntax/writer";
import type { DocumentContext } from "./context";
import { PdfInfo } from "./info";
import type { PdfPage } from "./page";
import type { PageLabels } from "./page-labels";
import { PageList } from "./page-list";
import type { SavePdfOptions } from "./save";
import { claimedStandards } from "./standards";

/** What files have for them (Table 150) */
const DIRECTIONS = { ltr: "L2R", rtl: "R2L" } satisfies Words<TextDirection>;

/** How a document is protected. */
export interface Protection {
  /** What everyone may do who does not know the owner password */
  readonly permissions: Readonly<Required<Permissions>>;
  /** Whether the document was opened with the owner password */
  readonly isOwner: boolean;
}

/** A PDF document. */
export class PdfDocument {
  /** What the document says about itself, such as its title */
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
  /** @internal Whether a signature is being made, which the file is waiting for */
  isSigning = false;

  /** @internal */
  constructor(
    /** @internal */
    readonly context: DocumentContext,
  ) {
    const { catalog } = this;
    const { objects } = context;

    this.info = new PdfInfo(objects, catalog, context);
    this.security = objects.security;
    this.list = new PageList(context, catalog);
    context.list = this.list;
    context.info = this.info;
  }

  /**
   * All objects of the document, for what Kradat does not cover. After you have drawn something, get
   * it again: that brings the objects up to date.
   */
  get objects(): ObjectStore {
    this.context.settle();

    return this.context.objects;
  }

  /** The dictionary that everything else in the document hangs on. */
  get catalog(): PdfDict {
    const catalog = this.context.objects.trailer.dict("Root");

    if (!catalog) {
      throw new PdfError("invalid-file", "The document has no catalog");
    }

    return catalog;
  }

  /** All pages, in their order. Change it with `addPage()`, `movePage()` and `removePage()`. */
  get pages(): readonly PdfPage[] {
    return this.list.share();
  }

  /** The language of the text, such as `th` or `en-US`. Screen readers need it. */
  get language(): string | undefined {
    return this.catalog.text("Lang");
  }

  set language(value: string | undefined) {
    if (!canSet(value, "text or nothing", "language of a document", this.context)) {
      return;
    }

    this.catalog.set("Lang", value === undefined ? undefined : PdfString.ofText(value));
  }

  /**
   * Whether most of the text is read from left to right, or from right to left. Viewers show
   * pages side by side in that order, and Chrome needs it to copy Arabic and Hebrew. Lines of
   * text find their direction without it.
   */
  get direction(): TextDirection | undefined {
    const direction = this.catalog.dict("ViewerPreferences")?.name("Direction");

    return direction === "R2L" ? "rtl" : direction === "L2R" ? "ltr" : undefined;
  }

  set direction(value: TextDirection | undefined) {
    const name = "direction of a document";
    const direction = wordOf(DIRECTIONS, value, name, this.context, ". It stays as it was");

    // Nothing takes it away, and a word that is none does not
    if (direction === undefined && value !== undefined) {
      return;
    }

    const preferences = this.catalog.dict("ViewerPreferences") ?? new PdfDict();

    preferences.set("Direction", direction && PdfName.of(DIRECTIONS[direction]));

    if (!this.catalog.has("ViewerPreferences") && direction) {
      this.catalog.set("ViewerPreferences", preferences);
    }
  }

  /**
   * How viewers number the pages, such as with "i, ii, iii" in front of the first chapter. Empty
   * if they count from 1. A page has its number as `label`.
   *
   * They stay right when pages are added, moved or removed.
   */
  get pageLabels(): ReadonlyArray<Readonly<Required<PageLabels>>> {
    return this.list.numbers.all;
  }

  set pageLabels(labels: readonly PageLabels[]) {
    this.list.numbers.all = labels;
  }

  /**
   * Whether the document has tags. Then what is drawn on its pages gets one too, also if the
   * document was loaded.
   */
  get tagged(): boolean {
    return this.context.tags !== undefined;
  }

  /**
   * What all tags are in. Add some yourself for what is drawn in several parts, and if it should be
   * read in another order than it is drawn in.
   */
  get tags(): PdfTag {
    const { tags } = this.context;

    if (!tags) {
      throw new PdfError(
        "invalid-use",
        "The document has no tags. Make it with createPdf({ tagged: true })",
      );
    }

    return tags.root;
  }

  /**
   * The standards that the file says it follows, such as `PDF/A-3u`. For a file that you have
   * opened, that does not mean that it is true.
   *
   * `setTargetStandards()` makes documents that follow them. After `savePdf()`, this has those that the
   * document has reached.
   */
  get standards(): readonly string[] {
    return claimedStandards(this.info);
  }

  /** Whether and how the document is protected with passwords. */
  get protection(): Protection | undefined {
    return (
      this.security && { permissions: this.security.permissions, isOwner: this.security.isOwner }
    );
  }

  /** Whether the document has a signature, which a complete rewrite would break. */
  get isSigned(): boolean {
    // Every signature is in a field, and this is said here for all of them (12.7.2)
    const form = this.catalog.dict("AcroForm");

    return ((form?.number("SigFlags") ?? 0) & 1) === 1 && hasSignature(form?.array("Fields") ?? []);
  }

  /** Whether `savePdf()` can write the changes behind the original file, with `incremental: true`. */
  get canSaveIncrementally(): boolean {
    const { isCleaned, objects } = this.context;

    return (
      objects.source?.xrefStart !== undefined && this.security === objects.security && !isCleaned
    );
  }

  /** The version of PDF that the file says it has. */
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
