import type { TextDirection } from "../fonts/bidi";
import { PdfForm } from "../forms/form";
import { findNoPlace } from "../graphics/content";
import { PdfStamp } from "../graphics/stamp";
import type { PdfTag } from "../graphics/tags";
import {
  layoutText,
  type TextContent,
  type TextLayout,
  type TextLinkStyle,
  type TextOptions,
} from "../graphics/text-layout";
import type { PdfPlugin } from "../plugins/plugins";
import { plainBytes, randomBytes } from "../syntax/bytes";
import { PdfError, reportValue } from "../syntax/errors";
import { type EncryptOptions, type Permissions, Security } from "../syntax/security";
import { ObjectStore } from "../syntax/store";
import {
  deref,
  PdfDict,
  PdfName,
  type PdfRef,
  PdfString,
  type PdfValue,
  toDict,
} from "../syntax/values";
import { writeFile, writeUpdate, type WrittenFile } from "../syntax/writer";
import type { FindOptions } from "../text/find-text";
import type { TextMatch } from "../text/page-text";
import { type AddedPages, addPagesFrom, type AddPagesFromOptions } from "./add-pages-from";
import { PdfAttachments } from "./attachments";
import { PdfBookmarks } from "./bookmarks";
import { DocumentContext } from "./context";
import { PdfInfo } from "./info";
import { PdfLayers } from "./layers";
import { moveTags } from "./order-tags";
import { PdfPage, type Rotation } from "./page";
import { type PageLabels, PageNumbers } from "./page-labels";
import { type PageSize, sizeOf } from "./page-size";
import { PageTree } from "./page-tree";
import { saveSigned, type SignatureOptions, type SignBytes } from "./save-signed";
import {
  type CheckedDocument,
  claimedStandards,
  claimStandards,
  isArchive,
  type PdfStandard,
  type StandardCheck,
  standardError,
} from "./standards";

/** More are too many for a message */
const MAX_PARTS = 10;

export interface CreateOptions {
  /** What other packages add, such as writing systems and image formats */
  plugins?: readonly PdfPlugin[];
  /**
   * Decides about what is not as you want it, but is no reason to stop for Kradat: letters that no
   * font has, or whose writing system needs a plugin, what a standard such as PDF/A does not allow,
   * tags in the wrong place, images that cannot be read, and links in comments. Throw the error to
   * stop. Otherwise, the letters are boxes, or without the rules of their writing system, the file
   * does not say that it follows the standard, the tags stay where they are, the images have no file,
   * and the links are only text.
   *
   * Without it, that is an error if `NODE_ENV` is `development` or `test`, and otherwise a warning
   * in the console.
   */
  onError?: (error: PdfError) => void;
  /**
   * Whether the document says what each part of a page is, such as a title or a paragraph, so that
   * screen readers can read it. See `tags`. Defaults to false
   */
  tagged?: boolean;
  /**
   * Whether what you draw on a document that has tags gets some too, also if you do not say which:
   * text is a paragraph then. Defaults to `true`. With `false`, screen readers leave out what you
   * draw without a `tag`. A document without tags stays without them.
   */
  autoTag?: boolean;
  /**
   * How text with a `link` looks. Defaults to `auto`, which is blue and underlined. With `false`, it
   * looks like any other text, and with `{ color, underline, … }` as you say. A text or a part of it
   * can say something else.
   */
  linkStyle?: TextLinkStyle;
}

export interface LoadOptions extends Omit<CreateOptions, "tagged"> {
  /** The user or the owner password */
  password?: string;
}

export interface AddPageOptions {
  /** The size of the paper: a name, or a width and a height in points. Defaults to `a4` */
  size?: PageSize;
  /** Whether the longer side is at the top. Defaults to false */
  landscape?: boolean;
  /** How far viewers turn the page, clockwise, in degrees. Defaults to 0 */
  rotation?: Rotation;
  /** Where to put the page: 0 makes it the first one. Defaults to the end */
  at?: number;
  /**
   * Whether viewers number it like the page in front of it, such as "iv" after "iii". Defaults to
   * false: it takes the number of the page whose place it takes, such as "1"
   */
  continuePageLabels?: boolean;
}

export interface MergeOptions
  extends Pick<AddPagesFromOptions, "continuePageLabels">, Pick<CreateOptions, "onError"> {
  /**
   * Whether the tags for screen readers come along. Defaults to true. With `false`, the file is
   * smaller
   */
  keepTags?: boolean;
}

