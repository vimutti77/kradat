# PDF/A: documents to keep

PDF/A is the standard for documents that somebody has to open in 30 years (ISO 19005). Everything that is needed
to show them is in the file: the fonts, and what the colors look like. Archives, courts and tax offices ask for it.

## Make one

```ts
import * as k from "kradat";

const pdf = k.createPdf();

k.updateInfo(pdf, { title: "Invoice 42" });
k.setTargetStandards(pdf, ["PDF/A-3u"]);
k.drawText(k.addPage(pdf), { text: "Invoice 42", x: 40, y: 40 }, { font: k.loadFont(fontFile) });

const bytes = k.savePdf(pdf);
```

It does not matter if you call `setTargetStandards()` before or after you draw. `savePdf()` adds what the standard asks for.
If there is something in the document that it does not allow, that is a `PdfError` with the code `standard`. Its message
lists what that is, and on which page.

In production, that [is no reason to stop](documents.md#what-is-no-reason-to-stop): there is a warning in the console, and
you can save a file that everyone can open, but that **does not say that it is PDF/A**. Otherwise, an archive or a tax
office would be the first to notice. `pdf.standards` tells you after you have saved:

```ts
const pdf = k.loadPdf(file, { onError: error => console.log(error.message) });

k.setTargetStandards(pdf, ["PDF/A-3u"]);

const bytes = k.savePdf(pdf);

if (!pdf.standards.includes("PDF/A-3u")) {
  console.log("This invoice is not for the archive");
}
```

The target belongs to the document, and is looked at each time that you save. `mergePdfs()` and `extractPages()` make another
document, so set it there.

There are six that you can choose:

|                                    | Attachments                       |
| ---------------------------------- | --------------------------------- |
| `PDF/A-2b`, `PDF/A-2u`, `PDF/A-2a` | Only files that are PDF/A as well |
| `PDF/A-3b`, `PDF/A-3u`, `PDF/A-3a` | Files of any kind                 |

The "u" means that all text can be copied and searched. Take it for documents that you make: such a file also fulfils the
level "b", which many offices ask for. The "b" itself is for files of others, such as scans, where nobody can say which
letters are shown. The "a" also asks for [tags](accessibility.md), and Kradat for
[words for each picture](accessibility.md#pictures), which the standard only recommends. For a document that people can
read with a screen reader, add [PDF/UA](accessibility.md#pdfua-check-it), which asks for more:
`["PDF/A-3a", "PDF/UA-1"]`.

## What does not work

- **Standard fonts** such as `"Helvetica"`, because they are not in the file. Load a font, also for form fields.
- **CMYK**, unless the document says what its CMYK colors look like. Documents that you make are in sRGB.
- **Passwords**, JavaScript, and form fields that do something.
- **Hidden comments**, and layers that are only printed, or only shown.
  [`flattenLayers()`](drawing.md#remove-hidden-layers) makes layers a part of the pages.

## Invoices for people and computers

Such an invoice is a PDF/A-3 document with the same invoice as XML in it. The metadata says what the XML is. For
[Factur-X and ZUGFeRD](https://fnfe-mpe.org/factur-x/factur-x_en/), which France and Germany use:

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

`ConformanceLevel` is how much of the invoice the XML has: `MINIMUM`, `BASIC WL`, `BASIC`, `EN 16931`, `EXTENDED` or
`XRECHNUNG`, exactly as they are here. It has to be the same as what the XML says about itself. The `relationship` depends on
it:

| `relationship`  | When                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------- |
| `"Alternative"` | The XML has all that the pages have. In Germany, all levels from `BASIC` on have to have this one |
| `"Data"`        | The pages have more than the XML, as with `MINIMUM` and `BASIC WL`                                |
| `"Source"`      | The pages were made from the XML. Only for France                                                 |

With `XRECHNUNG`, the file is called `xrechnung.xml`, also as the `DocumentFileName`.

[Mustang](https://www.mustangproject.org/commandline/) is a free program that checks the finished file, both the XML and
PDF/A: `java -jar Mustang-CLI.jar --action validate --source invoice.pdf`.

For the e-Tax invoice of Thailand, with the names that [the program of ETDA](https://github.com/ETDA/PdfAConverter)
uses:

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

Kradat does not make the XML, and does not check it. Call `setTargetStandards(pdf, ["PDF/A-3u"])` for these documents, too.

## Sign one

Call `setTargetStandards()` first, and then [sign](signatures.md). The signed file is PDF/A as well.

## Files that you have

`pdf.standards` is what a file says about itself. That can be any of them, such as `PDF/A-1b`, and does not mean that it is
true.

With `setTargetStandards()`, `savePdf()` puts right what nobody sees in the file, and lists the rest. If a font is missing in the file, the
program that the file comes from has to make it anew.

```ts
const pdf = k.loadPdf(contractFile, {
  onError: error => console.log(error.message),
});

console.log(pdf.standards);

k.setTargetStandards(pdf, ["PDF/A-2u"]);
k.savePdf(pdf, { incremental: false });
```

If a file should no longer say anything, use an empty list: `setTargetStandards(pdf, [])`.

When you change a file that says it is PDF/A, and do not call `setTargetStandards()`, `savePdf()` does what it can without the
rules:

- With a password, or with text in a font that is not in the file, it cannot be PDF/A anymore. So it does not say that
  anymore, and there is a warning.
- With anything else that is new, such as a drawing or an attachment, there is a warning that nobody has checked it. The
  file still says that it is PDF/A.
- If you only [fill in](forms.md) or [sign](signatures.md) it, turn or move its pages, or change its title, nothing
  happens.

Kradat knows what its own documents can have, and what is usual in other files. It does not know every rule of the
standard, for example about JPEG 2000 and inks for printing. To be sure about files from other programs, check them
with [veraPDF](https://verapdf.org), which is free.

## In the API

[Open and save](api.md#open-and-save) · [Information](api.md#information) · [Errors](api.md#errors)
