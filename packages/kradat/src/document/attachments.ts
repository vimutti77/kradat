import type { DrawingContext } from "../graphics/context";
import { plainBytes } from "../syntax/bytes";
import { md5 } from "../syntax/crypto";
import { parseDate } from "../syntax/date";
import { decodeStream } from "../syntax/filters";
import { readNameTree, writeNameTree } from "../syntax/name-tree";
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
  /** What the file is, for people */
  description?: string;
  /** What kind of file it is, such as `text/xml` */
  mimeType?: string;
  /** When the file was made */
  created?: Date;
  /** When the file was changed for the last time */
  modified?: Date;
  /**
   * What the file is to the document. PDF/A-3 asks for it. An invoice as XML is an `Alternative`
   */
  relationship?: Relationship;
}

/** A file inside of the document. */
export class PdfAttachment {
  /** @internal */
  constructor(
    /** The name of the file, such as `invoice.xml` */
    readonly name: string,
    /** The file specification (7.11.3) */
    readonly dict: PdfDict,
  ) {}

  /** The bytes of the file. */
  get data(): Uint8Array<ArrayBuffer> {
    const { stream } = this;

    return plainBytes(stream ? decodeStream(stream).data : new Uint8Array(0));
  }

  /** What the file is, for people. */
  get description(): string | undefined {
    return this.dict.text("Desc");
  }

  /** What kind of file it is, such as `text/xml`. */
  get mimeType(): string | undefined {
    return this.stream?.dict.name("Subtype");
  }

  /** When the file was made. */
  get created(): Date | undefined {
    return parseDate(this.stream?.dict.dict("Params")?.text("CreationDate"));
  }

  /** When the file was changed for the last time. */
  get modified(): Date | undefined {
    return parseDate(this.stream?.dict.dict("Params")?.text("ModDate"));
  }

  /** What the file is to the document, such as `Alternative`. */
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
    const file = this.context.objects.add(stream);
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

/** The names in the tree are only keys. Some programs use numbers. */
const fileName = (key: string, dict: PdfDict): string => dict.text("UF") ?? dict.text("F") ?? key;
