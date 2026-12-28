# Drawing

Everything is drawn on a page, or on a stamp. `x` and `y` count from the top left corner, with `y`
going down, in points. What you draw goes in front of what the page has. `page.background` has the
same methods, and draws behind it.

## Text

```ts
import { Font, PdfDocument } from "kradat";

const font = Font.load(fontFile);

page.drawText("สวัสดีครับ", { x: 40, y: 40, font, size: 24, color: "#0a5" });
page.drawText("Helvetica needs no file", { x: 40, y: 80 });
```

`x` and `y` are the top left corner of the text. With `baseline: true`, `y` is where the letters of
the first line stand.

Fonts can be TTF, OTF, TTC or WOFF files. A `Font` belongs to no document, so load it once. Documents
only get the letters that they use.

The 14 standard fonts, such as `"Helvetica"` and `"Times-Roman"`, are for Latin letters only. If a
font lacks a letter, `drawText()` throws an error that names it. To let several fonts help each
other out, give a list:

```ts
page.drawText("Total ยอดรวม", { x: 40, y: 100, font: ["Helvetica", thaiFont] });
```

### Paragraphs

With a `width`, lines end between words, also in Thai, which has no spaces between them. `align`
puts them to the left, to the right, in the center, or on both sides (`justify`). What does not fit
into `height` comes back as `rest`:

```ts
const options = { x: 40, y: 40, width: 200, height: 60, font: thaiFont };
let { rest } = page.drawText(longText, options);

while (rest) {
  ({ rest } = pdf.addPage().drawText(rest, options));
}
```

The words of Thai come from the dictionary of the platform, which lacks many loanwords and names. To keep
more of them on one line, add [`@kradat/plugin-thai-break`](../packages/plugin-thai-break/README.md), or say it in the
text: a line does not end at `\u2060`, and can end at `\u200b`.

To know how much space a text takes before it is drawn, use `layoutText()`:

```ts
const layout = pdf.layoutText("Paid", { size: 30 });

page.drawRectangle({ x: 40, y: 40, width: layout.width, height: layout.height, fill: "#fd0" });
page.drawText(layout, { x: 40, y: 40 });
```

Parts of a text can look different:

```ts
page.drawText(["Due in ", { text: "7 days", font: "Helvetica-Bold", color: "#c00" }], {
  x: 40,
  y: 40,
});
```

## Shapes

```ts
page.drawRectangle({ x: 40, y: 40, width: 100, height: 50, radius: 8, fill: "#eee" });
page.drawEllipse({ x: 200, y: 65, radius: 25, stroke: "#06c", strokeWidth: 2 });
page.drawLine({ from: { x: 40, y: 120 }, to: { x: 300, y: 120 }, dash: [4, 2] });
page.drawPath("M 0 0 L 20 0 L 10 16 Z", { x: 40, y: 140, scale: 2, fill: "#c00" });
```

All drawings take `opacity`, `blend` and, but for lines, `rotate`. Colors are `#rgb`, `#rrggbb`,
`{ gray }`, `{ rgb }`, or `{ cmyk }` for printing.

## Images

```ts
page.drawImage(logo, { x: 40, y: 40, width: 120 });
page.drawImage(logo, { x: 40, y: 200, width: 100, height: 100, fit: "cover" });
```

JPEG and PNG files work as they are. To use one often, `PdfImage.load()` reads it only once.

## Stamps

A stamp is a drawing that is in the file once, however often it is used.

```ts
const stamp = pdf.createStamp({ width: 200, height: 40 });

stamp.drawText("DRAFT", { x: 100, y: 0, size: 32, align: "center", color: "#c00" });

for (const page of pdf.pages) {
  page.drawStamp(stamp, { x: 200, y: 300, rotate: -30, opacity: 0.3 });
}
```

`page.drawPage(other, { x, y, width })` does the same with a page, also with that of another
document.

## Groups and layers

```ts
const draft = pdf.layers.add("Draft", { print: false });

page.drawGroup({ x: 100, y: 100, rotate: 45, layer: draft }, group => {
  group.drawRectangle({ x: 0, y: 0, width: 50, height: 50 });
  group.drawText("Turned together", { x: 0, y: 60 });
});
```

Groups can also have an `opacity`, a `scale`, and a `clip` that cuts off what is outside of it.
