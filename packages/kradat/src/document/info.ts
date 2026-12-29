import { dateOf } from "../graphics/values";
import { formatDate, formatXmpDate, parseDate } from "../syntax/date";
import { PdfError, type Reporter } from "../syntax/errors";
import { decodeStream } from "../syntax/filters";
import type { ObjectStore } from "../syntax/store";
import { PdfDict, PdfName, PdfStream, PdfString } from "../syntax/values";
import { isKnownPrefix, type PropertySet, Xmp, type XmpProperty } from "./xmp";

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

/** What the names of elements can be (https://www.w3.org/TR/xml-names/), without rare characters */
const XML_NAME = /^[\p{L}_][\p{L}\p{N}._-]*$/u;

/**
 * What a document says about itself. Set a property to undefined to remove it.
 *
 * PDF files have this in two places, the information dictionary and XMP metadata.
 * Changes go to both, if the document has both.
 */
export class PdfInfo {
  /** @internal */
  constructor(
    private readonly objects: ObjectStore,
    private readonly catalog: PdfDict,
    private readonly reporter: Reporter,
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

  /** Words to find it by. */
  get keywords(): string[] {
    const text = this.get("Keywords") ?? "";

    return text
      .split(/[,;]/)
      .map(keyword => keyword.trim())
      .filter(keyword => keyword !== "");
  }

  set keywords(value: readonly string[] | undefined) {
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

  /**
   * Read any entry of the information dictionary, also one that a program made up.
   *
   * @param name The name of the entry, such as `Department`
   */
  get(name: string): string | undefined {
    const dict = this.objects.trailer.dict("Info");
    const property = XMP_PROPERTIES[name] as XmpProperty | undefined;

    return (
      dict?.text(name) ?? dict?.name(name) ?? (property && this.xmp?.get(property)?.join(", "))
    );
  }

  /**
   * Set any entry of the information dictionary.
   *
   * @param value The text, or undefined to remove the entry
   */
  set(name: string, value: string | undefined): void {
    this.write(name, value, value);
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

    if (date || !value) {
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

    if (xmp && property) {
      xmp.set(property, xmpValue === undefined ? undefined : [xmpValue]);
      this.writeXmp(xmp);
    }
  }

  /**
   * The properties that a standard has for its files, by its namespace. For example, those of
   * Factur-X say what kind of invoice is attached.
   *
   * @param namespace Such as `urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#`
   */
  getProperties(namespace: string): Record<string, string> {
    return this.xmp?.getAll(namespace) ?? {};
  }

  /** Set some of the properties of a standard. Others that it has stay as they are. */
  setProperties(properties: PropertySet): void {
    const { namespace, prefix, values } = properties;
    const wrong = [prefix, ...Object.keys(values)].find(name => !XML_NAME.test(name));

    if (wrong !== undefined) {
      throw new PdfError("invalid-use", `XML does not allow this name: ${wrong}`);
    }

    if (namespace === "" || isKnownPrefix(prefix)) {
      throw new PdfError(
        "invalid-use",
        namespace === ""
          ? "The properties need a namespace"
          : `The prefix ${prefix} belongs to the properties that every file can have`,
      );
    }

    this.changeXmp(xmp => xmp.setAll(properties));
  }

  /** @internal */
  changeXmp(change: (xmp: Xmp) => void): void {
    this.createXmp();

    const { xmp } = this;

    if (xmp) {
      change(xmp);
      this.writeXmp(xmp);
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

  private writeXmp(xmp: Xmp): void {
    this.catalog.stream("Metadata")?.setData(new TextEncoder().encode(xmp.toString()));
  }

  private get xmp(): Xmp | undefined {
    const stream = this.catalog.stream("Metadata");

    return stream && Xmp.parse(decodeXml(decodeStream(stream).data));
  }

  /** Give the document XMP metadata if it has none. Standards such as PDF/A ask for it. */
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