export interface SaveOptions {
  /**
   * Write the changes behind the original file, which stays as it is. That is fast, and
   * signatures stay valid. Without it, everything is written anew, and what nothing
   * refers to is left out.
   *
   * Defaults to true for documents with a signature, and to false for others.
   */
  incremental?: boolean;
  /** Pack objects together, for much smaller files. Defaults to true. PDF 1.4 needs false */
  objectStreams?: boolean;
}

/** Text that was found in a document. */
export interface PageMatch extends TextMatch {
  /** The page that it is on */
  readonly page: PdfPage;
}

/** How a document is protected. */
export interface Protection {
  /** What everyone may do who does not know the owner password */
  permissions: Permissions;
  /** Whether the document was opened with the owner password */
  isOwner: boolean;
}

/** A PDF document. */
export class PdfDocument {
  /** What the document says about itself, such as its title */
  readonly info: PdfInfo;
  /** The files in the document */
  readonly attachments: PdfAttachments;
  /** The bookmarks */
  readonly bookmarks: PdfBookmarks;
  /** Content that can be shown and hidden */
  readonly layers: PdfLayers;
  /** The form fields */
  readonly form: PdfForm;
  private readonly tree: PageTree;
  private readonly numbers: PageNumbers;
  private pageList: PdfPage[];
  /** Whether a caller has the list. It has to stay as it is for them, who can be going through it */
  private isListShared = false;
  /** Differs from that of the file after `protect()` and `unprotect()` */
  private security: Security | undefined;
  /** What `save()` has to check again, because the file says it */
  private followed: readonly PdfStandard[] = [];
  private standardCheck: StandardCheck | undefined;
  /** Whether a signature is being made, which the file is waiting for */
  private isSigning = false;

  private constructor(
    /** @internal */
    readonly context: DocumentContext,
  ) {
    const { catalog } = this;
    const { objects } = context;

    this.info = new PdfInfo(objects, catalog, context);
    this.attachments = new PdfAttachments(context, catalog);
    this.bookmarks = new PdfBookmarks({
      ...{ objects, catalog, pages: () => this.pages },
      report: (...about) => context.report(...about),
    });
    this.layers = new PdfLayers(context, catalog);
    this.form = new PdfForm(context);
    this.security = objects.security;
    this.tree = new PageTree(objects, catalog);
    this.pageList = this.tree.entries.map(entry => new PdfPage(this.context, entry));
    this.numbers = new PageNumbers(catalog, () => this.pageList.length);
    context.pages = () => this.pageList;
    context.tree = this.tree;
    context.form = this.form;
    context.info = this.info;
  }

  /**
   * Open a document.
   *
   * Throws a `PdfError` with the code `password` if it needs one, or another one than was given,
   * and with `invalid-file` if the file is not a PDF.
   *
   * @param file The bytes of a PDF file
   */
  static load(file: Uint8Array | ArrayBuffer, options: LoadOptions = {}): PdfDocument {
    const bytes = plainBytes(file);

    return new PdfDocument(new DocumentContext(ObjectStore.open(bytes, options), options));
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
  static merge(
    sources: ReadonlyArray<PdfDocument | Uint8Array | ArrayBuffer>,
    { continuePageLabels = false, keepTags = true, onError }: MergeOptions = {},
  ): PdfDocument {
    const documents = sources.map(source =>
      source instanceof PdfDocument ? source : PdfDocument.load(source),
    );
    const tagged = keepTags && documents.some(document => document.tagged);
    const languages = new Set(documents.map(document => document.mainLanguage));
    const pdf = PdfDocument.create({ tagged, onError });
    const untagged: number[] = [];

    // Tags can say that a part is in another language
    if (tagged || languages.size === 1) {
      pdf.language = [...languages].find(language => language !== undefined);
    }

    for (const [i, document] of documents.entries()) {
      pdf.copyPagesFrom(document, { continuePageLabels: continuePageLabels && i > 0 }, untagged);
    }

    pdf.warnOfUntagged(untagged);

    return pdf;
  }

  /** Start a new document, without any page. */
  static create({ tagged, ...options }: CreateOptions = {}): PdfDocument {
    const objects = ObjectStore.create();
    const catalog = new PdfDict({ Type: PdfName.of("Catalog") });

    objects.trailer.set("Root", objects.add(catalog));

    if (tagged) {
      catalog
        .set("MarkInfo", new PdfDict({ Marked: true }))
        .set("StructTreeRoot", objects.add(new PdfDict({ Type: PdfName.of("StructTreeRoot") })))
        // Screen readers say the title of the window first
        .set("ViewerPreferences", new PdfDict({ DisplayDocTitle: true }));
    }

    const pdf = new PdfDocument(new DocumentContext(objects, options));

    pdf.info.producer = "kradat";
    pdf.info.created = new Date();

    return pdf;
  }

  /**
   * All objects of the document, for what the other classes do not cover. After you have drawn
   * something, get it again: that brings the objects up to date.
   */
  get objects(): ObjectStore {
    this.context.settle();

    return this.store;
  }

  /** The dictionary that everything else in the document hangs on. */
  get catalog(): PdfDict {
    const catalog = this.store.trailer.dict("Root");

    if (!catalog) {
      throw new PdfError("invalid-file", "The document has no catalog");
    }

    return catalog;
  }

  /** All pages, in their order. Change it with `addPage()`, `movePage()` and `removePage()`. */
  get pages(): readonly PdfPage[] {
    this.isListShared = true;

    return this.pageList;
  }

  /** The language of the text, such as `th` or `en-US`. Screen readers need it. */
  get language(): string | undefined {
    return this.catalog.text("Lang");
  }

  set language(value: string | undefined) {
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
    const preferences = this.catalog.dict("ViewerPreferences") ?? new PdfDict();

    preferences.set("Direction", value && PdfName.of(value === "rtl" ? "R2L" : "L2R"));

    if (!this.catalog.has("ViewerPreferences") && value) {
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
    return this.numbers.all;
  }

  set pageLabels(labels: readonly PageLabels[]) {
    this.numbers.all = labels;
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
        "The document has no tags. Make it with PdfDocument.create({ tagged: true })",
      );
    }

    return tags.root;
  }

