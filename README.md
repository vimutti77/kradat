# Kradat

[![npm](https://img.shields.io/npm/v/kradat)](https://www.npmjs.com/package/kradat)
[![CI](https://github.com/vimutti77/kradat/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/vimutti77/kradat/actions/workflows/ci.yml)

A PDF library for TypeScript: read, edit, create, fill in, sign and protect documents. The same code runs
in Bun, Node.js and browsers.

- **Works with files as they are.** Find text and get its position, fill in forms, add comments, merge
  documents. Damaged files open, as they do in other viewers.
- **Positions are simple.** They count from the top left corner of what people see, also on
  cropped and rotated pages.
- **Text in many languages.** Accents and vowel signs are where the font wants them. Lines end where
  readers expect it, also in Chinese, Japanese and Thai, which have no spaces between words. Hebrew and Arabic
  go from right to left. Arabic, Khmer and the scripts of India take
  [a plugin](https://vimutti77.github.io/kradat/guides/drawing.html#languages).
- **Tree-shakeable, and no dependencies.** `npm install kradat` gets one package with everything, also signatures, PDF/A
  and SVG files. Your app loads only the functions that it uses.

## Install

```sh
npm install kradat
```

It needs Bun, Node.js 22 or a browser from the middle of 2023, or later ones. A version of Node.js works for as long as
[Node.js itself supports it](https://nodejs.org/en/about/previous-releases). The types are for TypeScript 5.7 or later.
Until version 1.0, the API can still change. The [roadmap](https://vimutti77.github.io/kradat/roadmap.html) says what
comes next.

## Examples

Kradat takes the bytes of a file and gives bytes back.
[Where they come from](https://vimutti77.github.io/kradat/guides/documents.html#open-and-save) is up to you.
[On the web site](https://vimutti77.github.io/kradat/#examples), you can change and run the examples.

### Create a document

```ts try=logo
import * as k from "kradat";

const pdf = k.createPdf();
const page = k.addPage(pdf, { size: "a4" });

k.drawImage(page, { image: logo, x: 40, y: 40 }, { height: 40 });
k.drawText(page, { text: "Invoice", x: 40, y: 110 }, { font: "Helvetica-Bold", size: 24 });

// With a width, lines end between words
k.drawText(
  page,
  { text: "Thank you for your order. Please pay within 30 days.", x: 40, y: 150 },
  { width: 200 },
);

const bytes = k.savePdf(pdf);
```

Your editor suggests all functions after `k.`. `import { drawText } from "kradat"` works as well.

For other letters than Latin ones,
[load a font](https://vimutti77.github.io/kradat/guides/drawing.html#font-files). A longer example is
[an invoice with a table](https://vimutti77.github.io/kradat/guides/drawing.html#example-an-invoice-with-a-table):

<img src="docs/images/invoice.png" width="833" alt="An invoice with a logo, a table and a total">

### Change a file, such as to add page numbers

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
  console.log(k.readText(page).text);
}
```

## What it cannot do

- **Make a PDF of a web page.** You say where each text and picture goes. For HTML, print it with a browser.
- **Show pages, or turn them into pictures.** That takes a viewer.
  [This is how with PDF.js](https://vimutti77.github.io/kradat/guides/documents.html#show-it-on-a-web-page).
- **Read scans.** Text in a picture needs text recognition.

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
| Code left after tree shaking       | 34 %    | 97 %             | 99 %               | 99 %                      | 100 %              | 100 %          |
| Dependencies                       | 0       | 12               | 4                  | 5                         | 11                 | 22             |

Compared in December 2026, with LibPDF 0.5.4, pdf-lib 1.17.1, @cantoo/pdf-lib 2.11.1, PDFKit 0.21.0 and jsPDF 4.2.1.
Redaction removes the content from the file, and does not only cover it. With tree shaking, bundlers leave out
what an app does not use. The numbers are for one that only writes text:
[the sizes, and how they are measured](packages/benchmark/README.md#what-is-measured). The dependencies are all packages
that npm installs besides. Font files take one more with the two pdf-libs, and Arabic takes `@kradat/plugin-harfbuzz`
with Kradat.
Is something wrong or out of date? [Tell us](https://github.com/vimutti77/kradat/issues).

[libpdf]: https://github.com/LibPDF-js/core
[pdf-lib]: https://github.com/Hopding/pdf-lib
[cantoo]: https://github.com/cantoo-scribe/pdf-lib
[pdfkit]: https://github.com/foliojs/pdfkit
[jspdf]: https://github.com/parallax/jsPDF

## Documentation

**[Get started](https://vimutti77.github.io/kradat/get-started.html)**: make your first document, step by step

**[API](https://vimutti77.github.io/kradat/api/)**: everything that there is, on one page

Guides:

- [Documents and pages](https://vimutti77.github.io/kradat/guides/documents.html): open, save, merge, split, number, protect, redact, bookmarks, attachments
- [Drawing](https://vimutti77.github.io/kradat/guides/drawing.html): text and fonts, shapes, images, stamps, layers
- [Reading text and images](https://vimutti77.github.io/kradat/guides/reading-text.html): extract and find text, with its positions, and get images
- [Links and comments](https://vimutti77.github.io/kradat/guides/annotations.html): add, read, change and flatten them
- [Forms](https://vimutti77.github.io/kradat/guides/forms.html): fill in, add, read and flatten fields
- [Tags for screen readers](https://vimutti77.github.io/kradat/guides/accessibility.html): say what is a title, a list or a table, and check it with PDF/UA
- [Signatures](https://vimutti77.github.io/kradat/guides/signatures.html): sign with a certificate, and check who has signed
- [PDF/A](https://vimutti77.github.io/kradat/guides/pdf-a.html): documents to keep, and invoices for people and computers

### Packages

| Package                                                             | What it is for                |
| ------------------------------------------------------------------- | ----------------------------- |
| `kradat`                                                            | Everything but the two below  |
| [`@kradat/plugin-harfbuzz`](packages/plugin-harfbuzz/README.md)     | Arabic, Khmer, Hindi and more |
| [`@kradat/plugin-thai-break`](packages/plugin-thai-break/README.md) | Better line endings in Thai   |

To work on Kradat itself, see [CONTRIBUTING.md](CONTRIBUTING.md) and the [roadmap](docs/roadmap.md).

<!-- sponsors, written by `bun run sponsors` -->
<!-- end of sponsors -->

## License

[Apache-2.0](LICENSE.md). Kradat contains data of others, which is listed in
[NOTICE](packages/kradat/NOTICE).
