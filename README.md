# Kradat

[![npm](https://img.shields.io/npm/v/kradat)](https://www.npmjs.com/package/kradat)
[![CI](https://github.com/vimutti77/kradat/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/vimutti77/kradat/actions/workflows/ci.yml)

A PDF library for TypeScript: read, edit, create, fill in, sign and protect documents. The same code runs
in Bun, Node.js and browsers.

- **Edits existing files.** Find text and its position, fill in forms, add comments and merge documents. Damaged files
  open too, as they do in PDF viewers.
- **Simple coordinates.** Positions start at the top left corner of the page as people see it, even if the page is
  cropped or rotated.
- **Text in many languages.** Accents and vowel signs are where the font wants them. Lines break where readers expect
  it, even in Chinese, Japanese and Thai, which have no spaces between words. Hebrew and Arabic run from right to left.
  Arabic, Khmer and the scripts of India need [a
  plugin](https://vimutti77.github.io/kradat/guides/drawing.html#languages).
- **Tree-shakeable, with no dependencies.** One package includes everything, even signatures, PDF/A and SVG files. Your
  app loads only the functions that it uses.

## Install

```sh
npm install kradat
```

Kradat runs in Bun, in Node.js 22 or later, and in browsers released since the middle of 2023. It supports each version
of Node.js for as long as [Node.js itself does](https://nodejs.org/en/about/previous-releases). The types need
TypeScript 5.7 or later.

The API can still change before version 1.0. The [roadmap](https://vimutti77.github.io/kradat/roadmap.html) says what
comes next.

## Examples

Kradat takes the bytes of a file and returns bytes. You [read and write the
files](https://vimutti77.github.io/kradat/guides/documents.html#open-and-save) yourself. On [the
website](https://vimutti77.github.io/kradat/#examples), you can edit and run these examples.

### Create a document

```ts try=logo
import * as k from "kradat";

const pdf = k.createPdf();
const page = k.addPage(pdf, { size: "a4" });

k.drawImage(page, { image: logo, x: 40, y: 40 }, { height: 40 });
k.drawText(page, { text: "Invoice", x: 40, y: 110 }, { font: "Helvetica-Bold", fontSize: 24 });

// With a width, lines end between words
k.drawText(
  page,
  { text: "Thank you for your order. Please pay within 30 days.", x: 40, y: 150 },
  { width: 200 },
);

const bytes = k.savePdf(pdf);
```

Type `k.`, and your editor lists all functions. Named imports such as `import { drawText } from "kradat"` work as well.

For text that is not in Latin letters, [load a font](https://vimutti77.github.io/kradat/guides/drawing.html#font-files).
A longer example is [an invoice with a
table](https://vimutti77.github.io/kradat/guides/drawing.html#example-an-invoice-with-a-table):

<img src="docs/images/invoice.png" width="833" alt="An invoice with a logo, a table and a total">

### Add page numbers to a file

```ts try=file
const pdf = k.loadPdf(file);

for (const [index, page] of pdf.pages.entries()) {
  k.drawText(
    page,
    { text: `Page ${index + 1} of ${pdf.pages.length}`, x: page.width / 2, y: page.height - 30 },
    { align: "center" },
  );
}

const bytes = k.savePdf(pdf);
```

### Merge files

```ts try=file,otherFile
const bytes = k.savePdf(k.mergePdfs([file, otherFile]));
```

### Fill in a form

```ts try=formFile
const pdf = k.loadPdf(formFile);

k.fillForm(pdf, { "customer.name": "Mali", delivery: "post", agree: true });

const bytes = k.savePdf(pdf);
```

### Read the text

```ts try=file
import * as k from "kradat";

for (const page of k.loadPdf(file).pages) {
  console.log(k.extractText(page).text);
}
```

## What it cannot do

- **Turn a web page into a PDF.** With Kradat, you say where each text and picture goes. To convert HTML, print it with
  a browser.
- **Show pages, or turn them into pictures.** Use a viewer for that, [such as
  PDF.js](https://vimutti77.github.io/kradat/guides/documents.html#show-it-on-a-web-page).
- **Read scans.** Text in a picture needs text recognition (OCR).

## Other libraries

All of these are free, and run in Node.js and browsers. "–" means that a library cannot do
it, or only through its low-level objects.

|                                    | Kradat  | [LibPDF][libpdf] | [pdf-lib][pdf-lib] | [@cantoo/pdf-lib][cantoo] | [PDFKit][pdfkit]   | [jsPDF][jspdf] |
| ---------------------------------- | ------- | ---------------- | ------------------ | ------------------------- | ------------------ | -------------- |
| Create documents                   | ✓       | ✓                | ✓                  | ✓                         | ✓                  | ✓              |
| Open and change files              | ✓       | ✓                | ✓                  | ✓                         | –                  | –              |
| Merge and split                    | ✓       | ✓                | ✓                  | ✓                         | –                  | –              |
| Fill in and flatten forms          | ✓       | ✓                | ✓                  | ✓                         | –                  | –              |
| Add form fields                    | ✓       | ✓                | ✓                  | ✓                         | ✓                  | ✓              |
| Text extraction with positions     | ✓       | ✓                | –                  | in pieces                 | –                  | –              |
| Image extraction                   | ✓       | –                | –                  | ✓                         | –                  | –              |
| Open files with a password         | ✓       | ✓                | –                  | ✓                         | –                  | –              |
| Encryption                         | AES-256 | AES-256          | –                  | AES-256                   | AES-256            | RC4            |
| Incremental saves                  | ✓       | ✓                | –                  | ✓                         | –                  | –              |
| Sign                               | ✓       | ✓                | –                  | –                         | –                  | –              |
| Check signatures                   | ✓       | –                | –                  | –                         | –                  | –              |
| Annotations                        | ✓       | ✓                | –                  | –                         | add                | add            |
| Bookmarks                          | ✓       | –                | –                  | –                         | add                | add            |
| Attachments                        | ✓       | ✓                | add                | ✓                         | add                | –              |
| Line breaking in Japanese and Thai | ✓       | –                | –                  | –                         | Japanese, not Thai | –              |
| Arabic and Hebrew                  | ✓       | –                | in part            | in part                   | in part            | in part        |
| WOFF2 fonts                        | ✓       | –                | ✓                  | ✓                         | ✓                  | –              |
| Draw SVG files                     | ✓       | paths            | paths              | ✓                         | paths              | as a picture   |
| Draw HTML                          | –       | –                | –                  | –                         | –                  | in browsers    |
| PDF/A                              | ✓       | –                | –                  | ✓                         | ✓                  | –              |
| Tagged PDF, PDF/UA                 | ✓       | –                | –                  | –                         | ✓                  | –              |
| Redaction                          | ✓       | –                | –                  | –                         | –                  | –              |
| Dependencies                       | 0       | 12               | 4                  | 5                         | 11                 | 22             |

Compared in December 2026, with LibPDF 0.5.4, pdf-lib 1.17.1, @cantoo/pdf-lib 2.11.1, PDFKit 0.21.0 and jsPDF 4.2.1.

- **Redaction** means that the content is removed from the file, and not only covered.
- **Dependencies** are all other packages that npm installs with the library. For font files, the two pdf-libs need one
  more. For Arabic, Kradat needs `@kradat/plugin-harfbuzz`.

If something is wrong or out of date, [tell us](https://github.com/vimutti77/kradat/issues).

[libpdf]: https://github.com/LibPDF-js/core
[pdf-lib]: https://github.com/Hopding/pdf-lib
[cantoo]: https://github.com/cantoo-scribe/pdf-lib
[pdfkit]: https://github.com/foliojs/pdfkit
[jspdf]: https://github.com/parallax/jsPDF

## Documentation

**[Get started](https://vimutti77.github.io/kradat/get-started.html)**: make your first document, step by step

**[API](https://vimutti77.github.io/kradat/api/)**: all functions on one page

Guides:

- [Documents and pages](https://vimutti77.github.io/kradat/guides/documents.html): open, save, merge, split, number, protect, redact, bookmarks, attachments
- [Drawing](https://vimutti77.github.io/kradat/guides/drawing.html): text and fonts, shapes, images, stamps, layers
- [Reading text and images](https://vimutti77.github.io/kradat/guides/reading-text.html): extract and find text, with its positions, and get images
- [Links and comments](https://vimutti77.github.io/kradat/guides/annotations.html): add, read, change and flatten them
- [Forms](https://vimutti77.github.io/kradat/guides/forms.html): fill in, add, read and flatten fields
- [Tags for screen readers](https://vimutti77.github.io/kradat/guides/accessibility.html): say what is a title, a list or a table, and check it with PDF/UA
- [Signatures](https://vimutti77.github.io/kradat/guides/signatures.html): sign with a certificate, and check who has signed
- [PDF/A](https://vimutti77.github.io/kradat/guides/pdf-a.html): documents to keep, and invoices for people and computers
- [Performance](https://vimutti77.github.io/kradat/guides/performance.html): make it faster, keep files small, and allow WebAssembly with a Content Security Policy

### Packages

| Package                                                             | What it is for                      |
| ------------------------------------------------------------------- | ----------------------------------- |
| `kradat`                                                            | Everything except the plugins below |
| [`@kradat/plugin-harfbuzz`](packages/plugin-harfbuzz/README.md)     | Arabic, Khmer, Hindi and more       |
| [`@kradat/plugin-thai-break`](packages/plugin-thai-break/README.md) | Better line breaks in Thai text     |
| [`@kradat/plugin-webp`](packages/plugin-webp/README.md)             | WebP images                         |

To work on Kradat itself, see [CONTRIBUTING.md](CONTRIBUTING.md) and the [roadmap](docs/roadmap.md).

<!-- sponsors, written by `bun run sponsors` -->
<!-- end of sponsors -->

## License

[Apache-2.0](LICENSE.md). Kradat contains data from third parties, which is listed in [NOTICE](packages/kradat/NOTICE).
