/** Files inside of the document, which are attached to all of it or to a comment (ISO 32000-1, 7.11). */

import { md5 } from "@noble/hashes/legacy.js";

import { plainBytes } from "../syntax/bytes";
import { parseDate } from "../syntax/date";
import { decodeStream } from "../syntax/filters";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, PdfStream, PdfString } from "../syntax/values";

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

/** The specification of a new file (7.11.3). */
export function newFile(
  name: string,
  data: Uint8Array,
  options: AttachOptions,
  objects: ObjectStore,
): PdfDict {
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
  const file = objects.add(stream);

  return new PdfDict({
    Type: PdfName.of("Filespec"),
    F: PdfString.ofText(name),
    UF: PdfString.ofText(name),
    Desc: options.description === undefined ? undefined : PdfString.ofText(options.description),
    EF: new PdfDict({ F: file, UF: file }),
    AFRelationship: relationship && PdfName.of(relationship),
  });
}

/** What a file is called. The names in the list of the document are only keys, and some programs use numbers. */
export const fileName = (key: string, dict: PdfDict): string =>
  dict.text("UF") ?? dict.text("F") ?? key;
