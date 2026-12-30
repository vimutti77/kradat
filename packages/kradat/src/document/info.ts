import { sameBytes } from "../syntax/bytes";
import { formatDate, formatXmpDate, parseDate } from "../syntax/date";
import { decodeStream } from "../syntax/filters";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, PdfStream, PdfString } from "../syntax/values";
import { Xmp, type XmpProperty } from "./xmp";

/** What to write, or to take away with undefined */
interface Entry {
  name: string;
  value: string | undefined;
  /** What XMP has for it, where dates look different */
  xmpValue: string | undefined;
}

const XMP_PROPERTIES: Record<string, XmpProperty> = {
  Title: { name: "dc:title", kind: "Alt" },
  Author: { name: "dc:creator", kind: "Seq" },
  Subject: { name: "dc:description", kind: "Alt" },
  Keywords: { name: "pdf:Keywords", kind: "text" },
  Creator: { name: "xmp:CreatorTool", kind: "text" },
  Producer: { name: "pdf:Producer", kind: "text" },
  CreationDate: { name: "xmp:CreateDate", kind: "text" },
  ModDate: { name: "xmp:ModifyDate", kind: "text" },
};

/**
 * What a document says about itself. Change it with `updateInfo()`. For other entries, there are `getInfoEntry()`
 * and `setInfoEntry()`.
 *
 * PDF files have this in two places, the information dictionary and XMP metadata.
 * Changes go to both, if the document has both.
 */
export class PdfInfo {
  /** What was read last, and from what. To read it takes long if a program has kept a history in it */
  private read: { data: Uint8Array; xmp: Xmp } | undefined;

  /** @internal */
  constructor(
    private readonly objects: ObjectStore,
    private readonly catalog: PdfDict,
  ) {}

  /** The title of the document, which viewers can show instead of the name of the file. */
  get title(): string | undefined {
    return this.get("Title");
  }

  /** Who wrote it. */
  get author(): string | undefined {
    return this.get("Author");
  }

  /** What it is about. */
  get subject(): string | undefined {
    return this.get("Subject");
  }

  /** Words to find it by. Files have them as one text, so none of them can have a comma or a semicolon. */
  get keywords(): readonly string[] {
    const text = this.get("Keywords") ?? "";

    return text
      .split(/[,;]/)
      .map(keyword => keyword.trim())
      .filter(keyword => keyword !== "");
  }

  /** The program that the content was made with. */
  get creator(): string | undefined {
    return this.get("Creator");
  }

  /** The program that made the PDF out of it. */
  get producer(): string | undefined {
    return this.get("Producer");
  }

  /** When the document was made. */
  get created(): Date | undefined {
    return this.date("CreationDate");
  }

  /** When the document was changed for the last time. Saving it does not change that. */
  get modified(): Date | undefined {
    return this.date("ModDate");
  }

  /** @internal See `getInfoEntry()`. */
  get(name: string): string | undefined {
    const dict = this.objects.trailer.dict("Info");
    const property = XMP_PROPERTIES[name] as XmpProperty | undefined;

    return (
      dict?.text(name) ?? dict?.name(name) ?? (property && this.xmp?.get(property)?.join(", "))
    );
  }

  private date(name: string): Date | undefined {
    const text = this.get(name);

    if (text === undefined || !text.includes("-", 4) || text.startsWith("D:")) {
      return parseDate(text);
    }

    // From the XMP metadata
    const date = new Date(text);

    return Number.isNaN(date.getTime()) ? undefined : date;
  }

  /** @internal Write entries of any name, or take them away with undefined. */
  write(entries: Readonly<Record<string, string | Date | undefined>>): void {
    this.writeAll(
      Object.entries(entries).map(([name, value]) => ({
        name,
        value: value instanceof Date ? formatDate(value) : value,
        xmpValue: value instanceof Date ? formatXmpDate(value) : value,
      })),
    );
  }

