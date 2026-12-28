import { ObjectCopier } from "../syntax/copy";
import { PdfError } from "../syntax/errors";
import { type EncryptOptions, type Permissions, Security } from "../syntax/security";
import { ObjectStore } from "../syntax/store";
import { deref, PdfDict, PdfName, PdfRef, PdfString } from "../syntax/values";
import { writeFile, writeUpdate } from "../syntax/writer";
import { PdfInfo } from "./info";
import { PdfPage, type Rotation } from "./page";
import { type PageSize, sizeOf } from "./page-size";
import { PageTree } from "./page-tree";

export interface LoadOptions {
  /** The user or the owner password */
  password?: string;
}

export interface AddPageOptions {
  /** Defaults to `a4` */
  size?: PageSize;
  landscape?: boolean;
  rotation?: Rotation;
  /** Where to put the page: 0 makes it the first one. Defaults to the end */
  at?: number;
}

export interface AppendOptions {
  /** Numbers of the pages to take, counted from 0, in this order. Defaults to all */
  pages?: readonly number[];
  /** Where to put them. Defaults to the end */
  at?: number;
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

/** How a document is protected. */
export interface Protection {
  /** What everyone may do who does not know the owner password */
  permissions: Permissions;
  /** Whether the document was opened with the owner password */
  isOwner: boolean;
}

/** A PDF document. */
export class PDF {
  readonly info: PdfInfo;
  private readonly tree: PageTree;
  private pageList: PdfPage[];
  /** Differs from that of the file after `protect()` and `unprotect()` */
  private security: Security | undefined;
  /** Remember what was copied from other documents */
  private readonly copiers = new WeakMap<PDF, ObjectCopier>();

  private constructor(
    /** All objects of the document, for what the other classes do not cover */
    readonly objects: ObjectStore,
  ) {
    this.info = new PdfInfo(objects, this.catalog);
    this.security = objects.security;
    this.tree = new PageTree(objects, this.catalog);
    this.pageList = this.tree.entries.map(entry => new PdfPage(entry));
  }

  /**
   * Open a document.
   *
   * Throws a `PdfError` with the code `password` if it needs one, or another one than
   * was given, and with `invalid-file` if the file is not a PDF.
   */
  static load(file: Uint8Array | ArrayBuffer, options: LoadOptions = {}): PDF {
    const bytes = file instanceof Uint8Array ? file : new Uint8Array(file);

    return new PDF(ObjectStore.open(bytes, options));
  }

  /** Start a new document, without any page. */
  static create(): PDF {
    const objects = ObjectStore.create();

    objects.trailer.set("Root", objects.add(new PdfDict({ Type: PdfName.of("Catalog") })));

    const pdf = new PDF(objects);

    pdf.info.producer = "kradat";
    pdf.info.created = new Date();

    return pdf;
  }

  /** The dictionary that everything else in the document hangs on. */
  get catalog(): PdfDict {
    const catalog = this.objects.trailer.dict("Root");

    if (!catalog) {
      throw new PdfError("invalid-file", "The document has no catalog");
    }

    return catalog;
  }

  get pages(): readonly PdfPage[] {
    return this.pageList;
  }

  /** The language of the text, such as `th` or `en-US`. Screen readers need it. */
  get language(): string | undefined {
    return this.catalog.text("Lang");
  }

  set language(value: string | undefined) {
    this.catalog.set("Lang", value === undefined ? undefined : PdfString.ofText(value));
  }

  /** Add an empty page. */
  addPage(options: AddPageOptions = {}): PdfPage {
    const { width, height } = sizeOf(options.size ?? "a4", options.landscape);
    const dict = new PdfDict({
      Type: PdfName.of("Page"),
      MediaBox: [0, 0, width, height],
      Resources: new PdfDict(),
      Rotate: options.rotation || undefined,
    });

    return this.insertPage(this.objects.add(dict), dict, options.at);
  }

  /** Remove a page. What only this page used is left out when the document is saved. */
  removePage(page: PdfPage | number): void {
    const index = this.indexOf(page);
    const { ref } = this.pageList[index];

    this.tree.remove(index);
    this.refreshPages();

    // Bookmarks and links can still refer to it, and would keep all of it in the file
    if (!this.pageList.some(other => other.ref === ref)) {
      this.objects.remove(ref);
    }
  }

