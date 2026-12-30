# Reading text and images

## All text of a page

```ts try=file
import * as k from "kradat";

const pdf = k.loadPdf(file);
const { text, lines } = k.extractText(pdf.pages[0]);

console.log(text);

for (const line of lines) {
  console.log(line.text, line.box, line.spans[0].fontName, line.spans[0].fontSize);
}
```

Lines are in the order that people read them, column by column. Arabic and Hebrew are in the order that they are
read as well, which is from right to left on the page. A `box` has `x`, `y`, `width` and
`height` on the page, counted from its top left corner. A `quad` has the four corners, for text that
is turned.

## Columns and tables

A PDF file only says where each letter is, and not what belongs together. So Kradat looks at the gaps: with sentences on
both sides, it reads one column after the other, and with short texts, row by row. If you know what is on the page, you
can say so:

```ts try=billPage
// An invoice or a report: each row of the table is one line
const { lines } = k.extractText(page, { detectColumns: false });
```

This is also the fastest. A page with a very large table can have so many gaps that it would take minutes to look at all
of them. Then Kradat stops, reads the rest row by row, and there is a warning.

`findText()` reads pages in the usual way. To find something with other options, give it the text that you have read, as in
`findText(extractText(page, { detectColumns: false }), "Total")`.

### The cells of a line

A wide gap in a line divides it into `spans`, and so does another font or size. So these are often the cells of a table:

```ts
for (const { spans } of k.extractText(page).lines) {
  // ["Rice", "2 bags", "240.00"]
  console.log(spans.map(({ text }) => text));
}
```

