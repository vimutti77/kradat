# Get started

From nothing to a PDF file, and then a change to that file.

## Install

```sh
npm install kradat
```

With Bun, it is `bun add kradat`. You need Bun, or Node.js 22 or later.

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

`k` has all that Kradat can do: type `k.`, and your editor suggests it. Tools that make one file of your app leave out
what you do not use, just as with `import { drawText } from "kradat"`, which works as well. The guides call the functions
`drawText()`, without the `k.`.

`x` and `y` say where the top left corner of the text is, counted from the top left corner of the page. They are in
points, and 72 of them are an inch.

## Change a file

This opens the bill, writes on it, and saves it under another name. Save it as `pay.mjs`, and run it in the same way:

```ts try
import * as k from "kradat";
import { readFileSync, writeFileSync } from "node:fs";

const pdf = k.loadPdf(readFileSync("bill.pdf"));

k.drawText(pdf.pages[0], { text: "Paid", x: 40, y: 110 }, { fontSize: 24, color: "#0a5" });

writeFileSync("paid.pdf", k.savePdf(pdf));
```

It works with your own files too: put one next to `pay.mjs`, and write its name instead of `bill.pdf`.

## In a browser

A web page cannot write files, but people can download them. Only the end is different:

```ts
import * as k from "kradat";

const pdf = k.createPdf();

k.drawText(k.addPage(pdf), { text: "Water bill", x: 40, y: 40 }, { fontSize: 24 });

const link = document.createElement("a");

link.href = URL.createObjectURL(new Blob([k.savePdf(pdf)], { type: "application/pdf" }));
link.download = "bill.pdf";
link.click();
```

Browsers do not find `kradat` by its name. Tools such as Vite and Bun do that for them.

To open a file that somebody chose, [give its bytes](documents.md#open-and-save) to `loadPdf()`. You can also
[show the document](documents.md#show-it-on-a-web-page) on the page.

## What next

- [Draw more](drawing.md): fonts for other languages, images, shapes, and an invoice with a table
- [Merge, split and protect files](documents.md)
- [Fill in a form](forms.md)
- [Find text](reading-text.md)
- [Add links and comments](annotations.md)
- [Sign a document](signatures.md)
