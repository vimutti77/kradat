# Reading text

```ts
import { PDF } from "kradat";

const pdf = PDF.load(file);
const { text, lines } = pdf.pages[0].readText();

console.log(text);

for (const line of lines) {
  console.log(line.text, line.box, line.spans[0].fontName, line.spans[0].fontSize);
}
```

Lines are in the order that people read them, column by column. A `box` has `x`, `y`, `width` and
`height` on the page, counted from its top left corner. A `quad` has the four corners, for text that
is turned.

## Find

```ts
for (const { page, text, box } of pdf.find("INV-001")) {
  page.drawRectangle({ ...box, fill: "#ff0", blend: "multiply" });
}

const numbers = pdf.find(/INV-\d+/).map(match => match.text);
```

A text is found across the ends of lines, and in any case unless `matchCase` is set. `wholeWords`
leaves out parts of words. A regular expression sees the text as `readText()` gives it, with line
breaks between the lines.

A match can go over several lines. `quads` has one part for each of them, and `box` is around all of
it.

## What is not in the text

- Hidden layers, and what is outside of the visible page
- Form fields and annotations, which are not part of the page itself
- Text in pictures, such as scans: that takes text recognition, which kradat does not have