  /** All at once, because a program can have kept hundreds of KB in the XMP metadata. */
  private writeAll(entries: readonly Entry[]): void {
    let dict = this.objects.trailer.dict("Info");

    if (!dict) {
      dict = new PdfDict();
      this.objects.trailer.set("Info", this.objects.add(dict));
    }

    for (const { name, value } of entries) {
      dict.set(name, value === undefined ? undefined : PdfString.ofText(value));
    }

    const { xmp } = this;
    const changes = entries.flatMap(({ name, xmpValue }) => {
      const property = XMP_PROPERTIES[name] as XmpProperty | undefined;
      const values = property && xmp?.get(property);
      // What was read can be written back. Several authors stay several, and the title in other languages says the same
      const isSame =
        values !== undefined &&
        (property?.kind === "Alt" ? values[0] : values.join(", ")) === xmpValue;

      return property && !isSame ? [{ property, xmpValue }] : [];
    });

    if (xmp && changes.length > 0) {
      this.editXmp(xmp, () => {
        for (const { property, xmpValue } of changes) {
          xmp.set(property, xmpValue === undefined ? undefined : [xmpValue]);
        }
      });
    }
  }

  /** @internal */
  changeXmp(change: (xmp: Xmp) => void): void {
    this.createXmp();

    const { xmp } = this;

    if (xmp) {
      this.editXmp(xmp, change);
    }
  }

  /**
   * @internal Say what the properties are that programs have added, which PDF/A asks for. Gives
   * the names of those where that cannot be said.
   */
  describeProperties(): string[] {
    let others: string[] = [];

    this.changeXmp(xmp => {
      others = xmp.describeOthers();
    });

    return others;
  }

  /** @internal */
  getXmp(property: XmpProperty): string | undefined {
    return this.xmp?.get(property)?.[0];
  }

  private editXmp(xmp: Xmp, change: (xmp: Xmp) => void): void {
    // If there is an error meanwhile, the file still has what it had before
    this.read = undefined;
    change(xmp);

    const text = xmp.toString();
    const data = new TextEncoder().encode(text);

    this.catalog.stream("Metadata")?.setData(data);

    // Half of a character is another one in the file, so that has to be read again
    if (!/\p{Surrogate}/u.test(text)) {
      this.read = { data, xmp };
    }
  }

  /** @internal */
  get xmp(): Xmp | undefined {
    const stream = this.catalog.stream("Metadata");

    if (!stream) {
      return undefined;
    }

    const { data } = decodeStream(stream);

    // Callers have the stream as well, and can give it other data
    if (!this.read || !sameBytes(this.read.data, data)) {
      this.read = { data, xmp: Xmp.parse(decodeXml(data)) };
    }

    return this.read.xmp;
  }

  /** @internal Make XMP metadata of what is there, if the document has none. PDF/A asks for it. */
  createXmp(): void {
    if (this.catalog.stream("Metadata")) {
      return;
    }

    const stream = new PdfStream(
      new PdfDict({ Type: PdfName.of("Metadata"), Subtype: PdfName.of("XML") }),
      new TextEncoder().encode(Xmp.parse("").toString()),
    );
    const entries = Object.keys(XMP_PROPERTIES).flatMap(name => {
      const value = this.get(name);
      const date = name.endsWith("Date") ? parseDate(value) : undefined;

      return value === undefined
        ? []
        : [{ name, value, xmpValue: date ? formatXmpDate(date) : value }];
    });

    this.catalog.set("Metadata", this.objects.add(stream));

    this.writeAll(entries);
  }
}

/** XMP is UTF-8 nearly always, but can be UTF-16. */
function decodeXml(bytes: Uint8Array): string {
  const [first, second] = bytes;
  const encoding =
    (first === 0xfe && second === 0xff) || (first === 0 && second === 0x3c)
      ? "utf-16be"
      : (first === 0xff && second === 0xfe) || (first === 0x3c && second === 0)
        ? "utf-16le"
        : "utf-8";

  return new TextDecoder(encoding).decode(bytes);
}