  /**
   * The standards that the document says it follows, such as `PDF/A-3u`. For a file that you have
   * opened, that does not mean that it is true.
   *
   * `verifyStandards()` of `@kradat/standards` makes documents that follow them.
   */
  get standards(): string[] {
    return claimedStandards(this.info);
  }

  /**
   * Say in the file which standards it follows: those that `check` finds nothing against. `save()`
   * asks it again, because the document can change until then. This is for `verifyStandards()` of
   * `@kradat/standards`, which knows the rules.
   *
   * @returns Those that it says now
   */
  claimStandards(standards: readonly PdfStandard[], check: StandardCheck): PdfStandard[] {
    this.context.settle();
    // Otherwise nobody would look at pages that a damaged file has, but does not list
    this.tree.repair();
    this.followed = [];

    const passed = this.checkStandards(
      standards,
      check,
      this.isUpdated,
      "\nIt does not say that it is",
    );

    this.followed = passed;
    this.standardCheck = check;

    return [...passed];
  }

  /** Add an empty page. */
  addPage(options: AddPageOptions = {}): PdfPage {
    const { at = this.pageList.length } = options;
    const { width, height } = sizeOf(options.size ?? "a4", options.landscape);
    const dict = new PdfDict({
      Type: PdfName.of("Page"),
      MediaBox: [0, 0, width, height],
      Resources: new PdfDict(),
      Rotate: options.rotation || undefined,
    });

    this.checkIndex(at, this.pageList.length);
    this.numbers.add(at, options.continuePageLabels);

    return this.insertPage(this.store.add(dict), dict, at);
  }

  /**
   * Remove a page. What only this page used is left out when the document is saved.
   *
   * @param page The page, or its place: 0 is the first one
   */
  removePage(page: PdfPage | number): void {
    const index = this.indexOf(page);
    const removed = this.pageList[index];
    const { ref } = removed;
    // Damaged files can have a page twice
    const isLast = !this.pageList.some((other, i) => i !== index && other.ref === ref);

    if (isLast && removed.dict.has("Annots")) {
      this.form.leavePage(removed);
    }

    this.numbers.remove(index);
    this.tree.remove(index);
    this.ownList().splice(index, 1);

    // Bookmarks and links can still refer to it, and would keep all of it in the file
    if (isLast) {
      this.store.remove(ref);
      this.context.tags?.removed();
    }
  }

