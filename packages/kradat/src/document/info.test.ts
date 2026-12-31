import { countCalls, makePdf, ONE_PAGE, streamSource, textOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { setTargetStandards } from "../standards/target-standards";
import { formatDate, parseDate } from "../syntax/date";
import { decodeStream } from "../syntax/filters";
import { PdfDict, PdfName, PdfStream } from "../syntax/values";
import { deflate } from "../syntax/zlib";
import { createPdf, type CreatePdfOptions } from "./create";
import type { PdfDocument } from "./document";
import { getInfoEntry, getXmpProperties, setInfoEntry, updateXmpProperties } from "./info-entries";
import { loadPdf } from "./load";
import { addPage } from "./pages";
import { savePdf } from "./save";
import { updateInfo } from "./update-info";
import { Xmp } from "./xmp";

const reload = (pdf: PdfDocument): PdfDocument => loadPdf(savePdf(pdf));

/** A document with a page, because one without cannot be opened by viewers */
function newPdf(options?: CreatePdfOptions): PdfDocument {
  const pdf = createPdf(options);

  addPage(pdf);

  return pdf;
}

const XMP = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><!-- a comment -->
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:dublin="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/" pdf:Producer="A &amp; B" xmp:CreateDate='2020-01-02T03:04:05+07:00'>
   <dublin:title><rdf:Alt><rdf:li xml:lang="de">Titel</rdf:li><rdf:li xml:lang="x-default">Title &lt;1&gt;</rdf:li></rdf:Alt></dublin:title>
   <dublin:creator><rdf:Seq><rdf:li>One</rdf:li><rdf:li>Two</rdf:li></rdf:Seq></dublin:creator>
  </rdf:Description>
  <rdf:Description rdf:about="" xmlns:own="https://example.com/own/"><own:Thing own:a="1">kept</own:Thing></rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;

const withXmp = (info = ""): PdfDocument =>
  loadPdf(
    makePdf({
      objects: {
        ...ONE_PAGE,
        1: "<</Pages 2 0 R/Metadata 4 0 R>>",
        4: streamSource(XMP, "/Type/Metadata/Subtype/XML"),
        5: `<<${info}>>`,
      },
      trailer: "/Info 5 0 R",
    }),
  );

const xmpOf = (pdf: PdfDocument): string => {
  const stream = pdf.catalog.stream("Metadata");

  return stream ? textOf(decodeStream(stream).data) : "";
};

describe("info", () => {
  it("is written and read", () => {
    const pdf = newPdf();
    const date = new Date("2026-12-28T10:30:00Z");

    updateInfo(pdf, { title: "ใบกำกับภาษี" });
    updateInfo(pdf, { author: "Someone" });
    updateInfo(pdf, { subject: "About" });
    updateInfo(pdf, { keywords: ["one", "two words"] });
    updateInfo(pdf, { creator: "Test" });
    updateInfo(pdf, { modified: date });
    setInfoEntry(pdf, { name: "Own", value: "value" });

    const again = reload(pdf);
    const { info } = again;

    expect(info.title).toBe("ใบกำกับภาษี");
    expect(info.author).toBe("Someone");
    expect(info.subject).toBe("About");
    expect(info.keywords).toEqual(["one", "two words"]);
    expect(info.creator).toBe("Test");
    expect(info.modified).toEqual(date);
    expect(info.created).toBeInstanceOf(Date);
    expect(getInfoEntry(again, "Own")).toBe("value");
  });

  it("tells that a keyword with a comma is several ones", () => {
    const told: string[] = [];
    const pdf = newPdf({ onWarning: ({ message }) => told.push(message) });

    updateInfo(pdf, { keywords: ["one", "two words"] });
    expect(told).toEqual([]);

    updateInfo(pdf, { keywords: ["one", "Doe, Jane"] });
    expect(pdf.info.keywords).toEqual(["one", "Doe", "Jane"]);
    expect(told).toEqual([
      'The keyword "Doe, Jane" becomes several keywords in the file, because it contains a comma or a semicolon',
    ]);
  });

  // It became a text, which PDF does not allow for this entry, and dates were wrong in the XMP metadata
  it("can be what the file had", () => {
    const source = newPdf();

    updateInfo(source, { title: "One", created: new Date("2026-01-02T03:04:05Z") });
    // They need the XMP metadata
    setTargetStandards(source, ["PDF/A-2b"]);

    const pdf = reload(source);
    const dict = pdf.objects.trailer.dict("Info")!;

    dict.set("Trapped", PdfName.of("True"));

    for (const name of ["Trapped", "CreationDate"]) {
      setInfoEntry(pdf, { name, value: getInfoEntry(pdf, name)! });
    }

    expect(dict.name("Trapped")).toBe("True");
    expect(getXmpProperties(pdf, "http://ns.adobe.com/xap/1.0/").CreateDate).toBe(
      "2026-01-02T03:04:05Z",
    );
    setInfoEntry(pdf, { name: "Trapped", value: "False" });
    expect(dict.name("Trapped")).toBe("False");
  });

  it("is removed by null", () => {
    const pdf = newPdf();

    updateInfo(pdf, { title: "x" });
    updateInfo(pdf, { title: null, keywords: [], created: null });

    const again = reload(pdf);
    const { info } = again;

    expect(info.title).toBeUndefined();
    expect(info.keywords).toEqual([]);
    expect(info.created).toBeUndefined();
  });

  it("can be that of another document", () => {
    const pdf = newPdf();
    const other = newPdf();

    updateInfo(other, { title: "Bill", keywords: ["one"], created: new Date(0) });
    updateInfo(pdf, { title: "x", subject: "y" });
    updateInfo(pdf, other.info);

    const { info } = reload(pdf);

    expect([info.title, info.keywords, info.created]).toEqual(["Bill", ["one"], new Date(0)]);
    // The other one does not have it, so it stays
    expect(info.subject).toBe("y");
  });

  it("does not have keywords that are no texts", () => {
    const told: string[] = [];
    const pdf = newPdf({ onError: ({ message }) => told.push(message) });

    updateInfo(pdf, { keywords: ["one"] });

    for (const keywords of [["two", null], ["two", 5], "two", {}]) {
      updateInfo(pdf, { keywords: keywords as string[] });
    }

    expect(pdf.info.keywords).toEqual(["one"]);
    expect(told).toHaveLength(4);
    expect(new Set(told)).toEqual(
      new Set(["The keywords of a document have to be a list of texts"]),
    );
  });

  it("comes from the XMP metadata if the dictionary does not have it", () => {
    const pdf = withXmp("/Producer(from the dictionary)");
    const { info } = pdf;

    expect(info.title).toBe("Title <1>");
    expect(info.author).toBe("One, Two");
    expect(info.producer).toBe("from the dictionary");
    expect(info.created).toEqual(new Date("2020-01-01T20:04:05Z"));
    expect(info.subject).toBeUndefined();
  });

  it("changes the XMP metadata as well, and keeps the rest of it", () => {
    const pdf = withXmp();

    updateInfo(pdf, { title: "New & <better>" });
    updateInfo(pdf, { producer: "Me" });
    updateInfo(pdf, { author: null });
    updateInfo(pdf, { modified: new Date("2026-01-02T03:04:05.678Z") });

    const saved = reload(pdf);
    const xmp = xmpOf(saved);

    expect(saved.info.title).toBe("New & <better>");
    expect(xmp).toContain("New &amp; &lt;better&gt;");
    expect(xmp).not.toContain("Titel");
    expect(xmp).not.toContain("A &amp; B");
    expect(xmp).not.toContain("One");
    expect(xmp).toContain(">2026-01-02T03:04:05Z<");
    expect(xmp).toContain('<own:Thing own:a="1">kept</own:Thing>');

    // The XMP alone says the same
    saved.objects.trailer.delete("Info");
    expect(saved.info.title).toBe("New & <better>");
    expect(saved.info.producer).toBe("Me");
    expect(saved.info.author).toBeUndefined();
  });

  it("can make XMP metadata of what is there", () => {
    const pdf = newPdf();

    updateInfo(pdf, { title: "ก" });
    updateInfo(pdf, { created: new Date("2026-01-02T03:04:05Z") });
    pdf.info.createXmp();
    updateInfo(pdf, { author: "Later" });

    const saved = reload(pdf);

    saved.objects.trailer.delete("Info");
    expect(saved.info.title).toBe("ก");
    expect(saved.info.author).toBe("Later");
    expect(saved.info.created).toEqual(new Date("2026-01-02T03:04:05Z"));
  });

  // What is read can be written back, and that changes nothing. It lost the titles in other languages
  it("keeps a title in several languages if it is set to what it is", () => {
    const pdf = newPdf();

    updateInfo(pdf, { title: "Hello" });
    pdf.info.createXmp();

    const stream = pdf.catalog.stream("Metadata")!;
    const xml = (): string => textOf(decodeStream(stream).data);

    stream.setData(
      new TextEncoder().encode(
        xml().replace("Hello</rdf:li>", 'Hello</rdf:li><rdf:li xml:lang="de">Hallo</rdf:li>'),
      ),
    );
    updateInfo(pdf, { title: "Hello" });
    expect(xml()).toContain("Hallo");
    updateInfo(pdf, { title: "Bye" });
    expect(xml()).not.toContain("Hallo");
    expect(pdf.info.title).toBe("Bye");
  });

  // The metadata has each author apart, and the property all of them in one text. They became one author
  it("keeps several authors if they are set to what they are", () => {
    const pdf = newPdf();

    updateInfo(pdf, { author: "Mali" });
    pdf.info.createXmp();

    const stream = pdf.catalog.stream("Metadata")!;
    const xml = (): string => textOf(decodeStream(stream).data);

    stream.setData(
      new TextEncoder().encode(
        xml().replace("Mali</rdf:li>", "Mali</rdf:li><rdf:li>Jane</rdf:li>"),
      ),
    );
    pdf.catalog.dict("Info");
    updateInfo(pdf, { author: "Mali, Jane" });
    expect(xml()).toContain("<rdf:li>Jane</rdf:li>");
    updateInfo(pdf, { author: "Jane" });
    expect(xml()).not.toContain("Mali");
  });

  it("can have the properties of a standard", () => {
    const pdf = newPdf();
    const namespace = "urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#";
    const set = (values: Record<string, string>) =>
      updateXmpProperties(pdf, { namespace, prefix: "fx", description: "Factur-X <1>", values });

    expect(getXmpProperties(pdf, namespace)).toEqual({});
    set({ DocumentType: "INVOICE", Version: "1.0" });
    set({ Version: "2.0 & more" });

    const saved = reload(pdf);
    const xmp = xmpOf(saved);

    expect(getXmpProperties(saved, namespace)).toEqual({
      DocumentType: "INVOICE",
      Version: "2.0 & more",
    });
    // PDF/A wants to know what they are, once for all of them
    expect(xmp.split("<pdfaSchema:namespaceURI>")).toHaveLength(2);
    expect(xmp).toContain("<pdfaSchema:schema>Factur-X &lt;1&gt;</pdfaSchema:schema>");
    expect(
      xmp
        .split("<pdfaProperty:name>")
        .slice(1)
        .map(part => part.split("<")[0]),
    ).toEqual(["DocumentType", "Version"]);
  });

  // "Doe, Jane" and "Roe" were one text, as if there were three, and two languages were "Hello, Hallo"
  it("has lists of texts, and the text of the usual language", () => {
    const warnings: string[] = [];
    const pdf = newPdf({ onWarning: ({ message }) => warnings.push(message) });
    const namespace = "urn:own";
    const own = { namespace, prefix: "own", description: "Own" };
    const list = (kind: string, ...items: string[]) =>
      `<rdf:${kind}>${items.join("")}</rdf:${kind}>`;
    const set = (properties: string): void => {
      pdf.info.createXmp();
      pdf.catalog
        .stream("Metadata")!
        .setData(
          new TextEncoder().encode(
            `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:o="${namespace}" o:Short="1">${properties}</rdf:Description></rdf:RDF>`,
          ),
        );
    };
    const greetings = list(
      "Alt",
      '<rdf:li xml:lang="de">Hallo</rdf:li>',
      '<rdf:li xml:lang="x-default">Hello</rdf:li>',
    );

    set(
      [
        `<o:Authors>${list("Seq", "<rdf:li>Doe, Jane</rdf:li>", "<rdf:li>Roe</rdf:li>")}</o:Authors>`,
        `<o:Words>${list("Bag", "<rdf:li>one</rdf:li>")}</o:Words>`,
        `<o:Greeting>${greetings}</o:Greeting>`,
        '<o:Size rdf:parseType="Resource"><o:Width>1</o:Width><o:Height>2</o:Height></o:Size>',
        `<o:History>${list("Seq", '<rdf:li rdf:parseType="Resource"><o:When>1</o:When></rdf:li>')}</o:History>`,
      ].join(""),
    );

    const values = getXmpProperties(pdf, namespace);

    expect(values).toEqual({
      ...{ Short: "1", Authors: ["Doe, Jane", "Roe"], Words: ["one"], Greeting: "Hello" },
    });
    expect(warnings).toEqual(
      ["Size", "History"].map(
        name =>
          `The property "${name}" of the metadata is more complex than a text or a list of texts`,
      ),
    );

    // What was read can be written back, and that changes nothing
    updateXmpProperties(pdf, { ...own, values });
    expect(getXmpProperties(reload(pdf), namespace)).toEqual(values);

    const xmp = xmpOf(reload(pdf));

    expect(xmp).toContain("Hallo");
    expect(xmp).toContain("<o:Width>1</o:Width>");
    expect([...xmp.matchAll(/pdfaProperty:valueType>([^<]+)</g)].map(([, type]) => type)).toEqual([
      ...["seq Text", "bag Text", "Lang Alt", "Text", "Text", "Text"],
    ]);

    updateXmpProperties(pdf, { ...own, values: { Greeting: "Bye", Words: [], Authors: ["Me"] } });
    expect(getXmpProperties(reload(pdf), namespace)).toEqual({
      ...{ Short: "1", Authors: ["Me"], Words: [], Greeting: "Bye" },
    });
  });

  // It stopped the program in production, although a wrong `pdf.info.title` does not
  it("leaves a property as it is that is set to something wrong", () => {
    const told: string[] = [];
    const pdf = newPdf({ onError: ({ message }) => told.push(message) });
    const own = { namespace: "urn:own", prefix: "own", description: "Own" };
    const wrong = { A: ["a", 1], B: 6, C: 5 } as unknown as Record<string, string>;

    updateXmpProperties(pdf, { ...own, values: { A: "1", B: "2" } });
    updateXmpProperties(pdf, { ...own, values: { ...wrong, D: "4" } });
    expect(getXmpProperties(pdf, own.namespace)).toEqual({ A: "1", B: "2", D: "4" });
    expect(told).toEqual([
      'The value of "A" cannot be of the type number',
      'The value of "B" cannot be of the type number',
      'The value of "C" cannot be of the type number',
    ]);
    // During development, nothing is set
    expect(() =>
      updateXmpProperties(createPdf(), { ...own, values: { A: ["a", 1 as unknown as string] } }),
    ).toThrow('The value of "A" cannot be');
  });

  // Each part of a structure can be an attribute, as Adobe writes the history of a file. They were empty texts, which
  // took the place of the history when somebody wrote them back
  it("does not take structures for texts, and knows addresses", () => {
    const told: string[] = [];
    const pdf = newPdf({ onWarning: ({ message }) => told.push(message) });
    const own = { namespace: "urn:own", prefix: "own", description: "Own" };
    const source = [
      '<o:History><rdf:Seq><rdf:li o:action="saved" o:when="today"/></rdf:Seq></o:History>',
      '<o:Size o:width="1" o:height="2"/>',
      '<o:Site rdf:resource="https://example.com/a"/>',
      '<o:Sites><rdf:Bag><rdf:li rdf:resource="https://example.com/b"/></rdf:Bag></o:Sites>',
      '<o:Empty xml:lang="en"/>',
      '<o:Text o:note="1">words</o:Text>',
      '<o:Word xml:lang="de">Hallo</o:Word>',
    ];

    pdf.info.createXmp();
    pdf.catalog
      .stream("Metadata")!
      .setData(
        new TextEncoder().encode(
          `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:o="urn:own">${source.join("")}</rdf:Description></rdf:RDF>`,
        ),
      );

    const values = getXmpProperties(pdf, "urn:own");

    expect(values).toEqual({
      ...{ Site: "https://example.com/a", Sites: ["https://example.com/b"] },
      ...{ Empty: "", Text: "words", Word: "Hallo" },
    });
    expect(told).toHaveLength(2);

    updateXmpProperties(pdf, { ...own, values });

    const xmp = xmpOf(reload(pdf));

    for (const kept of source.filter((_, i) => i !== 5)) {
      expect(xmp).toContain(kept);
    }

    // As in `fillForm()`, and not an error
    updateXmpProperties(pdf, { ...own, values: { Text: undefined, Word: "Hi" } });
    expect(getXmpProperties(pdf, "urn:own")).toEqual({ ...values, Word: "Hi" });
  });

  // They came to the end each time, so a signed file got new metadata although it says the same
  it("stays in its order if a property is set again", () => {
    const pdf = newPdf();
    const setFor = (name: string, value = "1"): void =>
      updateXmpProperties(pdf, {
        namespace: `urn:${name}`,
        prefix: name,
        description: name,
        values: { Kind: value },
      });

    setFor("a");
    setFor("b");

    const before = xmpOf(pdf);

    setFor("a");
    expect(xmpOf(pdf)).toBe(before);
    setFor("a", "2");
    expect(xmpOf(pdf)).toBe(before.replace(">1</a:Kind>", ">2</a:Kind>"));

    // Damaged files can have it twice, and only one is left
    const twice = before.replace(/<a:Kind.*?<\/a:Kind>/, all => all + all);

    pdf.catalog.stream("Metadata")!.setData(new TextEncoder().encode(twice));
    expect(xmpOf(pdf)).not.toBe(before);
    setFor("a");
    expect(xmpOf(pdf)).toBe(before);
  });

  it("finds the properties of a standard whatever their prefix is", () => {
    const pdf = withXmp();

    expect(getXmpProperties(pdf, "https://example.com/own/")).toEqual({ Thing: "kept" });
    expect(getXmpProperties(pdf, "http://ns.adobe.com/xap/1.0/")).toEqual({
      CreateDate: "2020-01-02T03:04:05+07:00",
    });
  });

  it("does not take properties that XML cannot have", () => {
    const pdf = newPdf();
    const properties = { namespace: "a:b", prefix: "p", description: "", values: {} };

    expect(() => updateXmpProperties(pdf, { ...properties, prefix: "a b" })).toThrow("a b");
    expect(() => updateXmpProperties(pdf, { ...properties, values: { "<a>": "" } })).toThrow("<a>");
    expect(() => updateXmpProperties(pdf, { ...properties, prefix: "dc" })).toThrow(
      "Use another prefix for the namespace a:b",
    );
    expect(() => updateXmpProperties(pdf, { ...properties, namespace: "" })).toThrow("a namespace");
  });

  // With another prefix, the title was another one in the metadata than in the document
  it("does not take properties that Kradat writes itself, whatever their prefix is", () => {
    const pdf = newPdf();

    updateInfo(pdf, { title: "One" });

    for (const namespace of [
      "http://purl.org/dc/elements/1.1/",
      "http://ns.adobe.com/pdf/1.3/",
      "http://www.aiim.org/pdfa/ns/id/",
    ]) {
      expect(() =>
        updateXmpProperties(pdf, {
          ...{ namespace, prefix: "dublin", description: "" },
          values: { title: "Two" },
        }),
      ).toThrow("updateInfo()");
    }

    expect(loadPdf(savePdf(pdf)).info.title).toBe("One");
  });

  it("survives metadata that is not XML", () => {
    const pdf = loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Pages 2 0 R/Metadata 4 0 R>>",
          4: streamSource("</a><b c='d>< <&#x110000;&nope;", "/Type/Metadata"),
        },
      }),
    );

    expect(pdf.info.title).toBeUndefined();
    updateInfo(pdf, { title: "New" });
    expect(reload(pdf).info.title).toBe("New");
  });

  // Design programs keep a history in it, which can be hundreds of KB. All of it was read for each value
  it("reads the XMP metadata only once", () => {
    const pdf = withXmp();
    const { info } = pdf;
    const reads = countCalls(Xmp, "parse", () => {
      expect([info.title, info.author, info.producer]).toEqual(["Title <1>", "One, Two", "A & B"]);
      updateInfo(pdf, { title: "New", author: "Three" });
      updateXmpProperties(pdf, {
        namespace: "a:b",
        prefix: "p",
        description: "",
        values: { A: "1" },
      });
      expect(getXmpProperties(pdf, "a:b")).toEqual({ A: "1" });
    });

    expect(reads).toBe(1);
  });
});

