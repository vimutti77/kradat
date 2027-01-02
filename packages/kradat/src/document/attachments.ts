import {
  type AddAttachmentOptions,
  attachmentOf,
  type NamedFile,
  nameIn,
  newFile,
  type PdfAttachment,
} from "../annotations/attached-file";
import { PdfError, reportValue } from "../syntax/errors";
import { nameTreeEntries, writeNameTree } from "../syntax/name-tree";
import { nameFrom, needKind, optionsOf } from "../syntax/options";
import { deref, PdfDict, type PdfValue, toDict } from "../syntax/values";
import type { DocumentContext } from "./context";
import type { PdfDocument } from "./document";

/** A name, and what it was read from */
interface ReadName {
  unicode: PdfValue | undefined;
  plain: PdfValue | undefined;
  name: string | undefined;
}

/** "data.xml" becomes "data (2).xml". */
export const withNumber = (name: string, number: number): string =>
  name.replace(/(?=\.[^.]*$)|$/, ` (${number})`);

/** The name, or the first one with a number that is free. */
function freeName(name: string, isTaken: (name: string) => boolean): string {
  let free = name;

  for (let i = 2; isTaken(free); i++) {
    free = withNumber(name, i);
  }

  return free;
}

/**
 * The files that are attached to a document. The keys of the list are often their names, but some programs
 * use numbers, and others give a file a new name without changing its key. So what counts is the name in
 * the file specification, which people see.
 */
export class AttachedFiles {
  /**
   * All files after a change, until they are written. To write them after each one takes long if
   * there are many, such as when a hundred invoices with their data are merged.
   */
  private changed: Map<string, PdfValue> | undefined;
  private readonly pending = { write: () => this.write() };
  /** The names of files. It takes long to read all of them again for each new file */
  private readonly names = new WeakMap<PdfDict, ReadName>();

  constructor(
    private readonly context: DocumentContext,
    private readonly catalog: PdfDict,
  ) {}

  get entries(): ReadonlyMap<string, PdfValue> {
    return this.changed ?? this.read();
  }

  /** What all files are called, for those who need a free name more than once. */
  get allNames(): string[] {
    return [...this.entries].map(([key, value]) => this.nameOf(key, value));
  }

  /** Whether a file has this name. */
  has(name: string): boolean {
    return this.keyOf(name) !== undefined;
  }

  /** The key of the file with a name. If there are several, one with this key too, or else the first. */
  private keyOf(name: string, entries = this.entries): string | undefined {
    const own = entries.get(name);

    // For most files, both are the same, and that is quick to see
    if (own !== undefined && this.nameOf(name, own) === name) {
      return name;
    }

    for (const [key, value] of entries) {
      if (this.nameOf(key, value) === name) {
        return key;
      }
    }

    return undefined;
  }

  private nameOf(key: string, value: PdfValue): string {
    const dict = deref(value);

    if (!(dict instanceof PdfDict)) {
      return key;
    }

    const [unicode, plain] = [dict.get("UF"), dict.get("F")];
    let known = this.names.get(dict);

    // Callers have the dictionary as well, and can change it
    if (!known || known.unicode !== unicode || known.plain !== plain) {
      known = { unicode, plain, name: nameIn(dict) };
      this.names.set(dict, known);
    }

    return known.name ?? key;
  }

  /** The file with a name, or with a key if none has the name. */
  get(name: string): PdfAttachment | undefined {
    const { entries } = this;
    const key = this.keyOf(name, entries) ?? name;

    return this.toAttachment(key, entries.get(key));
  }

  toAttachment(key: string, value: PdfValue | undefined): PdfAttachment | undefined {
    const dict = deref(value);

    return dict instanceof PdfDict ? attachmentOf(dict, this.context, key) : undefined;
  }

  /** Attach a file by its specification, which has its name. No other file has that. */
  add(name: string, dict: PdfDict): PdfAttachment {
    const { catalog } = this;
    const { objects } = this.context;
    const entries = this.change();
    const ref = objects.refOf(dict) ?? objects.add(dict);
    // The name can be the key of a file that is called something else
    const key = freeName(name, other => entries.has(other));

    entries.set(key, ref);

    if (dict.has("AFRelationship")) {
      catalog.set("AF", [...(catalog.array("AF") ?? []), ref]);
    }

    return attachmentOf(dict, this.context, key);
  }