  /**
   * Move a page. Screen readers read it there, too: its tags go with it, except for what goes on from
   * one page to another, such as a table.
   *
   * @param to The place that it has afterwards: 0 is the first one
   */
  movePage(page: PdfPage | number, to: number): void {
    const index = this.indexOf(page);

    this.checkIndex(to, this.pageList.length - 1);
    this.numbers.move(index, to);
    this.tree.insert(this.tree.remove(index), to);

    const list = this.ownList();

    list.splice(to, 0, ...list.splice(index, 1));

    if (this.context.tags && index !== to) {
      moveTags(this.context.tags, list, to);
    }
  }

  /**
   * Copy the pages of another document to this one, with their links, comments, form fields,
   * layers, bookmarks and numbers. Their tags come along if this document has tags, and the
   * attachments if all pages do. Signatures do not, because they are only valid in the document that
   * was signed.
   *
   * @param source The document to copy from, which stays as it is
   */
  addPagesFrom(source: PdfDocument, options: AddPagesFromOptions = {}): AddedPages {
    const untagged: number[] = [];
    const added = this.copyPagesFrom(source, options, untagged);

    this.warnOfUntagged(untagged);

    return added;
  }

  /** @param untagged Gets the places of pages that need tags here, and have none */
  private copyPagesFrom(
    source: PdfDocument,
    options: AddPagesFromOptions,
    untagged: number[],
  ): AddedPages {
    const { pages = [...source.pages.keys()] } = options;
    let at = options.at ?? this.pageList.length;

    this.checkIndex(at, this.pageList.length);
    pages.forEach(number => source.checkIndex(number, source.pages.length - 1));

    // From before, because a document can also get its own pages once more
    const labels = this.numbers.with(source.numbers, pages, at, options.continuePageLabels);
    const added = addPagesFrom(
      source,
      this,
      this.context.copierFrom(source.context),
      options,
      (ref, dict) => this.insertPage(ref, dict, at++),
    );

    this.numbers.all = labels;

    if (this.tagged && !source.tagged) {
      const first = at - added.pages.length;

      // Nobody misses anything on an empty page
      untagged.push(
        ...added.pages.flatMap(({ dict }, i) =>
          dict.has("Contents") || dict.has("Annots") ? [first + i] : [],
        ),
      );
    }

    return added;
  }

  /** The language of the document, or that of all of its tags */
  private get mainLanguage(): string | undefined {
    return this.language ?? this.context.tags?.language;
  }

  private warnOfUntagged(pages: readonly number[]): void {
    if (pages.length > 0) {
      const [have, them] = pages.length === 1 ? ["has", "it"] : ["have", "them"];

      this.context.warn(
        new PdfError(
          "tags",
          `${listPages(pages)} ${have} no tags, so that screen readers leave ${them} out`,
        ),
        ["pages without tags"],
      );
    }
  }

  /**
   * Make a new document from some of the pages. Page 5 of a book with numbers of its own stays page
   * 5 for viewers. With `keepPageLabels: false`, it is page 1.
   *
   * @param pages The places of the pages to take, in this order: 0 is the first one
   */
  extractPages(
    pages: readonly number[],
    {
      keepPageLabels = true,
      keepTags = true,
    }: {
      /** Whether viewers show the same numbers as before for the pages. Defaults to true */
      keepPageLabels?: boolean;
      /**
       * Whether the tags for screen readers come along. Defaults to true. With `false`, the file is
       * smaller
       */
      keepTags?: boolean;
    } = {},
  ): PdfDocument {
    const pdf = PdfDocument.create({ tagged: keepTags && this.tagged });

    pdf.language = this.mainLanguage;

    // Nothing is in front of them, so that going on means to begin with 1
    pdf.addPagesFrom(this, { pages, continuePageLabels: !keepPageLabels });

    return pdf;
  }

  /**
   * Divide text into lines without drawing it, to know how much space it needs. Give the result
   * to `drawText()` of a page.
   */
  layoutText(content: TextContent, options?: TextOptions): TextLayout {
    return layoutText(content, options, this.context);
  }

  /**
   * Find text on all pages. See `find()` of `PageText`, which does it for one page.
   *
   * @param query The text, or a regular expression
   */
  find(query: string | RegExp, options?: FindOptions): PageMatch[] {
    return this.pageList.flatMap(page =>
      page
        .readText()
        .find(query, options)
        .map(match => ({ ...match, page })),
    );
  }

  /** Make a drawing that can be used on many pages, such as a logo or a watermark. */
  createStamp({
    width,
    height,
  }: {
    /** In points */
    width: number;
    /** In points */
    height: number;
  }): PdfStamp {
    const { context } = this;

    if (!(width > 0 && height > 0 && findNoPlace([width, height]) === undefined)) {
      reportValue(context, `A stamp cannot be ${width} × ${height}`, ". It is empty");

      return new PdfStamp(context, 0, 0);
    }

    return new PdfStamp(context, width, height);
  }