describe("XMP metadata of other programs", () => {
  const withMetadata = (xml: string): PdfDocument =>
    loadPdf(
      makePdf({
        objects: {
          ...ONE_PAGE,
          1: "<</Pages 2 0 R/Metadata 4 0 R>>",
          4: streamSource(textOf(new TextEncoder().encode(xml)), "/Type/Metadata/Subtype/XML"),
        },
      }),
    );
  const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
  const DC = "http://purl.org/dc/elements/1.1/";

  // With 1000 comments that have no end, the title came after minutes
  it("takes no longer if something in it has no end", () => {
    for (const start of [
      "<!--",
      "<?",
      "<!",
      "<![CDATA[",
      "<a ",
      '<a "',
      "<a b='",
      "</a ",
      "<",
      "&",
    ]) {
      const pdf = withMetadata(`${XMP}${start.repeat(20_000)}`);

      expect(pdf.info.title).toBe("Title <1>");
      updateInfo(pdf, { title: "New" });
      expect(reload(pdf).info.title).toBe("New");
    }

    // As many levels as this were too many for the memory of functions
    expect(withMetadata("<a>".repeat(50_000)).info.title).toBeUndefined();
    expect(reload(withMetadata("<a>".repeat(50_000))).info.title).toBeUndefined();
  });

  it("can have names without a prefix, and signs that somebody forgot to write in another way", () => {
    const pdf = withMetadata(
      `<RDF xmlns="${RDF}"><Description about=""><title xmlns="${DC}">a < b</title></Description></RDF>`,
    );

    expect(pdf.info.title).toBe("a < b");
    updateInfo(pdf, { subject: "Sub" });
    expect([reload(pdf).info.title, reload(pdf).info.subject]).toEqual(["a < b", "Sub"]);
  });

  it("has dates in UTC if they do not say where, on every computer", () => {
    const { TZ } = process.env;

    try {
      for (const zone of ["Asia/Bangkok", "America/New_York"]) {
        process.env.TZ = zone;

        for (const [text, date] of Object.entries({
          "2020-01-02T03:04:05": "2020-01-02T03:04:05.000Z",
          "2020-01-02T03:04": "2020-01-02T03:04:00.000Z",
          "2020-01-02": "2020-01-02T00:00:00.000Z",
          "2020-01-02T03:04:05-05:00": "2020-01-02T08:04:05.000Z",
        })) {
          const { created } = withMetadata(XMP.replace("2020-01-02T03:04:05+07:00", text)).info;

          expect(created?.toISOString()).toBe(date);
        }
      }
    } finally {
      process.env.TZ = TZ;

      if (TZ === undefined) {
        delete process.env.TZ;
      }
    }
  });

  // Word processors put them into titles, and then no program could read the metadata
  it("has no signs that XML cannot have", () => {
    const pdf = withXmp();
    const values = { Text: "one\u000btwo\0\u0001\ufffe", List: ["a\rb", "a\tb\nc"] };

    updateXmpProperties(pdf, { namespace: "a:b", prefix: "p", description: 'x\n"y"', values });

    expect(xmpOf(reload(pdf))).not.toMatch(/[^\t\n\x20-\xff]/);
    expect(getXmpProperties(reload(pdf), "a:b")).toEqual({
      ...{ Text: "one two", List: ["a\rb", "a\tb\nc"] },
    });
  });
});