  /** Remove a file, or the one with a name, or with a key if none has the name. */
  remove(file: string | PdfAttachment): void {
    const { entries } = this;
    const key =
      typeof file === "string"
        ? (this.keyOf(file, entries) ?? file)
        : [...entries.keys()].find(other => deref(entries.get(other)) === file.dict);
    const value = key === undefined ? undefined : entries.get(key);

    if (key !== undefined && value !== undefined) {
      const dict = toDict(value);

      if (dict) {
        this.context.noteRemoval("attachment", dict);
      }

      this.change().delete(key);
      this.dissociate(value);
    }
  }

  /** Take a file out of the list of those that say what they are to the document. */
  private dissociate(value: PdfValue | undefined): void {
    const associated = this.catalog.array("AF");

    if (associated && value !== undefined) {
      const others = associated.filter(item => item !== value);

      this.catalog.set("AF", others.length > 0 ? others : undefined);
    }
  }

  /** The files, to change them. */
  private change(): Map<string, PdfValue> {
    this.changed ??= this.read();
    this.context.changed(this.pending);

    return this.changed;
  }

  private read(): Map<string, PdfValue> {
    const files = new Map<string, PdfValue>();

    // The key is not the name of the file, so several files can have the same one by mistake
    for (const [key, value] of nameTreeEntries(this.catalog.dict("Names")?.dict("EmbeddedFiles"))) {
      files.set(
        freeName(key, other => files.has(other)),
        value,
      );
    }

    return files;
  }

  /** Write them in the order of their names. */
  write(): void {
    const { changed } = this;

    if (!changed) {
      return;
    }

    this.changed = undefined;

    let names = this.catalog.dict("Names");

    if (!names) {
      names = new PdfDict();
      this.catalog.set("Names", names);
    }

    names.set("EmbeddedFiles", writeNameTree(this.context.objects, changed));

    if (names.size === 0) {
      this.catalog.delete("Names");
    }
  }
}

/** The files of a document, with what was changed a moment ago. */
export const filesOf = (pdf: PdfDocument): AttachedFiles =>
  (pdf.context.files ??= new AttachedFiles(pdf.context, pdf.catalog));

/** The attached files of a document, sorted by name */
export function getAttachments(pdf: PdfDocument): PdfAttachment[] {
  const files = filesOf(pdf);

  // That sorts them
  files.write();

  return [...files.entries].flatMap(([key, value]) => files.toAttachment(key, value) ?? []);
}

/**
 * The attached file with this name, or undefined. If several files have the name, you get one of
 * them.
 *
 * @param name The name of the file, such as `invoice.xml`
 */
export const getAttachment = (pdf: PdfDocument, name: string): PdfAttachment | undefined =>
  filesOf(pdf).get(name);

/**
 * Attach a file. If the name is already taken, there is an error during development. In production,
 * there is a warning, and the file gets a name such as `invoice (2).xml`. To replace a file, remove
 * the old one first.
 *
 * @example
 * k.addAttachment(pdf, { name: "invoice.xml", data: xmlFile }, { relationship: "Alternative" });
 */
export function addAttachment(
  pdf: PdfDocument,
  file: NamedFile,
  options: AddAttachmentOptions = {},
): PdfAttachment {
  options = optionsOf(options, pdf.context);

  const { context } = pdf;
  const files = filesOf(pdf);
  const wanted = nameFrom(file.name, "name of a file", context);
  const name = freeName(wanted, other => files.has(other));

  if (name !== wanted) {
    reportValue(
      context,
      `The document already has a file "${wanted}"`,
      `. The new file is called "${name}"`,
    );
  }

  return files.add(name, newFile({ name, data: file.data }, options, context));
}

/**
 * Remove an attached file. Nothing happens if the file is not in the document anymore.
 *
 * @param file The name of the file, such as `invoice.xml`, or an attachment from
 * `getAttachments()`, which is exact even if several files have the same name
 */
export function removeAttachment(pdf: PdfDocument, file: string | PdfAttachment): void {
  if (typeof file !== "string") {
    needKind(file, "object", "file to remove");
  }

  if (typeof file !== "string" && file.context !== pdf.context) {
    throw new PdfError("foreign-object", "The file belongs to another document");
  }

  filesOf(pdf).remove(file);
}
