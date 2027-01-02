# Performance

This guide shows how to make Kradat faster in your app, how to keep PDF files small, and how to keep a web page
responsive while Kradat works.

The times are from Node.js 24 on a desktop computer. Other computers need more or less time. The logos
are a transparent PNG file of 1260 × 390 pixels, and an SVG file with 200 shapes.

| Work                                | Slow                               | Fast                         |
| ----------------------------------- | ---------------------------------- | ---------------------------- |
| Draw the same PNG logo on 50 pages  | Read the file for each page: 1.4 s | `loadImage()` once: 3 ms     |
| Draw the same SVG logo on 50 pages  | `drawSvg()` on each page: 160 ms   | `createStamp()` once: 5 ms   |
| Merge 40 small files                | One after the other: 50 ms         | All in one call: 7 ms        |
| Draw a photo as large as an A4 page | PNG: 14 ms, and a file of 7 MB     | JPEG: 1 ms, a file of 0.3 MB |

## Load images once

To draw the same image several times, load it once with `loadImage()`, and draw the result:

```ts try=logo
import * as k from "kradat";

const pdf = k.createPdf();
const image = k.loadImage(logo);

for (let i = 0; i < 50; i++) {
  k.drawImage(k.addPage(pdf), { image, x: 40, y: 40 }, { width: 120 });
}
```

If you read the file again for each page, Kradat converts the image each time. The PDF file then also contains 50 copies
of the image.

Do the same with fonts: load a font once with `loadFont()`, and use it in all documents. If you make a look of a [variable
font](drawing.md#variable-fonts) with `extractStaticFont()`, keep that too. This function can take up to half a second.

## Draw logos and watermarks as a stamp

If an SVG file or a drawing is on many pages, draw it once on a stamp. The PDF file then contains it only once:

```ts try=bill
const svg = `
  <svg width="48" height="48">
    <circle cx="24" cy="24" r="24" fill="#0a5"/>
    <path d="M13 25 l8 8 l14 -17" fill="none" stroke="#fff" stroke-width="5"/>
  </svg>`;
const stamp = k.createStamp(pdf, { width: 48, height: 48 });

k.drawSvg(stamp, { svg, x: 0, y: 0 });

for (const page of pdf.pages) {
  k.drawStamp(page, { stamp, x: 270, y: 40 });
}
```

## Merge all files in one call

Pass all files to `mergePdfs()` at once. If you add one file after the other and save each time, Kradat reads and writes
the first files again and again:

```ts
const merged = k.mergePdfs([file, otherFile]);
```

## Use JPEG files for photos

PDF files can contain JPEG files as they are, so Kradat does not have to convert them. A photo in a PNG file is many
times larger, and so is the PDF file. PNG is the better format for logos, screenshots and transparent images.

If your photos are WebP files, use [`@kradat/plugin-webp`](drawing.md#webp-images), which converts them into JPEG. Do not convert them
into PNG files.

## Save small changes to large files

`savePdf()` writes a new file. With `incremental: true`, it only adds the changes at the end of the original file, which is
faster for large files:

```ts try=file
const pdf = k.loadPdf(file);

k.updateInfo(pdf, { title: "Water bill" });

const bytes = k.savePdf(pdf, { incremental: true });
```

Everything that you removed from the document is then [still in the file](documents.md#open-and-save).

## Keep a web page responsive

Kradat runs on the thread that calls it, so a large file can block a web page until the work is done. To keep the page
responsive, use Kradat [in a Web Worker](documents.md#in-a-web-worker).

## Content Security Policy (CSP)

In browsers, Kradat compresses data with WebAssembly, which is faster than JavaScript. You do not have to do anything for
that, unless your page has a [Content Security Policy](https://developer.mozilla.org/docs/Web/HTTP/Guides/CSP). In that
case, allow WebAssembly with `'wasm-unsafe-eval'`:

```http
Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'
```

If the policy does not allow WebAssembly, Kradat uses JavaScript instead. The documents are the same, but large images take two
to three times as long. The browser also reports one violation of the policy.

The plugins [`@kradat/plugin-harfbuzz`](drawing.md#languages) and [`@kradat/plugin-webp`](drawing.md#webp-images) always need
`'wasm-unsafe-eval'`.

## Compare with other libraries

The [benchmark](https://github.com/vimutti77/kradat/blob/main/packages/benchmark/README.md) measures Kradat and other PDF
libraries with the same work, in Bun, Node.js and Chrome. It also lists how much code each library adds to a web page.
