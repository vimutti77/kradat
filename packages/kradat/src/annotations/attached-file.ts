/** Files inside of the document, which are attached to all of it or to a comment (ISO 32000-1, 7.11). */

import type { DrawingContext } from "../graphics/context";
import { dateOf } from "../graphics/values";
import { copyOfBytes, plainBytes } from "../syntax/bytes";
import { md5 } from "../syntax/crypto";
import { parseDate } from "../syntax/date";
import { wordOf, type Words } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { textFrom } from "../syntax/options";
import { PdfDict, PdfName, PdfStream, PdfString } from "../syntax/values";

/** The relationship of the file to the document (ISO 32000-2, 7.11.3). PDF/A-3 requires it. */
export type Relationship = "Source" | "Data" | "Alternative" | "Supplement" | "Unspecified";

const RELATIONSHIPS: Words<Relationship> = {
  Source: true,
  Data: true,
  Alternative: true,
  Supplement: true,
  Unspecified: true,
};

/** A file with its name */
export interface NamedFile {
  /** The name of the file, such as `invoice.xml` */
  name: string;
  /** The bytes of the file */
  data: Uint8Array | ArrayBuffer;
}

export interface AddAttachmentOptions {
  /** A description of the file, for people. Without it, viewers only show the name */
  description?: string;
  /**
   * The type of the file, such as `text/xml`. Without it, programs use the ending of the name, and
   * PDF/A-3 files contain `application/octet-stream`
   */
  mimeType?: string;
  /** The date when the file was created. Without it, the document contains no date */
  created?: Date;
  /** The date when the file was last changed. Without it, the document contains no date */
  modified?: Date;
  /**
   * The relationship of the file to the document. For an invoice as XML, use `Alternative`. Without
   * it, the document does not define it, and PDF/A-3 files contain `Unspecified`
   */
  relationship?: Relationship;
}

/** A file that is attached to the document */
export class PdfAttachment {
  /** @internal */
  constructor(
    /** @internal What it is in the list of files, for those that have no name */
    public key: string,
    /** The file specification (7.11.3) */
    readonly dict: PdfDict,
    /** @internal The document that it is in */
    readonly context: DrawingContext,
  ) {}

  /** The name of the file, such as `invoice.xml` */
  get name(): string {
    return nameIn(this.dict) ?? this.key;
  }

  /** The bytes of the file */
  get data(): Uint8Array<ArrayBuffer> {
    const { stream } = this;

    return plainBytes(stream ? decodeStream(stream).data : new Uint8Array(0));
  }

  /** The description of the file, for people */
  get description(): string | undefined {
    return this.dict.text("Desc");
  }

  /** The type of the file, such as `text/xml` */
  get mimeType(): string | undefined {
    return this.stream?.dict.name("Subtype");
  }

  /** The date when the file was created */
  get created(): Date | undefined {
    return parseDate(this.stream?.dict.dict("Params")?.text("CreationDate"));
  }

  /** The date when the file was last changed */
  get modified(): Date | undefined {
    return parseDate(this.stream?.dict.dict("Params")?.text("ModDate"));
  }

  /**
   * The relationship of the file to the document, such as `Alternative`. Files can also have other
   * ones, which TypeScript does not know
   */
  get relationship(): Relationship | undefined {
    return this.dict.name("AFRelationship") as Relationship | undefined;
  }

  private get stream(): PdfStream | undefined {
    return fileIn(this.dict);
  }
}

/** The names of a file and its data, the best one first. Old programs wrote one for each system (Table 44) */
const FILE_KEYS = ["UF", "F", "Unix", "Mac", "DOS"] as const;

/** The data of a file specification. */
export function fileIn(dict: PdfDict): PdfStream | undefined {
  const files = dict.dict("EF");

  return firstOf(key => files?.stream(key));
}

/** What the first of the keys has that has something. */
function firstOf<T>(read: (key: string) => T | undefined): T | undefined {
  for (const key of FILE_KEYS) {
    const value = read(key);

    if (value !== undefined) {
      return value;
    }
  }

  return undefined;
}

/** So that callers get the same object each time, and can look for one in the list */
const known = new WeakMap<PdfDict, PdfAttachment>();

/**
 * The file with a specification.
 *
 * @param key What it is in the list of files. Comments can have a file that is not there
 */
export function attachmentOf(
  dict: PdfDict,
  context: DrawingContext,
  key: string | undefined,
): PdfAttachment {
  let file = known.get(dict);

  if (!file) {
    file = new PdfAttachment(key ?? "", dict, context);
    known.set(dict, file);
  }

  file.key = key ?? file.key;

  return file;
}

/** The specification of a new file (7.11.3). */
export function newFile(
  { name, data }: NamedFile,
  options: AddAttachmentOptions,
  context: DrawingContext,
): PdfDict {
  const relationship = wordOf(
    RELATIONSHIPS,
    options.relationship,
    "relationship of a file",
    context,
  );
  const created = dateOf(options.created, context);
  const modified = dateOf(options.modified, context);

  // A copy, because the caller may use the array for something else before saving
  const bytes = copyOfBytes(data);
  const stream = new PdfStream(
    new PdfDict({
      Type: PdfName.of("EmbeddedFile"),
      Subtype: options.mimeType === undefined ? undefined : PdfName.of(options.mimeType),
      Params: new PdfDict({
        Size: bytes.length,
        CheckSum: new PdfString(md5(bytes), true),
        CreationDate: created && PdfString.ofDate(created),
        ModDate: modified && PdfString.ofDate(modified),
      }),
    }),
    bytes,
  );

  context.objects.security?.checkKeyFor(stream);

  const file = context.objects.add(stream);

  const dict = new PdfDict({
    Type: PdfName.of("Filespec"),
    Desc: options.description === undefined ? undefined : PdfString.ofText(options.description),
    EF: new PdfDict({ F: file, UF: file }),
    AFRelationship: relationship && PdfName.of(relationship),
  });

  setFileName(dict, name);

  return dict;
}

export function setFileName(dict: PdfDict, name: string): void {
  dict.set("F", PdfString.ofText(name)).set("UF", PdfString.ofText(name));
}

/** What a file is called. The names in the list of the document are only keys, and some programs use numbers. */
export const nameIn = (dict: PdfDict): string | undefined =>
  firstOf(key => dict.text(key) || undefined);
