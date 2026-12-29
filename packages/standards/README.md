# @kradat/standards

PDF/A documents with [Kradat](../../README.md), in Bun, Node.js and browsers: files that are kept for years, and
invoices with XML in them, such as Factur-X, ZUGFeRD and the e-Tax invoice of Thailand.

```sh
npm install kradat @kradat/standards
```

```ts
import { standards } from "@kradat/standards";
import { Font, PdfDocument } from "kradat";

const pdf = PdfDocument.create({ plugins: [standards()] });

pdf.standards = ["PDF/A-3u"];
pdf.addPage().drawText("Invoice 42", { x: 40, y: 40, font: Font.load(fontFile) });

const bytes = pdf.save();
```

`save()` adds what the standard asks for, and says what in the document it does not allow. In production, that is only a
warning, and the file does not say that it is PDF/A. See
[PDF/A](https://vimutti77.github.io/kradat/guides/pdf-a.html) for all of it, also for invoices and for
files that you have.

## License

[Apache-2.0](../../LICENSE.md)