describe("XMP metadata that was read already", () => {
  const titled = (title: string) => new TextEncoder().encode(XMP.replace("Title &lt;1&gt;", title));

  it("is read again if an app replaces it", () => {
    const pdf = withXmp();
    const stream = pdf.catalog.stream("Metadata")!;

    expect(pdf.info.title).toBe("Title <1>");
    // It is as long as the one before
    stream.setData(titled("Title &lt;2&gt;"));
    expect(pdf.info.title).toBe("Title <2>");
    pdf.catalog.set("Metadata", new PdfStream(new PdfDict(), titled("Three")));
    expect(pdf.info.title).toBe("Three");
    pdf.catalog.delete("Metadata");
    expect(pdf.info.title).toBeUndefined();
  });

  it("is read again if only its filter changes", () => {
    const pdf = withXmp();
    const stream = new PdfStream(new PdfDict(), deflate(titled("Packed")));

    pdf.catalog.set("Metadata", stream);
    expect(pdf.info.title).toBeUndefined();
    stream.dict.set("Filter", PdfName.of("FlateDecode"));
    expect(pdf.info.title).toBe("Packed");
  });

  it("is what the file has, if a change ends with an error", () => {
    const pdf = withXmp();
    const title = { name: "dc:title", kind: "Alt" } as const;

    expect(() =>
      pdf.info.changeXmp(xmp => {
        xmp.set(title, ["Half done"]);
        throw new Error("No");
      }),
    ).toThrow("No");
    expect(pdf.info.title).toBe("Title <1>");
    expect(reload(pdf).info.title).toBe("Title <1>");
  });

  it("is what the file has, if a text has half of a character", () => {
    const pdf = withXmp();
    const get = (from: PdfDocument) => getXmpProperties(from, "a:b");

    updateXmpProperties(pdf, {
      ...{ namespace: "a:b", prefix: "p", description: "" },
      values: { Whole: "😀", Half: "😀".slice(0, 1) },
    });
    expect(get(pdf)).toEqual({ Whole: "😀", Half: "\ufffd" });
    expect(get(pdf)).toEqual(get(reload(pdf)));
  });
});

describe("dates", () => {
  it("are read in all their forms", () => {
    const dates: Record<string, string | undefined> = {
      "D:20261231235959+07'00'": "2026-12-31T16:59:59.000Z",
      "D:20261231235959-05'30'": "2027-01-01T05:29:59.000Z",
      "D:20261231235959Z": "2026-12-31T23:59:59.000Z",
      "D:20261231235959+07": "2026-12-31T16:59:59.000Z",
      "D:20261231235959": "2026-12-31T23:59:59.000Z",
      // The fraction was taken for a time zone, 12 hours and 34 minutes away
      "D:20261231235959.1234": "2026-12-31T23:59:59.000Z",
      "20261231": "2026-12-31T00:00:00.000Z",
      "D:2026": "2026-01-01T00:00:00.000Z",
      yesterday: undefined,
      "": undefined,
    };

    for (const [text, expected] of Object.entries(dates)) {
      expect(parseDate(text)?.toISOString()).toBe(expected as string);
    }
  });

  it("are written in UTC", () => {
    expect(formatDate(new Date("2026-12-31T23:59:59.999+07:00"))).toBe("D:20261231165959Z");
  });
});
