# @kradat/plugin-jpeg2000

Reads JPEG 2000 images for [Kradat](../../README.md). Some scanners and archives put such images into PDF files, and few
other programs open them.

```sh
npm install kradat @kradat/plugin-jpeg2000
```

With this package, [`image.toFile()`](../../docs/reading-text.md#images) gives PNG files of them. Without it, they come
out as they are in the document, as `.jp2` files.

```ts
import { jpeg2000 } from "@kradat/plugin-jpeg2000";
import { PdfDocument } from "kradat";
import { writeFileSync } from "node:fs";

const pdf = PdfDocument.load(file, { plugins: [jpeg2000()] });

for (const [index, image] of pdf.pages[0].readImages().entries()) {
  const picture = image.toFile();

  if (picture) {
    writeFileSync(`image-${index + 1}.${picture.extension}`, picture.data);
  }
}
```

It also lets you draw such images on a page. They become pictures without loss, which often makes the document
larger than with a JPEG file:

```ts
import { jpeg2000 } from "@kradat/plugin-jpeg2000";
import { PdfDocument } from "kradat";
import { readFileSync } from "node:fs";

const pdf = PdfDocument.create({ plugins: [jpeg2000()] });

pdf.addPage().drawImage(readFileSync("photo.jp2"), { x: 40, y: 40, width: 200 });
```

- It reads all of the first part of the standard, ISO 15444-1: the files `.jp2`, `.j2k`, `.j2c` and `.jpc`, with up to 16
  bits for each color, tiles, palettes and opacity.
- It does not read the newer kind for a high throughput (`.jph`), which PDF files cannot have, and images with more than
  268 million numbers, such as 9,400 × 9,400 pixels in color.
- An image in a document that it cannot read stays a `.jp2` file. That is
  [no reason to stop](../../docs/documents.md#what-is-no-reason-to-stop): an error during development, and a warning in
  production.
- A page of a scan, A4 in color with 200 dots per inch, takes about half a second.
- It is TypeScript without WebAssembly, and has no dependencies. It makes an app 26 KB larger, or 11 KB when it is compressed.

## License

[Apache-2.0](../../LICENSE.md).
