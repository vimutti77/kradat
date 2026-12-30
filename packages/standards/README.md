# @kradat/standards

Documents that follow standards, with [Kradat](../../README.md) in Bun, Node.js and browsers:

- **PDF/A**: files that are kept for years, and invoices with XML in them, such as Factur-X, ZUGFeRD and the e-Tax
  invoice of Thailand
- **PDF/UA**: files that everyone can read, also with a screen reader

```sh
npm install kradat @kradat/standards
```

```ts
import { verifyStandards } from "@kradat/standards";
import { addPage, createPdf, drawText, loadFont, savePdf } from "kradat";

const pdf = createPdf({ tagged: true });

drawText(
  addPage(pdf),
  { text: "Invoice 42", x: 40, y: 40 },
  { font: loadFont(fontFile), tag: "H1" },
);

const options = { title: "Invoice 42", language: "en" };
const passed = verifyStandards(pdf, ["PDF/A-3a", "PDF/UA-1"], options);
const bytes = savePdf(pdf);
```

`verifyStandards()` adds what the standards ask for, says what in the document they do not allow, and gives those that the
document follows. In production, the others are only a warning, and the file does not say that it follows them.

Guides: [PDF/A](https://vimutti77.github.io/kradat/guides/pdf-a.html), also for invoices and for files that you have, and
[tags for screen readers](https://vimutti77.github.io/kradat/guides/accessibility.html)

## License

[Apache-2.0](../../LICENSE.md)
