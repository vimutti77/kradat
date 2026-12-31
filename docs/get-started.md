# Get started

On this page, you make a PDF file. Then you open it again and write on it.

## Install

```sh
npm install kradat
```

With Bun, run `bun add kradat`. You need Bun, or Node.js 22 or later.

## Make a document

Save this as `bill.mjs`:

```ts try
import * as k from "kradat";
import { writeFileSync } from "node:fs";

const pdf = k.createPdf();
const page = k.addPage(pdf);

k.drawText(page, { text: "Water bill", x: 40, y: 40 }, { font: "Helvetica-Bold", fontSize: 24 });
k.drawText(page, { text: "Please pay $12.50 by January 31.", x: 40, y: 80 });

writeFileSync("bill.pdf", k.savePdf(pdf));
```

Run it with `node bill.mjs` or `bun bill.mjs`, and open `bill.pdf`.

`k` contains all functions of Kradat: type `k.`, and your editor lists them. Bundlers leave out the functions that you
do not use, just as with `import { drawText } from "kradat"`, which works as well. The guides write the functions
without the `k.`, such as `drawText()`.

`x` and `y` are the top left corner of the text, measured from the top left corner of the page. They are in points, and
an inch has 72 points.

## Change a file

This program opens the bill, writes on it, and saves the result under another name. Save it as `pay.mjs`, and run it in
the same way:

```ts try
import * as k from "kradat";
import { readFileSync, writeFileSync } from "node:fs";

const pdf = k.loadPdf(readFileSync("bill.pdf"));

k.drawText(pdf.pages[0], { text: "Paid", x: 40, y: 110 }, { fontSize: 24, color: "#0a5" });

writeFileSync("paid.pdf", k.savePdf(pdf));
```

To try it with a file of your own, put the file next to `pay.mjs`, and replace `bill.pdf` with its name.

## In a browser

A web page cannot write files to a disk, but it can offer them as a download. Only the last lines are different:

```ts
import * as k from "kradat";

const pdf = k.createPdf();

k.drawText(k.addPage(pdf), { text: "Water bill", x: 40, y: 40 }, { fontSize: 24 });

const link = document.createElement("a");

link.href = URL.createObjectURL(new Blob([k.savePdf(pdf)], { type: "application/pdf" }));
link.download = "bill.pdf";
link.click();
```

Browsers cannot find a package by its name, so use a bundler such as Vite or Bun.

To open a file that somebody has chosen, [pass its bytes](documents.md#open-and-save) to `loadPdf()`. You can also [show
the document](documents.md#show-it-on-a-web-page) on the page.

### Content Security Policy (CSP)

In browsers, Kradat compresses data with WebAssembly, which is faster than JavaScript. If your page has a [Content Security
Policy](https://developer.mozilla.org/docs/Web/HTTP/Guides/CSP), allow WebAssembly with `'wasm-unsafe-eval'`:

```http
Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'
```

Without `'wasm-unsafe-eval'`, Kradat uses JavaScript instead. The documents are the same, but large images take about twice as
long. The browser also reports one violation of the policy.

[`@kradat/plugin-harfbuzz`](drawing.md#languages) always needs `'wasm-unsafe-eval'`.

## Next steps

- [Draw more](drawing.md): fonts for other languages, images, shapes, and an invoice with a table
- [Merge, split and protect files](documents.md)
- [Fill in a form](forms.md)
- [Find text](reading-text.md)
- [Add links and comments](annotations.md)
- [Sign a document](signatures.md)
