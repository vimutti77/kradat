import {
  type AddAttachmentOptions,
  fileName,
  newFile,
  PdfAttachment,
} from "../annotations/attached-file";
import { readNameTree, writeNameTree } from "../syntax/name-tree";
import { deref, PdfDict, type PdfValue } from "../syntax/values";
import type { DocumentContext } from "./context";
import type { PdfDocument } from "./document";

/** The files that are attached to a document, by name. */
export class AttachedFiles {
  /**
   * All files after a change, until they are written. To write them after each one takes long if
   * there are many, such as when a hundred invoices with their data are merged.
   */
  private changed: Map<string, PdfValue> | undefined;
  private readonly pending = { write: () => this.write() };

  constructor(
    private readonly context: DocumentContext,
    private readonly catalog: PdfDict,
  ) {}

  get entries(): ReadonlyMap<string, PdfValue> {
    return this.changed ?? this.read();
  }

  /** Attach a file by its specification. It replaces one with the same name. */
  add(name: string, dict: PdfDict): PdfAttachment {
    const { catalog } = this;
    const { objects } = this.context;
    const ref = objects.refOf(dict) ?? objects.add(dict);

    this.remove(name);
    this.change().set(name, ref);

    if (dict.has("AFRelationship")) {
      catalog.set("AF", [...(catalog.array("AF") ?? []), ref]);
    }

    return new PdfAttachment(name, dict);
  }

  /** Gives whether there was one. */
  remove(name: string): boolean {
    const value = this.entries.get(name);

    if (value === undefined) {
      return false;
    }

    this.change().delete(name);

    const associated = this.catalog.array("AF");

    if (associated) {
      const others = associated.filter(item => item !== value);

      this.catalog.set("AF", others.length > 0 ? others : undefined);
    }

    return true;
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

  return [...files.entries].flatMap(([name, value]) => toAttachment(name, value) ?? []);
}

/**
 * The file with this name, or undefined.
 *
 * @param name The name of the file, such as `invoice.xml`
 */
export const getAttachment = (pdf: PdfDocument, name: string): PdfAttachment | undefined =>
  toAttachment(name, filesOf(pdf).entries.get(name));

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
  return filesOf(pdf).add(name, newFile(name, data, options, pdf.context));
}

/**
 * Remove an attached file. Gives whether there was one with this name.
 *
 * @param name The name of the file, such as `invoice.xml`
 */
export const removeAttachment = (pdf: PdfDocument, name: string): boolean =>
  filesOf(pdf).remove(name);

function toAttachment(name: string, value: PdfValue | undefined): PdfAttachment | undefined {
  const dict = deref(value);

  return dict instanceof PdfDict ? new PdfAttachment(fileName(name, dict), dict) : undefined;
}
