# PDF/A: documents to keep

PDF/A is the standard for documents that somebody has to open in 30 years (ISO 19005). Everything that is needed
to show them is in the file: the fonts, and what the colors look like. Archives, courts and tax offices ask for it.

## Make one

The rules are in a package of their own:

```sh
npm install kradat @kradat/standards
```

```ts
import { standards } from "@kradat/standards";
import { Font, PdfDocument } from "kradat";

const pdf = PdfDocument.create({ plugins: [standards()] });

pdf.standards = ["PDF/A-3u"];
pdf.info.title = "Invoice 42";
pdf.addPage().drawText("Invoice 42", { x: 40, y: 40, font: Font.load(fontFile) });

const bytes = pdf.save();
```

`save()` adds what the standard asks for. If there is something in the document that it does not allow, that is a
`PdfError` with the code `standard`. Its message lists what that is, and on which page.

In production, that [is no reason to stop](documents.md#what-is-no-reason-to-stop): there is a warning in the console, and
you get a file that everyone can open, but that **does not say that it is PDF/A**. Otherwise, an archive or a tax office
would be the first to notice. If you have no use for such a file, stop:

```ts
const pdf = PdfDocument.create({
  plugins: [standards()],
  onError: error => {
    throw error;
  },
});
```

There are two that you can choose:

|            | Attachments                       |
| ---------- | --------------------------------- |
| `PDF/A-2u` | Only files that are PDF/A as well |
| `PDF/A-3u` | Files of any kind                 |

The "u" means that all text can be copied and searched. Such a file also fulfils the level "b", which many
offices ask for. Level "a" also asks for [tags](accessibility.md), and Kradat [does not check that yet](roadmap.md).

## What does not work

- **Standard fonts** such as `"Helvetica"`, because they are not in the file. Load a font, also for form fields.
- **CMYK**, unless the document says what its CMYK colors look like. Documents that you make are in sRGB.
- **Passwords**, JavaScript, and form fields that do something.
- **Hidden comments**, and layers that are only printed, or only shown.

## Invoices for people and computers

Such an invoice is a PDF/A-3 document with the same invoice as XML in it. The metadata says what the XML is. For
[Factur-X and ZUGFeRD](https://fnfe-mpe.org/factur-x/factur-x_en/), which France and Germany use:

```ts
const xml = new TextEncoder().encode("<rsm:CrossIndustryInvoice>…</rsm:CrossIndustryInvoice>");

pdf.attachments.add("factur-x.xml", xml, { mimeType: "text/xml", relationship: "Alternative" });
pdf.info.setProperties({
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

For the e-Tax invoice of Thailand, with the names that [the program of ETDA](https://github.com/ETDA/PdfAConverter)
uses:

```ts
const xml = new TextEncoder().encode("<rsm:TaxInvoice_CrossIndustryInvoice>…");

pdf.attachments.add("ETDA-invoice.xml", xml, { mimeType: "text/xml", relationship: "Alternative" });
pdf.info.setProperties({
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

Kradat does not make the XML, and does not check it. Set `pdf.standards = ["PDF/A-3u"]` for these documents, too.

## Sign one

Set the standard first, and then [sign](signatures.md). The signed file is PDF/A as well.

## Files that you have

`pdf.standards` is what a file says about itself, and needs no plugin to read it. That can be any of them, such as
`PDF/A-1b`, and does not mean that it is true.

You can set it for a file that you have opened. Kradat then puts right what nobody sees, and lists the rest. If a
font is missing in the file, the program that the file comes from has to make it anew.

```ts
const pdf = PdfDocument.load(contractFile, {
  plugins: [standards()],
  onError: error => console.log(error.message),
});

console.log(pdf.standards);

pdf.standards = ["PDF/A-2u"];
pdf.save({ incremental: false });
```

Kradat knows what its own documents can have, and what is usual in other files. It does not know every rule of the
standard, for example about JPEG 2000 and inks for printing. To be sure about files from other programs, check them
with [veraPDF](https://verapdf.org), which is free.

## In the API

[Open and save](api.md#open-and-save) · [Information](api.md#information) · [Errors](api.md#errors)
