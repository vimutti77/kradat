# Kradat

A PDF library for TypeScript: read, edit, create, fill in, sign and protect documents. The same code runs
in Bun, Node.js and browsers.

- **Works with files as they are.** Find text and get its position, fill in forms, add comments, merge
  documents. Damaged files open, as they do in other viewers.
- **Positions are simple.** They count from the top left corner of what people see, also on
  cropped and rotated pages.
- **Text in many languages.** Accents and vowel signs are where the font wants them. Lines end where
  readers expect it, also in Chinese, Japanese and Thai, which have no spaces between words. Arabic,
  Hebrew, Khmer and the scripts of India are [still to come](docs/roadmap.md).
- **Two dependencies**, for encryption and hashes. They have none of their own.

Kradat is being written from scratch, and is not on npm yet. See the [roadmap](docs/roadmap.md) for what
comes next.

## Examples

Kradat takes the bytes of a file and gives bytes back. [Where they come from](docs/documents.md#open-and-save)
is up to you.

### Create a document

```ts
import { PdfDocument } from "kradat";

const pdf = PdfDocument.create();
const page = pdf.addPage({ size: "a4" });

page.drawImage(logo, { x: 40, y: 40, height: 40 });
page.drawText("Invoice", { x: 40, y: 110, font: "Helvetica-Bold", size: 24 });

// With a width, lines end between words
page.drawText("Thank you for your order. Please pay within 30 days.", {
  x: 40,
  y: 150,
  width: 200,
});

const bytes = pdf.save();
```

For other letters than Latin ones, [load a font](docs/drawing.md#font-files). A longer example is
[an invoice with a table](docs/drawing.md#example-an-invoice-with-a-table):

![An invoice with a logo, a table and a total](docs/images/invoice.png)

### Change a file, such as to add page numbers

```ts
const pdf = PdfDocument.load(file);

for (const [index, page] of pdf.pages.entries()) {
  page.drawText(`Page ${index + 1} of ${pdf.pages.length}`, {
    x: page.width / 2,
    y: page.height - 30,
    align: "center",
  });
}

const bytes = pdf.save();
```

### Merge files

```ts
const bytes = PdfDocument.merge([file, otherFile]).save();
```

### Fill in a form

```ts
const pdf = PdfDocument.load(formFile);

pdf.form.fill({ "customer.name": "Mali", delivery: "post", agree: true });

const bytes = pdf.save();
```

### Read the text

```ts
for (const page of PdfDocument.load(file).pages) {
  console.log(page.readText().text);
}
```

## What it cannot do

- **Make a PDF of a web page.** You say where each text and picture goes. For HTML, print it with a browser.
- **Show pages, or turn them into pictures.** That takes a viewer, such as [PDF.js](https://mozilla.github.io/pdf.js/).
- **Read scans.** Text in a picture needs text recognition.
- **Write from right to left**, as in Arabic and Hebrew, or write Khmer and the scripts of India. That is on the
  [roadmap](docs/roadmap.md).
- **Check signatures.** It can sign, and checking comes next.
- **Read WOFF2 fonts.** TTF, OTF, TTC and WOFF files work.

## Documentation

**[API](docs/api.md)**: everything that there is, on one page

Guides:

- [Documents and pages](docs/documents.md): open, save, merge, split, protect, bookmarks, attachments
- [Drawing](docs/drawing.md): text and fonts, shapes, images, stamps, layers
- [Reading text](docs/reading-text.md): extract and find text, with its positions
- [Links and comments](docs/annotations.md): add, read, change and flatten them
- [Forms](docs/forms.md): fill in, add, read and flatten fields
- [Signatures](docs/signatures.md): sign with a certificate, and with a timestamp

| Package                                                             | What it is for               |
| ------------------------------------------------------------------- | ---------------------------- |
| `kradat`                                                            | Everything but the two below |
| [`@kradat/sign`](packages/sign/README.md)                           | Digital signatures           |
| [`@kradat/plugin-thai-break`](packages/plugin-thai-break/README.md) | Better line endings in Thai  |

To work on Kradat itself, see [AGENTS.md](AGENTS.md) and the [roadmap](docs/roadmap.md).

## License

[Apache-2.0](LICENSE.md). Kradat contains data of others, which is listed in
[NOTICE](packages/kradat/NOTICE).
