# Reading text and images

This guide shows how to extract the text and the images of a page, how to search in a document, and what to do with
columns and tables.

## Extract text

```ts try=file
import * as k from "kradat";

const pdf = k.loadPdf(file);
const { text, lines } = k.extractText(pdf.pages[0]);

console.log(text);

for (const line of lines) {
  console.log(line.text, line.box, line.spans[0].fontName, line.spans[0].fontSize);
}
```

Lines are in reading order, column by column. This includes Arabic and Hebrew, which run from right to left on the page.

Each line has a `box` with its `x`, `y`, `width` and `height` on the page, measured from the top left corner. For
rotated text, `quad` has the four corners.

## Columns and tables

A PDF file only stores where each letter is, and not which letters belong together. So Kradat looks at the gaps between
them. If there are sentences on both sides of a gap, it reads one column after the other. If the texts are short, it
reads row by row. If you know that a page has no columns, turn this off:

```ts try=billPage
// An invoice or a report: each row of the table is one line
const { lines } = k.extractText(page, { detectColumns: false });
```

This is also the fastest way. A page with a very large table can have so many gaps that it would take minutes to look at
all of them. Kradat then stops looking, reads the rest row by row, and gives a warning.

`findText()` detects columns by default. To search with other options, pass it text that you have extracted yourself, as
in `findText(extractText(page, { detectColumns: false }), "Total")`.

### The cells of a line

Each line is divided into `spans`. A new span starts after a wide gap, and where the font or the size changes. So the
spans are often the cells of a table:

```ts
for (const { spans } of k.extractText(page).lines) {
  // ["Rice", "2 bags", "240.00"]
  console.log(spans.map(({ text }) => text));
}
```

