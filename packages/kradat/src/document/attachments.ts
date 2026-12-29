import { type AttachOptions, fileName, newFile, PdfAttachment } from "../annotations/attached-file";
import { readNameTree, writeNameTree } from "../syntax/name-tree";
import type { ObjectStore } from "../syntax/store";
import { deref, PdfDict, PdfRef, type PdfValue } from "../syntax/values";

/** The files that are attached to a document, by name. */
export class PdfAttachments implements Iterable<PdfAttachment> {
  /** @internal */
  constructor(
    private readonly objects: ObjectStore,
    private readonly catalog: PdfDict,
  ) {}

  get size(): number {
    return this.entries().size;
  }

  get(name: string): PdfAttachment | undefined {
    const dict = deref(this.entries().get(name));

    return dict instanceof PdfDict ? new PdfAttachment(fileName(name, dict), dict) : undefined;
  }

  has(name: string): boolean {
    return this.entries().has(name);
  }

  /** Attach a file. It replaces one with the same name. */
  add(name: string, data: Uint8Array, options: AttachOptions = {}): PdfAttachment {
    const dict = newFile(name, data, options, this.objects);

    return this.register(name, dict);
  }

  /** @internal Attach a file by its specification. */
  register(name: string, dict: PdfDict): PdfAttachment {
    const { objects, catalog } = this;
    const ref = objects.refOf(dict) ?? objects.add(dict);

    this.remove(name);
    this.write(this.entries().set(name, ref));

    if (dict.has("AFRelationship")) {
      catalog.set("AF", [...(catalog.array("AF") ?? []), ref]);
    }

    return new PdfAttachment(name, dict);
  }

  /** Remove a file. Gives whether there was one. */
  remove(name: string): boolean {
    const entries = this.entries();
    const value = entries.get(name);

    if (value === undefined) {
      return false;
    }

    entries.delete(name);
    this.write(entries);

    const associated = this.catalog.array("AF");

    if (associated) {
      const others = associated.filter(item => item !== value);

      this.catalog.set("AF", others.length > 0 ? others : undefined);
    }

    return true;
  }

  *[Symbol.iterator](): Iterator<PdfAttachment> {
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
    return readNameTree(this.catalog.dict("Names")?.dict("EmbeddedFiles"));
  }

  private write(entries: ReadonlyMap<string, PdfValue>): void {
    let names = this.catalog.dict("Names");

    if (!names) {
      names = new PdfDict();
      this.catalog.set("Names", names);
    }

    names.set("EmbeddedFiles", writeNameTree(this.objects, entries));

    if (names.size === 0) {
      this.catalog.delete("Names");
    }
  }
}
