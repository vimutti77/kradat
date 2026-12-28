# Reading text

## All text of a page

```ts
import { PdfDocument } from "kradat";

const pdf = PdfDocument.load(file);
const { text, lines } = pdf.pages[0].readText();

console.log(text);

for (const line of lines) {
  console.log(line.text, line.box, line.spans[0].fontName, line.spans[0].fontSize);
}
```

Lines are in the order that people read them, column by column. Arabic and Hebrew are in the order that they are
read as well, which is from right to left on the page. A `box` has `x`, `y`, `width` and
`height` on the page, counted from its top left corner. A `quad` has the four corners, for text that
is turned.

## Find text

`pdf.find()` looks on all pages, and `page.readText().find()` on one:

```ts
for (const { page, text, box } of pdf.find("INV-001")) {
  page.drawRectangle({ ...box, fill: "#ff0", blend: "multiply" });
}

// All invoice numbers, such as INV-001
const numbers = pdf.find(/INV-\d+/).map(match => match.text);
```

- A text is found also where a line ends in the middle of it.
- Capital and small letters are the same, unless you set `matchCase`. `wholeWords` leaves out parts of words.
- A regular expression sees the text as `readText()` gives it, with line breaks between the lines.
- A match can go over several lines. `quads` has one part for each of them, and `box` is around all of it.

To highlight what you found so that people can remove it again, or to make a link of it, see
[Links and comments](annotations.md).

## The text in an area

```ts
const total = page.readText().textIn({ x: 400, y: 0, width: 200, height: 100 });
```

Instead of a box, you can give what `find()` found, or a highlight that is on the page.

## What is not in the text

- Hidden layers, and what is outside of the visible page
- Form fields and annotations, which are not part of the page itself
- Text in pictures, such as scans: that takes text recognition, which Kradat does not have

## In the API

[Reading text](api.md#reading-text) · [Pages](api.md#pages), with `pdf.find()`
