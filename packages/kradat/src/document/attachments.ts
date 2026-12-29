import { type AttachOptions, fileName, newFile, PdfAttachment } from "../annotations/attached-file";
import type { DrawingContext } from "../graphics/context";
import { readNameTree, writeNameTree } from "../syntax/name-tree";
import { deref, PdfDict, PdfRef, type PdfValue } from "../syntax/values";

/** The files that are attached to a document, by name. */
export class PdfAttachments implements Iterable<PdfAttachment> {
  /**
   * All files after a change, until they are written. To write them after each one takes long if
   * there are many, such as when a hundred invoices with their data are merged.
   */
  private changed: Map<string, PdfValue> | undefined;
  private readonly pending = { write: () => this.write() };

  /** @internal */
  constructor(
    private readonly context: DrawingContext,
    private readonly catalog: PdfDict,
  ) {}

  /** How many there are. */
  get size(): number {
    return this.entries().size;
  }

  /**
   * The file with this name, or undefined.
   *
   * @param name The name of the file, such as `invoice.xml`
   */
  get(name: string): PdfAttachment | undefined {
    const dict = deref(this.entries().get(name));

    return dict instanceof PdfDict ? new PdfAttachment(fileName(name, dict), dict) : undefined;
  }

  /** Whether there is a file with this name. */
  has(name: string): boolean {
    return this.entries().has(name);
  }

  /**
   * Attach a file. It replaces one with the same name.
   *
   * @param data The bytes of the file
   */
  add(name: string, data: Uint8Array, options: AttachOptions = {}): PdfAttachment {
    const dict = newFile(name, data, options, this.context.objects);

    return this.register(name, dict);
  }

  /** @internal Attach a file by its specification. */
  register(name: string, dict: PdfDict): PdfAttachment {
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

  /** Remove a file. Gives whether there was one. */
  remove(name: string): boolean {
    const value = this.entries().get(name);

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

  *[Symbol.iterator](): Iterator<PdfAttachment> {
    // That sorts them
    this.write();

    for (const [name, value] of this.entries()) {
      const dict = deref(value);

      if (dict instanceof PdfDict) {
        yield new PdfAttachment(fileName(name, dict), dict);
      }
    }
  }

  /** The specification of a file, for the parts of a document that refer to it. */
  refOf(name: string): PdfRef | undefined {
    const value = this.entries().get(name);

    return value instanceof PdfRef ? value : undefined;
  }

  private entries(): Map<string, PdfValue> {
    return this.changed ?? readNameTree(this.catalog.dict("Names")?.dict("EmbeddedFiles"));
  }

  /** The files, to change them. */
  private change(): Map<string, PdfValue> {
    this.changed ??= this.entries();
    this.context.changed(this.pending);

    return this.changed;
  }

  private write(): void {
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