A gap is wide if it is larger than the font size. An empty cell has no span, so use the `box` of each span to find out
which column it is in. If a table always has the same layout, it is safer to extract [each area](#extract-text-in-an-area)
by itself.

## Find text

`findText()` searches all pages of a document, or a single page:

```ts try=bill
import * as k from "kradat";

for (const { page, text, box } of k.findText(pdf, "INV-001")) {
  k.drawRectangle(page, box, { fill: "#ff0", blend: "Multiply" });
}

// All invoice numbers, such as INV-001
const numbers = k.findText(pdf, /INV-\d+/).map(match => match.text);
```

- **Line breaks:** `findText()` also finds text that continues on the next line, even if the break is inside a word. A
  page does not say whether the hyphen at the end of a line belongs to the word, so both `well-known` and `wellknown`
  find "well-" and "known". Thai, Chinese, Japanese and Korean words break without a hyphen, and are found too. Any
  other word or number that breaks without a hyphen is not found, because the cells of a table look the same.
- **Case and whole words:** the search ignores case, unless you set `matchCase`. With `wholeWords`, it leaves out
  matches inside longer words. The two parts around a hyphen still count as whole words.
- **Regular expressions** search the text that `extractText()` returns, with line breaks between the lines. They also
  find words that continue on the next line: `/\d{3}-\d{4}/` finds "555-" and "0199". If a match covers several lines
  that end with a hyphen, either all of these hyphens belong to the words, or none of them. Regular expressions are
  case-sensitive unless they have the `i` flag, as in `/total/i`.
- **Matches on several lines** have one part for each line in `quads`. Their `box` contains all of them.

To highlight a match with a comment that people can remove, or to turn it into a link, see [Links and
comments](annotations.md). To remove the text from the file, see [Redact](documents.md#redact-black-out-names-and-numbers).

## Extract text in an area

```ts
const total = k.extractTextIn(k.extractText(page), { x: 400, y: 0, width: 200, height: 100 });
```

Instead of a box, you can pass a match of `findText()`, or a highlight that is on the page.

## Images

`extractImages()` returns the images that a page shows, and `saveImage()` turns one of them into a file:

```ts try=billPage
import * as k from "kradat";
import { writeFileSync } from "node:fs";

for (const [index, image] of k.extractImages(page).entries()) {
  const file = k.saveImage(image);

  console.log(image.width, image.height, image.box);

  if (file) {
    writeFileSync(`image-${index + 1}.${file.extension}`, file.data);
  }
}
```

Each file looks like the image on the page. The format depends on how the document stores the image:

- **JPEG:** most photos are JPEG files. You get them without any loss of quality.
- **PNG:** all other images become PNG files, including black and white scans in the formats JBIG2 and fax (CCITT).
- **JPEG that becomes PNG:** a JPEG file cannot be transparent, and cannot have colors that only the document defines,
  such as those of a special ink. Such an image becomes a PNG file, which is often larger. If the document only inverts
  the colors, the file stays a JPEG file of the same quality, with inverted colors.
- **JPEG 2000:** these images also become PNG files, because few programs open JPEG 2000. This can take a while: about
  half a second for a scanned A4 page in color with 200 dots per inch.

To get JPEG and JPEG 2000 files [exactly as they are in the document](#the-original-files), use `keepOriginal`.

Some details matter if you process many images:

- **Color profiles:** each file contains the color profile of the image. If only the document has the profile, Kradat
  adds it to the JPEG file, so that other programs show the same colors. You can [choose how much of
  it](#color-profiles) you want.
- **Repeated images:** if a page shows an image several times, you get it once for each time, always with the same
  `ref`.
- **Size and rotation:** `width` and `height` are the size in pixels. `box` and `quad` say where the image is on the
  page, and how it is rotated there. JPEG files from cameras can also store which side is up. PNG files that are made
  from them do not.
- **Stencils** are images that only define where color goes. You get them in the color that the page uses, on a
  transparent background, so the same `ref` can appear in several colors. If the page fills a stencil with a pattern or
  a gradient, it is black.
- **Images in patterns** appear once for each shape that the pattern fills, and not once for each tile. The `box` is in
  the tile over the middle of the shape.
- **CMYK colors** become RGB in PNG files. The result is close, but not exact.

### Damaged images

If an image is too damaged to read, there is [an error during development](documents.md#errors-in-development-and-production). In
production, there is a warning, and `saveImage()` returns `undefined`. In three cases, you still get a file:

- If a JPEG or JPEG 2000 file would have to be converted, but cannot be read, you get it [as it is in the
  document](#the-original-files).
- If only the opacity cannot be read, you get the image without it.
- If only a part of the image is missing, you get the rest. This is a warning during development too.

### Large images

Large images need a lot of memory, up to 20 bytes for each pixel. That is why there is a limit. Kradat treats an image
above the limit like one that it cannot read:

| Image                                           | Limit without `maxPixels`                      |
| ----------------------------------------------- | ---------------------------------------------- |
| JPEG files that stay JPEG files                 | No limit                                       |
| Black and white                                 | 1 billion or more                              |
| Gray or in color                                | 134 to 536 million, or half of it with 16 bits |
| JPEG 2000, and JPEG files that become PNG files | 67 million or more, depending on the colors    |
| An image together with its opacity              | 67 million. Above that, you get two files      |

`saveImage(image, { maxPixels: 600_000_000 })` sets the same limit for all kinds of images. This can also lower a limit:
a black and white A0 plan with 600 dots per inch has 558 million pixels, so with a smaller number you no longer get it.
Set a low limit if many people send you files at the same time.

### Logos and charts that are not images

Many logos and charts are drawn with lines and text. They look like images, but `extractImages()` does not return them.

### The original files

```ts
const files = k.extractImages(page).map(image => k.saveImage(image, { keepOriginal: true }));
```

With `keepOriginal: true`, you get JPEG and JPEG 2000 files byte for byte as they are in the document. This is the
fastest way, and nothing is lost. But the file can look different from the page, and your code has to handle that:

- **Transparency** is in a second file, `mask`. It is a gray image where white means visible. In the image itself, the
  transparent parts have a background, which is often black or white.
- **Inverted colors:** if `isInverted` is `true`, other programs show the file as a negative, because only the document
  says that its colors are inverted.
- **Wrong colors:** other programs can show wrong colors if only the document defines them, for example with a color
  profile that is not in the file.

All other images become PNG files, with or without this option.

### Color profiles

A color profile defines exactly how the colors of an image look. Profiles of cameras and screens are small, but profiles
for printing often have more than 500 KB, and each file contains a copy. `attachColorProfile` sets how much of the
profile you want:

```ts
const files = k
  .extractImages(page)
  .map(image => k.saveImage(image, { attachColorProfile: "compact" }));
```

- `"full"` is the default, and keeps the whole profile.
- `"compact"` keeps what programs need to show the image in the same colors. For example, 83 KB remain of 557 KB. It
  leaves out how to convert other colors to the same inks, so use `"full"` for images that people edit and print again.
- `false` makes the smallest files, but each program then has to guess the colors. For photos from phones and cameras,
  the guess is often close. For images made for printing, the difference is easy to see.

### Save each image only once

If a logo is on every page, you get it once for each page. Its `ref` is always the same, so you can skip the copies:

```ts
const files = new Map();

for (const image of pdf.pages.flatMap(page => k.extractImages(page))) {
  // Small images that are stored inside the page content have no "ref"
  const id = image.ref ?? image;

  if (!files.has(id)) {
    files.set(id, k.saveImage(image));
  }
}
```

- Some programs store a new copy of the image for each page. These copies have different refs, but the same bytes.
- A stencil can appear in several colors with the same `ref`. This code only saves it in the first color.

## What is not in the text

- Hidden layers, and everything outside the visible page. `extractImages()` leaves these out too.
- Form fields and annotations, because they are not part of the page content. `extractImages()` leaves these out too.
- Text in images, such as scans. This needs text recognition (OCR), which Kradat does not have.

## In the API

[Reading text](api.md#reading-text) · [Reading images](api.md#reading-images)
