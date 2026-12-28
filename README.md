# kradat

A PDF library for TypeScript: read, edit, create, fill in, sign and protect documents. It works the same in Bun,
Node.js and browsers.

- **Text in many languages.** Accents and vowel signs are where the font wants them. Lines end where
  readers expect it, also in Chinese, Japanese and Thai, which have no spaces between words. Arabic,
  Hebrew, Khmer and the scripts of India are [still to come](docs/roadmap.md).
- **Damaged files open**, as they do in other viewers.
- **Positions are simple.** They count from the top left corner of what people see, also on
  cropped and rotated pages.
- **Two dependencies**, for encryption and hashes. They have none of their own.

kradat is being written from scratch, and is not on npm yet. See the [roadmap](docs/roadmap.md) for what
comes next.

## Example

```ts
import { Font, PdfDocument } from "kradat";

// The bytes of a font file, from a file, fetch() or anywhere else
const font = Font.load(fontFile);

const pdf = PdfDocument.create();
const page = pdf.addPage({ size: "a4" });

page.drawText("Invoice INV-001", { x: 40, y: 40, font, size: 24 });
page.drawRectangle({ x: 40, y: 80, width: 200, height: 2, fill: "#00aa77" });

const bytes = pdf.save();

for (const match of PdfDocument.load(bytes).find("INV-001")) {
  console.log(match.text, match.box);
}
```

## Documentation

- [Documents and pages](docs/documents.md): open, save, merge, protect, bookmarks, attachments
- [Drawing](docs/drawing.md): text and fonts, shapes, images, stamps, layers
- [Reading text](docs/reading-text.md): extract and find text, with its positions
- [Links and comments](docs/annotations.md): add, read, change and flatten them
- [Forms](docs/forms.md): fill in, add, read and flatten fields
- [Signatures](docs/signatures.md): sign with a certificate, and with a timestamp
- [Better line endings in Thai](packages/plugin-thai-break/README.md): a plugin with a larger dictionary
- [Roadmap](docs/roadmap.md): what is done, and what comes next

To work on kradat itself, see [AGENTS.md](AGENTS.md).

## License

[Apache-2.0](LICENSE.md). The data of others in it is listed in
[NOTICE](packages/kradat/NOTICE).
