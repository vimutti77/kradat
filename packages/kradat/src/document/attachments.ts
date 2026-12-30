import {
  type AddAttachmentOptions,
  fileName,
  nameIn,
  newFile,
  PdfAttachment,
} from "../annotations/attached-file";
import { readNameTree, writeNameTree } from "../syntax/name-tree";
import { deref, PdfDict, type PdfValue } from "../syntax/values";
import type { DocumentContext } from "./context";
import type { PdfDocument } from "./document";

/** A name, and what it was read from */
interface ReadName {
  unicode: PdfValue | undefined;
  plain: PdfValue | undefined;
  name: string | undefined;
}

/** "data.xml" becomes "data (2).xml" if there is one already */
export function freeName(name: string, isTaken: (name: string) => boolean): string {
  let free = name;

  for (let i = 2; isTaken(free); i++) {
    free = name.replace(/(?=\.[^.]*$)|$/, ` (${i})`);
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

    return toAttachment(key, entries.get(key));
  }

  /** Attach a file by its specification, which has its name. It replaces one with the same name. */
  replace(name: string, dict: PdfDict): PdfAttachment {
    const entries = this.change();
    const key = this.keyOf(name, entries);

    if (key === undefined) {
      return this.add(name, dict);
    }

    this.dissociate(entries.get(key));

    // In the same place, so that it is still the one that is found if several have the name
    return this.put(key, name, dict);
  }

  /** The same for a name that no file has. */
  add(name: string, dict: PdfDict): PdfAttachment {
    const entries = this.change();

    // The name can be the key of a file that is called something else
    return this.put(
      freeName(name, key => entries.has(key)),
      name,
      dict,
    );
  }

  private put(key: string, name: string, dict: PdfDict): PdfAttachment {
    const { catalog } = this;
    const { objects } = this.context;
    const ref = objects.refOf(dict) ?? objects.add(dict);

    this.change().set(key, ref);

    if (dict.has("AFRelationship")) {
      catalog.set("AF", [...(catalog.array("AF") ?? []), ref]);
    }

    return new PdfAttachment(name, dict);
  }

  /** Remove the file with a name, or with a key if none has the name. Gives whether there was one. */
  remove(name: string): boolean {
    const { entries } = this;
    const key = this.keyOf(name, entries) ?? name;
    const value = entries.get(key);

    if (value === undefined) {
      return false;
    }

    this.change().delete(key);
    this.dissociate(value);

    return true;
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
    return readNameTree(this.catalog.dict("Names")?.dict("EmbeddedFiles"));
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

/** The files that are attached to a document, in the order of their names. */
export function getAttachments(pdf: PdfDocument): PdfAttachment[] {
  const files = filesOf(pdf);

  // That sorts them
  files.write();

  return [...files.entries].flatMap(([key, value]) => toAttachment(key, value) ?? []);
}

/**
 * The file with this name, or undefined. If several have it, that is one of them.
 *
 * @param name The name of the file, such as `invoice.xml`
 */
export const getAttachment = (pdf: PdfDocument, name: string): PdfAttachment | undefined =>
  filesOf(pdf).get(name);

/**
 * Attach a file. It replaces one with the same name.
 *
 * @param name The name of the file, such as `invoice.xml`
 * @param data The bytes of the file
 */
export function addAttachment(
  pdf: PdfDocument,
  name: string,
  data: Uint8Array,
  options: AddAttachmentOptions = {},
): PdfAttachment {
  return filesOf(pdf).replace(name, newFile(name, data, options, pdf.context));
}

/**
 * Remove an attached file. Gives whether there was one with this name.
 *
 * @param name The name of the file, such as `invoice.xml`
 */
export const removeAttachment = (pdf: PdfDocument, name: string): boolean =>
  filesOf(pdf).remove(name);

function toAttachment(key: string, value: PdfValue | undefined): PdfAttachment | undefined {
  const dict = deref(value);

  return dict instanceof PdfDict ? new PdfAttachment(fileName(key, dict), dict) : undefined;
}