  /**
   * Make form fields and comments a part of the pages, so that nobody can change them. Links and
   * files stay, and so do annotations whose look the file does not have.
   */
  flatten(): void {
    for (const page of this.pageList) {
      page.annotations.flatten();
    }

    // Viewers draw fields after all comments, wherever the page has them in its list
    this.form.flatten();
  }

  /** Whether and how the document is protected with passwords. */
  get protection(): Protection | undefined {
    return (
      this.security && { permissions: this.security.permissions, isOwner: this.security.isOwner }
    );
  }

  /** Protect the document with passwords, from the next time it is saved. */
  protect(options: EncryptOptions): void {
    let id = deref(this.store.trailer.array("ID")?.[0]);

    if (!(id instanceof PdfString)) {
      id = new PdfString(randomBytes(16), true);
      this.store.trailer.set("ID", [id, id]);
    }

    this.security = Security.create(options, id.bytes);
  }

  /** Save the document without protection from now on. */
  unprotect(): void {
    this.security = undefined;
  }

  /** Whether the document has a signature, which a complete rewrite would break. */
  get isSigned(): boolean {
    // Every signature is in a field, and this is said here for all of them (12.7.2)
    const form = this.catalog.dict("AcroForm");

    return ((form?.number("SigFlags") ?? 0) & 1) === 1 && hasSignature(form?.array("Fields") ?? []);
  }

  /** Whether `save({ incremental: true })` is possible. */
  get canSaveIncrementally(): boolean {
    return (
      this.store.source?.xrefStart !== undefined &&
      this.security === this.store.security &&
      !this.context.isCleaned
    );
  }

  /** Whether `save()` adds changes behind the file if nobody says it */
  private get isUpdated(): boolean {
    return this.isSigned && this.canSaveIncrementally;
  }

  /** The document as a file. */
  save(options: SaveOptions = {}): Uint8Array<ArrayBuffer> {
    const { incremental = this.isUpdated, objectStreams } = options;

    this.checkSigning();

    return this.write(incremental, objectStreams).bytes;
  }

