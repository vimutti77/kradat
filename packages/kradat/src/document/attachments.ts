import { md5 } from "@noble/hashes/legacy.js";

import { plainBytes } from "../syntax/bytes";
import { parseDate } from "../syntax/date";
import { decodeStream } from "../syntax/filters";
import { readNameTree, writeNameTree } from "../syntax/name-tree";
import type { ObjectStore } from "../syntax/store";
import {
  deref,
  PdfDict,
  PdfName,
  PdfRef,
  PdfStream,
  PdfString,
  type PdfValue,
} from "../syntax/values";

/** What the file is to the document (ISO 32000-2, 7.11.3). PDF/A-3 asks for it. */
export type Relationship = "Source" | "Data" | "Alternative" | "Supplement" | "Unspecified";

export interface AttachOptions {
  description?: string;
  /** Such as `text/xml` */
  mimeType?: string;
  created?: Date;
  modified?: Date;
  relationship?: Relationship;
}

/** A file inside of the document. */
export class PdfAttachment {
  /** @internal */
  constructor(
    readonly name: string,
    /** The file specification (7.11.3) */
    readonly dict: PdfDict,
  ) {}

  get data(): Uint8Array<ArrayBuffer> {
    const { stream } = this;

    return plainBytes(stream ? decodeStream(stream).data : new Uint8Array(0));
  }

  get description(): string | undefined {
    return this.dict.text("Desc");
  }

  get mimeType(): string | undefined {
    return this.stream?.dict.name("Subtype");
  }

  get created(): Date | undefined {
    return parseDate(this.stream?.dict.dict("Params")?.text("CreationDate"));
  }

  get modified(): Date | undefined {
    return parseDate(this.stream?.dict.dict("Params")?.text("ModDate"));
  }

  get relationship(): string | undefined {
    return this.dict.name("AFRelationship");
  }

  private get stream(): PdfStream | undefined {
    const files = this.dict.dict("EF");

    return files?.stream("UF") ?? files?.stream("F");
  }
}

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
    const { created, modified, relationship } = options;

    const stream = new PdfStream(
      new PdfDict({
        Type: PdfName.of("EmbeddedFile"),
        Subtype: options.mimeType === undefined ? undefined : PdfName.of(options.mimeType),
        Params: new PdfDict({
          Size: data.length,
          CheckSum: new PdfString(md5(data), true),
          CreationDate: created && PdfString.ofDate(created),
          ModDate: modified && PdfString.ofDate(modified),
        }),
      }),
      // A copy, because the caller may use the array for something else before saving
      new Uint8Array(data),
    );
    const file = this.objects.add(stream);
    const dict = new PdfDict({
      Type: PdfName.of("Filespec"),
      F: PdfString.ofText(name),
      UF: PdfString.ofText(name),
      Desc: options.description === undefined ? undefined : PdfString.ofText(options.description),
      EF: new PdfDict({ F: file, UF: file }),
      AFRelationship: relationship && PdfName.of(relationship),
    });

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

/** The names in the tree are only keys. Some programs use numbers. */
const fileName = (key: string, dict: PdfDict): string => dict.text("UF") ?? dict.text("F") ?? key;
