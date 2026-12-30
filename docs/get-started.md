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
import { addPage, createPdf, drawText, savePdf } from "kradat";
import { writeFileSync } from "node:fs";

const pdf = createPdf();
const page = addPage(pdf);

drawText(page, { text: "Water bill", x: 40, y: 40 }, { font: "Helvetica-Bold", size: 24 });
drawText(page, { text: "Please pay $12.50 by January 31.", x: 40, y: 80 });

writeFileSync("bill.pdf", savePdf(pdf));
```

Run it with `node bill.mjs` or `bun bill.mjs`, and open `bill.pdf`.

`x` and `y` say where the top left corner of the text is, counted from the top left corner of the page. They are in
points, and 72 of them are an inch.

## Change a file

This opens the bill, writes on it, and saves it under another name. Save it as `pay.mjs`, and run it in the same way:

```ts try
import { drawText, loadPdf, savePdf } from "kradat";
import { readFileSync, writeFileSync } from "node:fs";

const pdf = loadPdf(readFileSync("bill.pdf"));

drawText(pdf.pages[0], { text: "Paid", x: 40, y: 110 }, { size: 24, color: "#0a5" });

writeFileSync("paid.pdf", savePdf(pdf));
```

It works with your own files too: put one next to `pay.mjs`, and write its name instead of `bill.pdf`.

## In a browser

A web page cannot write files, but people can download them. Only the end is different:

```ts
import { addPage, createPdf, drawText, savePdf } from "kradat";

const pdf = createPdf();

drawText(addPage(pdf), { text: "Water bill", x: 40, y: 40 }, { size: 24 });

const link = document.createElement("a");

link.href = URL.createObjectURL(new Blob([savePdf(pdf)], { type: "application/pdf" }));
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
