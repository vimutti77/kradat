import type { DrawingContext } from "../graphics/context";
import { dateOf } from "../graphics/values";
import { sameBytes } from "../syntax/bytes";
import { formatDate, formatXmpDate, parseDate } from "../syntax/date";
import { PdfError, reportValue, whatIs } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import { canSet } from "../syntax/options";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, PdfStream, PdfString } from "../syntax/values";
import { Xmp, type XmpProperty } from "./xmp";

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
 * What a document says about itself. Set a property to undefined to remove it.
 *
 * PDF files have this in two places, the information dictionary and XMP metadata.
 * Changes go to both, if the document has both. For other entries, there are `getInfoEntry()` and
 * `setInfoEntry()`.
 */
export class PdfInfo {
  /** What was read last, and from what. To read it takes long if a program has kept a history in it */
  private read: { data: Uint8Array; xmp: Xmp } | undefined;

  /** @internal */
  constructor(
    private readonly objects: ObjectStore,
    private readonly catalog: PdfDict,
    private readonly reporter: Pick<DrawingContext, "report" | "warn">,
  ) {}

  /** The title of the document, which viewers can show instead of the name of the file. */
  get title(): string | undefined {
    return this.get("Title");
  }

  set title(value: string | undefined) {
    this.set("Title", value);
  }

  /** Who wrote it. */
  get author(): string | undefined {
    return this.get("Author");
  }

  set author(value: string | undefined) {
    this.set("Author", value);
  }

  /** What it is about. */
  get subject(): string | undefined {
    return this.get("Subject");
  }

  set subject(value: string | undefined) {
    this.set("Subject", value);
  }

  /** Words to find it by. Files have them as one text, so none of them can have a comma or a semicolon. */
  get keywords(): readonly string[] {
    const text = this.get("Keywords") ?? "";

    return text
      .split(/[,;]/)
      .map(keyword => keyword.trim())
      .filter(keyword => keyword !== "");
  }

  set keywords(value: readonly string[] | undefined) {
    if (value !== undefined && !Array.isArray(value)) {
      reportValue(
        this.reporter,
        `The keywords of a document are a list, and cannot be ${whatIs(value)}`,
        ". They stay as they were",
      );

      return;
    }

    const several = value?.find(keyword => /[,;]/.test(keyword));

    if (several !== undefined) {
      const message = `The keyword "${several}" is several ones in a file, because a comma or a semicolon is between them`;

      this.reporter.warn(new PdfError("unsupported", message), [message]);
    }

    this.set("Keywords", value?.length ? value.join(", ") : undefined);
  }

  /** The program that the content was made with. */
  get creator(): string | undefined {
    return this.get("Creator");
  }

  set creator(value: string | undefined) {
    this.set("Creator", value);
  }

  /** The program that made the PDF out of it. */
  get producer(): string | undefined {
    return this.get("Producer");
  }

  set producer(value: string | undefined) {
    this.set("Producer", value);
  }

  /** When the document was made. */
  get created(): Date | undefined {
    return this.date("CreationDate");
  }

  set created(value: Date | undefined) {
    this.setDate("CreationDate", value);
  }

  /** When the document was changed for the last time. Saving it does not change that. */
  get modified(): Date | undefined {
    return this.date("ModDate");
  }

  set modified(value: Date | undefined) {
    this.setDate("ModDate", value);
  }

  /** @internal See `getInfoEntry()`. */
  get(name: string): string | undefined {
    const dict = this.objects.trailer.dict("Info");
    const property = XMP_PROPERTIES[name] as XmpProperty | undefined;

    return (
      dict?.text(name) ?? dict?.name(name) ?? (property && this.xmp?.get(property)?.join(", "))
    );
  }

  /** @internal See `setInfoEntry()`. */
  set(name: string, value: string | undefined): void {
    if (canSet(value, "text or nothing", `value of "${name}"`, this.reporter)) {
      this.write(name, value, value);
    }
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

  private setDate(name: string, value: Date | undefined): void {
    const date = dateOf(value, this.reporter, ". The date stays as it was");

    if (date || value === undefined) {
      this.write(name, date && formatDate(date), date && formatXmpDate(date));
    }
  }

  private write(name: string, value: string | undefined, xmpValue: string | undefined): void {
    let dict = this.objects.trailer.dict("Info");

    if (!dict) {
      dict = new PdfDict();
      this.objects.trailer.set("Info", this.objects.add(dict));
    }

    dict.set(name, value === undefined ? undefined : PdfString.ofText(value));

    const { xmp } = this;
    const property = XMP_PROPERTIES[name] as XmpProperty | undefined;

    // Those in other languages say the same, so they stay as long as this one does
    const isSame = property?.kind === "Alt" && xmp?.get(property)?.[0] === xmpValue;

    if (xmp && property && !isSame) {
      this.editXmp(xmp, () => {
        xmp.set(property, xmpValue === undefined ? undefined : [xmpValue]);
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
    const values = Object.keys(XMP_PROPERTIES).map(name => [name, this.get(name)] as const);

    this.catalog.set("Metadata", this.objects.add(stream));

    for (const [name, value] of values) {
      const date = name.endsWith("Date") ? parseDate(value) : undefined;

      if (value !== undefined) {
        this.write(name, value, date ? formatXmpDate(date) : value);
      }
    }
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