A gap is wide if it is larger than the size of the letters. An empty cell leaves nothing behind: the `box` of each span says
in which column it is. For a table that always looks the same, it is safer to read [each area](#the-text-in-an-area).

## Find text

`findText()` looks on all pages of a document, or on one page:

```ts try=bill
import * as k from "kradat";

for (const { page, text, box } of k.findText(pdf, "INV-001")) {
  k.drawRectangle(page, box, { fill: "#ff0", blend: "Multiply" });
}

// All invoice numbers, such as INV-001
const numbers = k.findText(pdf, /INV-\d+/).map(match => match.text);
```

- A text is found also where a line ends in the middle of it, or in the middle of a word. A page does not say if the hyphen at
  the end of a line belongs to the word, so `well-known` and `wellknown` are both found in "well-" and "known". Thai, Chinese,
  Japanese and Korean words have no hyphen there, and are found as well. A long number or word that is divided without a hyphen
  is not found: the cells of a table look the same.
- Capital and small letters are the same, unless you set `matchCase`. `wholeWords` leaves out parts of words, but not the two
  parts around a hyphen.
- A regular expression sees the text as `extractText()` gives it, with line breaks between the lines. It also finds words that go on
  in the next line, as a text does: `/\d{3}-\d{4}/` finds "555-" and "0199". If a match goes over
  several lines with a hyphen at the end, all of the hyphens belong to the words, or none. Whether capital letters are
  different is up to it, as in `/total/i`.
- A match can go over several lines. `quads` has one part for each of them, and `box` is around all of it.

To highlight what you found so that people can remove it again, or to make a link of it, see
[Links and comments](annotations.md). To take it out of the file, see
[Black out names and numbers](documents.md#black-out-names-and-numbers).

## The text in an area

```ts
const total = k.extractTextIn(k.extractText(page), { x: 400, y: 0, width: 200, height: 100 });
```

Instead of a box, you can give what `findText()` found, or a highlight that is on the page.

## Images

`extractImages()` gives the images that a page shows, and `saveImage()` makes a file of one:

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

- Each file looks as the image does on the page.
- Most photos are JPEG files, which come out as they were put in, without losing quality. Others become PNG files, also
  black and white scans with JBIG2 or from fax machines.
- A JPEG file becomes a PNG file if it cannot look like the page: if a part of the image is transparent, or has colors that
  only the document knows, such as those of a special ink. These files are often larger. If only the document says that
  the colors are the other way round, the file is turned around, and stays a JPEG file of the same quality.
- JPEG 2000 files also become PNG files, because few programs open them. This can take a while: about half a second for
  a scan of a page, A4 in color with 200 dots per inch.
- To get JPEG and JPEG 2000 files [exactly as they are in the document](#the-original-files), use `keepOriginal`.
- Files have the color profile of the image. If only the document has it, a JPEG file gets it, so that it shows the same
  colors in other programs. You can [choose how much of it](#color-profiles).
- An image that is on the page more than once is there as often, and all of them have the same `ref`.
- Images have their own size in pixels, and `box` and `quad` say where they are on the page, and how they are turned
  there. JPEG files of cameras can also say themselves which side is up. PNG files that are made of them do not.
- Stencils only say where ink goes. They have the color that the page draws them with, on a transparent ground, so the
  same `ref` can come in more than one color. They are black where the page fills them with a pattern or a gradient.
- An image in a pattern is there once for each shape that the pattern fills, and not for each tile. Its `box` is in the
  tile over the middle of the shape.
- In PNG files, colors for printing become those of screens. This is close, but not exact.

Some images are too damaged to read. That is [no reason to stop](documents.md#what-is-no-reason-to-stop): an error
during development, and a warning in production, where `saveImage()` gives `undefined`. JPEG and JPEG 2000 files that it
would have to change, but cannot read, come out [as they are in the document](#the-original-files). If only the
opacity cannot be read, you get the file without it. If only a part of an image is missing, you get the rest of it,
with a warning during development as well.

Large images take much memory: up to 20 bytes for each pixel. That is why there is a limit. An image above it counts as
one that cannot be read:

| Image                                           | Pixels without `maxPixels`                     |
| ----------------------------------------------- | ---------------------------------------------- |
| A JPEG file that stays one                      | No limit                                       |
| Black and white                                 | 1 billion or more                              |
| Gray or in color                                | 134 to 536 million, or half of it with 16 bits |
| JPEG 2000, and JPEG files that become PNG files | 67 million or more, depending on the colors    |
| An image together with its opacity              | 67 million. Above that, there are two files    |

`saveImage(image, { maxPixels: 600_000_000 })` sets the same limit for all of them. A plan of the size A0 with 600 dots
per inch has 558 million pixels, so with a smaller number you would not get one in black and white anymore. Take a
small number if many people send you files at the same time.

What looks like an image can also be drawn with lines and text, such as many logos and charts. That is not one of the
images.

### The original files

```ts
const files = k.extractImages(page).map(image => k.saveImage(image, { keepOriginal: true }));
```

With `keepOriginal: true`, JPEG and JPEG 2000 files are byte for byte those of the document. That is the fastest way,
and nothing is lost. But such a file can look different from the page, and it is up to you to do something about it:

- What is transparent is a second file: `mask`, a gray image where white is what one can see. The file itself has a
  background there, which is often black or white.
- With `isInverted`, other programs show it as a negative, because only the document says that its colors are the
  other way round.
- The colors can be wrong if only the document says what they are, also because it has the color profile.

All other images are PNG files, as without the option.

### Color profiles

A color profile says exactly what the colors of an image are. Those of cameras and screens are short, but those for
printing often have more than 500 KB, and are in each file. `attachColorProfile` says how much of it you want:

```ts
const files = k
  .extractImages(page)
  .map(image => k.saveImage(image, { attachColorProfile: "compact" }));
```

- `"full"`, the default, is all of it.
- `"compact"` is what programs need to show the image, in the same colors. Of 557 KB, 83 are left, for example. What is
  not there is how to make other colors with the same inks. Take `"full"` for images that people change and print again.
- `false` makes the smallest files, but then each program has to guess the colors. For photos of phones and cameras, that
  is often close. For those for printing, everybody can see it.

### Each image only once

A logo on every page comes once for each of them. Its `ref` tells that it is the same:

```ts
const files = new Map();

for (const image of pdf.pages.flatMap(page => k.extractImages(page))) {
  // Small images that are inside of the content of a page have no "ref"
  const id = image.ref ?? image;

  if (!files.has(id)) {
    files.set(id, k.saveImage(image));
  }
}
```

- Some programs put a new copy of the picture into the file for each page. Those have different refs, but the same bytes.
- A stencil can be on the pages in several colors, with the same `ref`. Here you get it only in the first one.

## What is not in the text

- Hidden layers, and what is outside of the visible page. This is the same for images
- Form fields and annotations, which are not part of the page itself. This also is the same for images
- Text in pictures, such as scans: that takes text recognition, which Kradat does not have

## In the API

[Reading text](api.md#reading-text) · [Reading images](api.md#reading-images)