  /**
   * Save the document with a signature. This is what packages such as `@kradat/sign` build on: they
   * make the signature from the bytes that they get. The document goes on from the signed file, so
   * later changes and more signatures are added behind it.
   *
   * @param sign Gets all bytes of the file but those of the signature itself, and gives the
   * signature
   */
  async saveSigned(options: SignatureOptions, sign: SignBytes): Promise<Uint8Array<ArrayBuffer>> {
    this.checkSigning();

    const { store, form, pages, isSigned } = this;
    // Something in front of the file would be signed as well, and some viewers count without it
    const incremental =
      this.canSaveIncrementally && (isSigned || store.source?.prefix.length === 0);

    if (isSigned && !incremental) {
      throw new PdfError(
        "invalid-use",
        "The document has to be written anew, which would break the signatures that it has",
      );
    }

    this.isSigning = true;

    try {
      return await saveSigned(
        {
          ...{ objects: store, form, pages, isSigned },
          write: () => this.write(incremental),
          rebase: ({ source }) => {
            store.security = this.security;
            store.trailer.set("ID", source.trailer.raw("ID"));
            store.rebase(source);
            this.context.isCleaned = false;
          },
        },
        options,
        sign,
      );
    } finally {
      this.isSigning = false;
    }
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

  private checkSigning(): void {
    if (this.isSigning) {
      throw new PdfError("invalid-use", "The document is being signed. Wait until that is done");
    }
  }

  private write(incremental: boolean, objectStreams?: boolean): WrittenFile {
    const { store, security } = this;

    this.context.finish();

    if (!incremental) {
      this.tree.repair();
    }

    const isFollowed =
      this.standardCheck !== undefined &&
      this.followed.length > 0 &&
      this.checkStandards(
        ...([this.followed, this.standardCheck, incremental] as const),
        "\nThe file was saved, but does not say that it is",
      ).length > 0;

    if (!incremental) {
      if (isFollowed) {
        this.catalog.delete("Version");
      }

      // PDF/A-2 and 3 are based on this version. Files that say 2.0 seldom use anything of it
      const version = isFollowed ? "1.7" : this.version;

      return writeFile(store, { objectStreams, security, version });
    }

    if (this.context.isCleaned) {
      throw new PdfError(
        "invalid-use",
        "What was removed is still in the original file, so the whole document has to be written anew",
      );
    }

    if (security !== store.security) {
      throw new PdfError(
        "invalid-use",
        "The protection has changed, so the whole document has to be written anew",
      );
    }

    return writeUpdate(store);
  }

  /**
   * Look which standards the document follows, and say that in its metadata.
   *
   * @param outcome What it means for the file if there are others
   */
  private checkStandards(
    standards: readonly PdfStandard[],
    check: StandardCheck,
    incremental: boolean,
    outcome: string,
  ): PdfStandard[] {
    const { store, context, info } = this;
    const document: CheckedDocument = {
      objects: store,
      catalog: this.catalog,
      info,
      pages: this.tree.entries,
      describeProperties: () => info.describeProperties(),
      takeUndescribed: () => context.tags?.takeUndescribed() ?? new Map(),
      warn: message => context.warn(new PdfError("standard", message), [message]),
    };
    const broken: Array<{ standard: PdfStandard; problems: string[] }> = [];
    const passed: PdfStandard[] = [];

    for (const standard of new Set(standards)) {
      const problems = [
        ...this.problemsOfFile(standard, incremental),
        ...check(document, standard),
      ];

      if (problems.length > 0) {
        broken.push({ standard, problems });
      } else {
        passed.push(standard);
      }
    }

    if (broken.length > 0) {
      const error = standardError(broken);

      context.report(error, [error.message], outcome);
    }

    // Others would trust a file that says it, although it is not true
    claimStandards(info, passed);

    return passed;
  }

  /** What a standard does not allow in how the file is written, and not in what it has */
  private problemsOfFile(standard: PdfStandard, incremental: boolean): string[] {
    const { security, store } = this;
    const problems: string[] = [];
    const isForArchives = isArchive(standard);

    if (security && isForArchives) {
      problems.push("The document: it is protected. Remove that with unprotect()");
    } else if (security?.dict.number("R") === 6) {
      problems.push('The document: its protection is newer than PDF/UA-1. Use "aes-128"');
    } else if (security?.permissions.accessibility === false) {
      problems.push("The document: its protection does not allow screen readers");
    }

    if (!incremental) {
      if (isForArchives && this.isSigned && !this.isSigning) {
        problems.push("The document: it is signed, and that ends when the file is written anew");
      }
    } else if (Number(this.version) > 1.7 || store.source?.prefix.length) {
      problems.push(
        "The document: the file has to be written anew, with save({ incremental: false })",
      );
    }

    return problems;
  }

  private get store(): ObjectStore {
    return this.context.objects;
  }

  private insertPage(ref: PdfRef, dict: PdfDict, at: number): PdfPage {
    const page = new PdfPage(this.context, { ref, dict, inherited: new PdfDict() });

    this.tree.insert(page.entry, at);
    this.ownList().splice(at, 0, page);

    return page;
  }

  /** The list of pages, to change it. It is only copied if a caller has it. */
  private ownList(): PdfPage[] {
    if (this.isListShared) {
      this.pageList = [...this.pageList];
      this.isListShared = false;
    }

    return this.pageList;
  }

  private indexOf(page: PdfPage | number): number {
    if (typeof page === "number") {
      this.checkIndex(page, this.pageList.length - 1);

      return page;
    }

    const index = this.pageList.indexOf(page);

    if (index < 0) {
      throw new PdfError("invalid-use", "The page is not in this document");
    }

    return index;
  }

  private checkIndex(index: number, last: number): void {
    if (!Number.isInteger(index) || index < 0 || index > last) {
      throw new PdfError(
        "invalid-use",
        last < 0 ? "The document has no pages" : `There is no page ${index}, only 0 to ${last}`,
      );
    }
  }
}

/** Such as "Pages 2 to 4, 7", from the places of pages. */
function listPages(places: readonly number[]): string {
  const parts: Array<[from: number, to: number]> = [];

  for (const place of places) {
    const last = parts.at(-1);

    if (last?.[1] === place) {
      last[1]++;
    } else {
      parts.push([place + 1, place + 1]);
    }
  }

  const shown = parts
    .slice(0, MAX_PARTS)
    .map(([from, to]) => (from === to ? from : `${from} to ${to}`));
  const more = parts.length > MAX_PARTS ? " and others" : "";

  return `${places.length === 1 ? "Page" : "Pages"} ${shown.join(", ")}${more}`;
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