  /** Move a page. The index is the one that it has afterwards. */
  movePage(page: PdfPage | number, to: number): void {
    const index = this.indexOf(page);
    const { ref, dict } = this.tree.entries[index];

    this.checkIndex(to, this.pageList.length - 1);
    this.tree.remove(index);
    this.tree.insert(ref, dict, to);
    this.refreshPages();
  }

  /** Copy pages of another document to this one. */
  append(source: PDF, options: AppendOptions = {}): PdfPage[] {
    const sources = (options.pages ?? [...source.pages.keys()]).map(
      index => source.pages[source.indexOf(index)],
    );
    let at = options.at ?? this.pageList.length;

    this.checkIndex(at, this.pageList.length);

    const copier = this.copierFor(source);
    const copies = sources.map(page => {
      const dict = new PdfDict();

      return { page, dict, ref: this.objects.add(dict) };
    });

    // Links between the pages lead to the copies, also those to pages that come later
    for (const { page, ref } of copies) {
      copier.assign(page.ref, ref);
    }

    return copies.map(({ page, dict, ref }) => {
      const complete = page.dict.clone();

      for (const [key, value] of page.entry.inherited.entries()) {
        if (!complete.has(key)) {
          complete.set(key, value);
        }
      }

      complete.delete("Parent");

      for (const [key, value] of copier.copy(complete).entries()) {
        dict.set(key, value);
      }

      return this.insertPage(ref, dict, at++);
    });
  }

  /** Make a new document from some of the pages. */
  extract(pages: readonly number[]): PDF {
    const pdf = PDF.create();

    pdf.append(this, { pages });

    return pdf;
  }

  /** Whether and how the document is protected with passwords. */
  get protection(): Protection | undefined {
    return (
      this.security && { permissions: this.security.permissions, isOwner: this.security.isOwner }
    );
  }

  /** Protect the document with passwords, from the next time it is saved. */
  protect(options: EncryptOptions): void {
    let id = deref(this.objects.trailer.array("ID")?.[0]);

    if (!(id instanceof PdfString)) {
      id = new PdfString(crypto.getRandomValues(new Uint8Array(16)), true);
      this.objects.trailer.set("ID", [id, id]);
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
    return this.objects.source?.xrefStart !== undefined && this.security === this.objects.security;
  }

  /** The document as a file. */
  save(options: SaveOptions = {}): Uint8Array {
    const { incremental = this.isSigned && this.canSaveIncrementally, objectStreams } = options;

    if (!incremental) {
      return writeFile(this.objects, {
        objectStreams,
        security: this.security,
        version: this.version,
      }).bytes;
    }

    if (this.security !== this.objects.security) {
      throw new PdfError(
        "invalid-use",
        "The protection has changed, so the whole document has to be written anew",
      );
    }

    return writeUpdate(this.objects).bytes;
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

  private insertPage(ref: PdfRef, dict: PdfDict, at = this.pageList.length): PdfPage {
    this.checkIndex(at, this.pageList.length);
    this.tree.insert(ref, dict, at);
    this.refreshPages();

    return this.pageList[at];
  }

  /** Follow the tree, and keep the page objects that callers may have. */
  private refreshPages(): void {
    const known = new Map(this.pageList.map(page => [page.dict, page]));

    this.pageList = this.tree.entries.map(entry => known.get(entry.dict) ?? new PdfPage(entry));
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

  private copierFor(source: PDF): ObjectCopier {
    let copier = this.copiers.get(source);

    if (!copier) {
      // A link to a page that is not copied would bring all pages with it
      copier = new ObjectCopier(source.objects, this.objects, ref =>
        ["Page", "Pages"].includes(typeOf(ref) ?? "") ? null : undefined,
      );
      this.copiers.set(source, copier);
    }

    return copier;
  }
}

const typeOf = ({ value }: PdfRef): string | undefined =>
  value instanceof PdfDict ? value.name("Type") : undefined;

/** Whether one of the fields, or one below them, has a signature as its value. */
function hasSignature(fields: readonly unknown[], depth = 0): boolean {
  return fields.some(item => {
    const field = item instanceof PdfRef ? item.value : item;

    return (
      field instanceof PdfDict &&
      (field.dict("V")?.has("ByteRange") ||
        (depth < 32 && hasSignature(field.array("Kids") ?? [], depth + 1)))
    );
  });
}
