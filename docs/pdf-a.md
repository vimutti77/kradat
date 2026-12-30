# PDF/A: documents to keep

This guide shows how to make PDF/A documents, electronic invoices such as Factur-X and ZUGFeRD, and how to convert
existing files.

PDF/A (ISO 19005) is the standard for documents that people still have to open in 30 years. The file contains everything
that is needed to show it, such as the fonts and the definition of its colors. Archives, courts and tax offices ask for
PDF/A.

## Make a PDF/A document

```ts
import * as k from "kradat";

const pdf = k.createPdf();

k.updateInfo(pdf, { title: "Invoice 42" });
k.setTargetStandards(pdf, ["PDF/A-3u"]);
k.drawText(k.addPage(pdf), { text: "Invoice 42", x: 40, y: 40 }, { font: k.loadFont(fontFile) });

const bytes = k.savePdf(pdf);
```

You can call `setTargetStandards()` before or after you draw. `savePdf()` then adds what the standard requires. If the
document contains something that the standard does not allow, there is a `PdfError` with the code `standard`. Its
message lists each problem and its page.

In production, [there is a warning instead](documents.md#errors-in-development-and-production). You get a file that everyone can
open, but it **does not declare that it is PDF/A**. Check `pdf.standards` after you save, so that you notice the problem
before an archive or a tax office does:

```ts
const pdf = k.loadPdf(file, { onError: error => console.log(error.message) });

k.setTargetStandards(pdf, ["PDF/A-3u"]);

const bytes = k.savePdf(pdf);

if (!pdf.standards.includes("PDF/A-3u")) {
  console.log("This invoice is not for the archive");
}
```

The target belongs to the document, and Kradat checks it each time that you save. `mergePdfs()` and `extractPages()`
make a new document, so set the target there again.

You can choose between six versions:

|                                    | Attachments                       |
| ---------------------------------- | --------------------------------- |
| `PDF/A-2b`, `PDF/A-2u`, `PDF/A-2a` | Only files that are PDF/A as well |
| `PDF/A-3b`, `PDF/A-3u`, `PDF/A-3a` | Files of any kind                 |

The letter at the end is the level:

- **"u"** means that people can copy and search all text. Use it for documents that you make. Such a file also fulfills
  level "b", which many offices ask for.
- **"b"** is for files from others, such as scans, where nobody can say which letters they show.
- **"a"** also requires [tags](accessibility.md). Kradat also requires [alternative text for each
  picture](accessibility.md#alternative-text-for-pictures), which the standard only recommends.

For a document that people can read with a screen reader, add [PDF/UA](accessibility.md#check-a-document-for-pdfua), which requires
more: `["PDF/A-3a", "PDF/UA-1"]`.

## What PDF/A does not allow

- **Standard fonts** such as `"Helvetica"`, because they are not in the file. Load a font file, also for form fields.
- **CMYK colors**, unless the document defines what they look like. Documents that you make use sRGB.
- **Passwords**, JavaScript, and form fields with actions.
- **Hidden comments**, and layers that only appear in print or only on the screen.
  [`flattenLayers()`](drawing.md#remove-hidden-layers) turns layers into normal page content.

## Invoices for people and computers

An electronic invoice such as Factur-X is a PDF/A-3 document that also contains the invoice as XML. People read the
pages, and programs read the XML. The metadata says what the XML is. This is how you add both for [Factur-X and
ZUGFeRD](https://fnfe-mpe.org/factur-x/factur-x_en/), which France and Germany use:

```ts
const xml = new TextEncoder().encode("<rsm:CrossIndustryInvoice>…</rsm:CrossIndustryInvoice>");

k.addAttachment(
  pdf,
  { name: "factur-x.xml", data: xml },
  { mimeType: "text/xml", relationship: "Alternative" },
);
k.updateXmpProperties(pdf, {
  namespace: "urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#",
  prefix: "fx",
  description: "Factur-X PDFA Extension Schema",
  values: {
    DocumentType: "INVOICE",
    DocumentFileName: "factur-x.xml",
    Version: "1.0",
    ConformanceLevel: "EN 16931",
  },
});
```

`ConformanceLevel` says how much of the invoice the XML contains. Use exactly one of these: `MINIMUM`, `BASIC WL`,
`BASIC`, `EN 16931`, `EXTENDED` or `XRECHNUNG`. It has to match the level in the XML itself. The `relationship` depends
on it:

| `relationship`  | When to use it                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------- |
| `"Alternative"` | The XML contains everything that the pages contain. Germany requires this for all levels from `BASIC` on |
| `"Data"`        | The pages contain more than the XML, as with `MINIMUM` and `BASIC WL`                                    |
| `"Source"`      | The pages were made from the XML. This is only for France                                                |

For `XRECHNUNG`, use `xrechnung.xml` as the name of the file and as the `DocumentFileName`.

To check the finished file, use [Mustang](https://www.mustangproject.org/commandline/), a free program that checks both
the XML and PDF/A: `java -jar Mustang-CLI.jar --action validate --source invoice.pdf`.

For the e-Tax invoice of Thailand, use the names from [the program of ETDA](https://github.com/ETDA/PdfAConverter):

```ts
const xml = new TextEncoder().encode("<rsm:TaxInvoice_CrossIndustryInvoice>…");

k.addAttachment(
  pdf,
  { name: "ETDA-invoice.xml", data: xml },
  { mimeType: "text/xml", relationship: "Alternative" },
);
k.updateXmpProperties(pdf, {
  namespace: "urn:etda:uncefact:data:standard:Invoice_CrossIndustryInvoice:2#",
  prefix: "rsm",
  description: "Electronic Tax Invoice PDFA Extension Schema",
  values: {
    DocumentType: "Tax Invoice",
    DocumentFileName: "ETDA-invoice.xml",
    Version: "2.0",
  },
});
```

Kradat does not make or check the XML. For all of these documents, also call `setTargetStandards(pdf, ["PDF/A-3u"])`.

## Sign a PDF/A document

Call `setTargetStandards()` first, and then [sign](signatures.md) the document. The signed file is PDF/A as well.

## Existing files

`pdf.standards` lists the standards that a file declares, such as `PDF/A-1b`. This does not prove that the file follows
them.

After `setTargetStandards()`, `savePdf()` fixes problems that nobody sees on the page, and lists the rest. If a font is
missing in the file, Kradat cannot fix it. The program that made the file has to export it again with the font.

```ts
const pdf = k.loadPdf(contractFile, {
  onError: error => console.log(error.message),
});

console.log(pdf.standards);

k.setTargetStandards(pdf, ["PDF/A-2u"]);
k.savePdf(pdf, { incremental: false });
```

To remove the declaration from a file, use an empty list: `setTargetStandards(pdf, [])`.

### Change a file that is PDF/A already

If you change such a file without calling `setTargetStandards()`, the result depends on the change:

- **A password, or text in a font that is not in the file:** the file cannot be PDF/A anymore. Kradat removes the
  declaration, and gives a warning.
- **Anything else that is new, such as a drawing or an attachment:** the file still declares that it is PDF/A. There is
  a warning that nobody has checked it.
- **Small changes:** you can [fill in](forms.md) or [sign](signatures.md) the file, rotate or move its pages, or change
  its title, without a warning.

Kradat checks everything that its own documents can contain, and what is common in other files. It does not check every
rule of the standard, for example those about JPEG 2000 and special inks. To be sure about files from other programs,
check them with [veraPDF](https://verapdf.org), which is free.

## In the API

[Open and save](api.md#open-and-save) · [Information](api.md#information) · [Errors](api.md#errors)
