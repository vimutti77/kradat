# Drawing

You can draw on every page, also on those of a file that you opened. `x` and `y` count from the top left
corner, with `y` going down, in points of 1/72 inch. What you draw goes in front of what the page has.
`page.background` has the same methods, and draws behind it.

## Text

```ts
page.drawText("Water bill", { x: 40, y: 40 });
page.drawText("Paid", { x: 40, y: 80, font: "Helvetica-Bold", size: 24, color: "#0a5" });
```

`x` and `y` are the top left corner of the text. With `baseline: true`, `y` is where the letters of
the first line stand. There are [more options](api.md#options-for-text), such as `underline`,
`letterSpacing` and `lineHeight`.

### Fonts

#### Standard fonts

These 14 fonts need no file. Give the name as `font`:

| Looks like                             | Regular        | Bold             | Italic              | Bold and italic         |
| -------------------------------------- | -------------- | ---------------- | ------------------- | ----------------------- |
| Arial                                  | `Helvetica`    | `Helvetica-Bold` | `Helvetica-Oblique` | `Helvetica-BoldOblique` |
| Times New Roman                        | `Times-Roman`  | `Times-Bold`     | `Times-Italic`      | `Times-BoldItalic`      |
| A typewriter                           | `Courier`      | `Courier-Bold`   | `Courier-Oblique`   | `Courier-BoldOblique`   |
| Greek letters and signs, such as α ≤ ∞ | `Symbol`       |                  |                     |                         |
| Small pictures, such as ✓ ✗ ★          | `ZapfDingbats` |                  |                     |                         |

<img src="images/standard-fonts.png" width="840" alt="The standard fonts, in the order of the table">

Without a `font`, the text is in `Helvetica`. The first three are for Latin letters only. Not every viewer
shows more of them than those of Western Europe, so use a font file for Polish or Turkish, for example.

#### Font files

For other letters, and to choose how the text looks, use a font file:

1. Get the file of a font that has your letters. [Noto](https://fonts.google.com/noto) has free ones for almost
   every language.
2. Put it into your project, such as into a folder `fonts`. In a browser, it has to be where the browser can
   load it from, which is the folder `public` in many projects.
3. Read its bytes, and give them to `Font.load()`:

|         | Load a font                                                                     |
| ------- | ------------------------------------------------------------------------------- |
| Bun     | `Font.load(await Bun.file("fonts/NotoSansJP-Regular.ttf").bytes())`             |
| Node.js | `Font.load(readFileSync("fonts/NotoSansJP-Regular.ttf"))`                       |
| Browser | `Font.load(await (await fetch("/fonts/NotoSansJP-Regular.ttf")).arrayBuffer())` |

Then draw with it. If you give a list, each letter is written with the first font that has it:

```ts
import { Font } from "kradat";

const japaneseFont = Font.load(fontFile);

page.drawText("合計", { x: 40, y: 40, font: japaneseFont });
page.drawText("Total 合計", { x: 40, y: 80, font: ["Helvetica", japaneseFont] });
```

- Load a font once, and use it in as many documents as you like. Each gets only the letters that it uses.
- TTF, OTF, TTC and WOFF files work. WOFF2 files do not: get the font in another format.
- Bold and italic letters are in files of their own, such as `NotoSansJP-Bold.ttf`, or
  [all in one file](#one-file-for-many-looks).

#### One file for many looks

Most fonts of Google Fonts come as one file that has all looks, from thin to black. These are called variable
fonts, and have names such as `Inter[opsz,wght].ttf`. Say with `axes` which look you want:

```ts
const regular = Font.load(variableFontFile, { axes: { wght: 400 } });
const bold = Font.load(variableFontFile, { axes: { wght: 700 } });

page.drawText("Total", { x: 40, y: 40, font: bold });
```

<img src="images/variable-fonts.png" width="840" alt="Texts in five weights, with five slants, and in four widths">

These are the most common axes:

| Axis   | What it changes     | Values                                                                     |
| ------ | ------------------- | -------------------------------------------------------------------------- |
| `wght` | How thick it is     | From 100 to 900, with 400 for regular and 700 for bold letters             |
| `wdth` | How wide it is      | In percent, such as 75 for narrow letters                                  |
| `slnt` | How far it leans    | In degrees. Below 0 is to the right, such as -10                           |
| `ital` | If it is italic     | 1 for italic letters, 0 for others                                         |
| `opsz` | What size it is for | The size of the text in points. Letters for small sizes are easier to read |

`font.axes` lists what a file has, with the smallest, the usual and the largest value of each. Other axes and values are
[an error during development](documents.md#what-is-no-reason-to-stop). In production, the font has the nearest value, and
there is a warning in the console.

- Axes that you leave out have their usual value. That is not always the regular look: some fonts begin with the
  thinnest. If a text is too thin, say `wght: 400`.
- Each look is a font of its own in the document, with only the letters that it uses.

### Languages

Latin, Greek, Cyrillic and Hebrew letters work, and so do Chinese, Japanese, Korean, Thai and Lao, if the font
has them:

```ts
page.drawText("Xin chào, Привет, Γειά σου", { x: 40, y: 120, font });
```

<img src="images/languages.png" width="840" alt="Greetings in Vietnamese, Russian, Greek, Thai, Japanese, Korean and Chinese">

Arabic, Khmer, Burmese and the scripts of India change the form and the order of letters. They need
[`@kradat/plugin-harfbuzz`](../packages/plugin-harfbuzz/README.md), and a font that has the letters:

```ts
import { harfbuzz } from "@kradat/plugin-harfbuzz";

const pdf = PdfDocument.create({ plugins: [await harfbuzz()] });

pdf.addPage().drawText("नमस्ते, សួស្តី", { x: 40, y: 40, font });
```

<img src="images/more-languages.png" width="840" alt="Greetings in Arabic, Hebrew, Hindi, Bengali, Tamil, Khmer and Burmese">

Without the plugin, [the letters are not as they should be](#letters-that-are-missing).

#### From right to left

Arabic and Hebrew go from right to left, and words of other languages and numbers in them from left to right.
Kradat puts all of them in their places. With a `width`, such a text begins on the right:

```ts
page.drawText("חשבונית INV-001 לתשלום", { x: 40, y: 40, width: 515, font });

// It begins with a Latin letter, so say that it goes from right to left
page.drawText("PDF הוא סוג של קובץ", { x: 40, y: 80, width: 515, direction: "rtl", font });
```

Without a `direction`, the first letter of each paragraph decides. Without a `width`, `x` is on the left also here:
with `align: "right"`, it is where the text begins.

If most of the document goes from right to left, say so with `pdf.direction = "rtl"`. Viewers then show two pages side
by side in that order, and Chrome copies the words in the right order.

### Letters that are missing

What happens to letters that cannot be written as they should be
[depends on `NODE_ENV`](documents.md#what-is-no-reason-to-stop):

|                                   | `development` and `test`  | `production`, or not set                  |
| --------------------------------- | ------------------------- | ----------------------------------------- |
| No font has the letter            | The error `missing-glyph` | A box, and a warning in the console       |
| Its writing system needs a plugin | The error `unsupported`   | Letters one by one, and a warning as well |

With a standard font such as Helvetica, many viewers show the letter in a font of their own instead of the box. That is
good for a name that nobody expected, but no two viewers show the same.

Letters one by one are not joined, and some are in the wrong place. People can guess the words, but it does not
look right. To decide yourself, use `onError`. It hears of text that is drawn, and before anything of it is on the page.
The `text` of the error has the letters:

```ts
const pdf = PdfDocument.create({
  onError: error => {
    // An address with a box in it is of no use
    if (error.code === "missing-glyph") {
      throw error;
    }

    console.warn(error.message, error.text);
  },
});
```

### Paragraphs

With a `width`, lines end where readers expect it: between words, also in Thai and Lao, which have no
spaces between them, and in Chinese and Japanese after almost every letter. `align` puts them to the
left, to the right, in the center, or on both sides (`justify`).

<img src="images/align.png" width="840" alt="The same text with each value of align">

What does not fit into `height` comes back as `rest`, so a long text can go on with the next page:

```ts
const options = { x: 40, y: 40, width: 200, height: 60, font };
let { rest } = page.drawText(longText, options);

while (rest) {
  ({ rest } = pdf.addPage().drawText(rest, options));
}
```

This always comes to an end. If a `height` has no space for even one line, nothing is drawn, because there can be more
space on the next page. If there is not, a line is drawn there, which goes further down than it should. That is
[an error during development](documents.md#what-is-no-reason-to-stop), and a warning in production.

The text itself can say it as well: a line never ends at `\u2060`, and can end at `\u200b`. The words of
Thai and Lao come from the dictionary of the platform, which lacks many loanwords and names. For Thai,
[`@kradat/plugin-thai-break`](../packages/plugin-thai-break/README.md) knows more of them.

### Measure text

To know how much space a text takes before you draw it, use `layoutText()`:

```ts
const layout = pdf.layoutText("Paid", { size: 30 });

page.drawRectangle({ x: 40, y: 40, width: layout.width, height: layout.height, fill: "#fd0" });
page.drawText(layout, { x: 40, y: 40 });
```

### Different looks in one text

Give a list, with an object for each part that looks different:

```ts
page.drawText(["Due in ", { text: "7 days", font: "Helvetica-Bold", color: "#c00" }], {
  x: 40,
  y: 40,
});
```

A part can also have a [`link`](annotations.md#add-links), and is blue and underlined then.

## Shapes

```ts
page.drawRectangle({ x: 40, y: 40, width: 100, height: 50, radius: 8, fill: "#eee" });
page.drawEllipse({ x: 200, y: 65, radius: 25, stroke: "#06c", strokeWidth: 2 });
page.drawLine({ from: { x: 40, y: 120 }, to: { x: 300, y: 120 }, dash: [4, 2] });
page.drawPath("M 0 0 L 20 0 L 10 16 Z", { x: 40, y: 140, scale: 2, fill: "#c00" });
```

<img src="images/shapes.png" width="510" alt="A gray rectangle, a blue circle, a dashed line and a red triangle">

`fill` is the color of the area, and `stroke` that of the line around it. Everything that you draw can have
an `opacity` and a `blend` mode, and everything but lines can `rotate`. Colors are `#rgb`, `#rrggbb`,
`{ gray }`, `{ rgb }`, or `{ cmyk }` for printing.

### Gradients

Areas, lines and text can have colors that go over into others, two or more of them:

```ts
const box = { y: 220, width: 80, height: 60 };

page.drawRectangle({ ...box, x: 40, fill: { linear: ["#06c", "#0cf"] } });
page.drawRectangle({ ...box, x: 140, fill: { linear: ["#c00", "#fc0"], angle: 90 } });
page.drawEllipse({ x: 270, y: 250, radius: 30, fill: { radial: ["#fff", "#c00"] } });
page.drawRectangle({
  ...box,
  x: 320,
  fill: { linear: ["#060", { color: "#6c6", at: 0.8 }, "#fff"], angle: 45 },
});
page.drawText("Summer Sale", {
  x: 40,
  y: 300,
  size: 40,
  color: { linear: ["#c00", "#fa0", "#06c"], angle: 90 },
});
page.drawRectangle({
  x: 320,
  y: 305,
  width: 80,
  height: 40,
  radius: 8,
  stroke: { linear: ["#06c", "#0cf"] },
  strokeWidth: 6,
});
```

<img src="images/gradients.png" width="660" alt="A rectangle that goes from blue at the top to light blue, one from red on the left to yellow, a circle that is white in the middle and red outside, and a rectangle from green in the bottom left corner to white. Below them, a text that goes from red to orange and blue, and a frame that goes from blue to light blue">

- `linear` goes down, or to where the `angle` says, as in CSS: 0 is up, and 90 to the right.
- `radial` goes from the middle to the sides, or to the corners with `to: "corners"`.
- The colors are spread evenly, but with `{ color, at }` they can be anywhere from 0 to 1.

In a text, a gradient goes over all of its lines together. If only a part of the text has it, it goes over that part.

White, gray and black can be in a gradient with colors for printing. Others are made with ink there, and can look
different from the same color elsewhere. That is why there is a warning then, but no error.

## Images

```ts
page.drawImage(logo, { x: 40, y: 40, width: 120 });
page.drawImage(logo, { x: 40, y: 200, width: 100, height: 100, fit: "cover" });
```

The bytes can be those of a JPEG or PNG file. With only a `width` or a `height`, the image keeps its
proportions. With both, `fit` says what to do: `contain`, which is the default, `cover` or `stretch`.

<img src="images/fit.png" width="630" alt="The same image with each value of fit">

If you draw an image often, read it once with `PdfImage.load()`, and draw the result.

## Watermarks, logos and other stamps

A stamp is a drawing to use many times. The file has it only once.

```ts
const stamp = pdf.createStamp({ width: 200, height: 40 });

stamp.drawText("DRAFT", { x: 100, y: 0, size: 32, align: "center", color: "#c00" });

for (const page of pdf.pages) {
  page.drawStamp(stamp, { x: 200, y: 300, rotate: -30, opacity: 0.3 });
}
```

<img src="images/watermark.png" width="595" alt="An invoice with DRAFT across it">

`page.drawPage(other, { x, y, width })` draws a whole page in the same way, also one of another document.

## Groups and layers

```ts
const draft = pdf.layers.add("Draft", { print: false });

page.drawGroup({ x: 100, y: 100, rotate: 45, layer: draft }, group => {
  group.drawRectangle({ x: 0, y: 0, width: 50, height: 50 });
  group.drawText("Turned together", { x: 0, y: 60 });
});
```

Groups can also have an `opacity`, a `scale`, and a `clip` that cuts off what is outside of it.

## Tables

`drawTable()` takes rows of texts and numbers. Its columns are as wide as they need to be, and share the `width` that
you give:

```ts
const rows = [
  ["Drinking water", 12, "54.00"],
  ["Cups", 200, "8.00"],
  [
    { text: "Total", colSpan: 2 },
    { text: "62.00", font: "Helvetica-Bold", fill: "#fe9" },
  ],
];

page.drawTable(rows, {
  x: 40,
  y: 40,
  width: 300,
  head: [["Item", "Count", "Amount"]],
  headStyle: { fill: "#06c", color: "#fff" },
  columns: [{}, { align: "right" }, { width: 80, align: "right" }],
});
```

<img src="images/table.png" width="420" alt="A table with a blue head, and a yellow cell with the total">

A cell is a text as for `drawText()`, a number, or an object with a `text` and what is different about it: `align`,
`verticalAlign`, `fill`, `minHeight`, a `link`, and the options for the look of text. `columns` and `headStyle` take the
same for all cells of a column, and of the head. `null` and `undefined` are empty cells, and those at the end of a row
can be missing.

Numbers are as JavaScript writes them. `Intl.NumberFormat` makes `"1,234.50"` of them.

`lines` are a `grid` around all cells, only between the `rows`, or not there with `none`. They take `stroke` and
`strokeWidth`. `stripe` is a color for every other row, and `padding` the space around what is in a cell. With
`direction: "rtl"`, the first column is on the right.

### Cells over several columns and rows

`colSpan` says how many columns a cell takes, and `rowSpan` how many rows. Leave out what is under it, as in HTML. The
`head` is a list of rows too, so it can have groups of columns:

```ts
page.drawTable(
  [
    [{ text: "North", rowSpan: 2, verticalAlign: "middle" }, "Chiang Mai", 120, 135],
    ["Lamphun", 64, 60],
    ["South", "Krabi", 88, null],
  ],
  {
    x: 40,
    y: 40,
    head: [
      [
        { text: "Region", rowSpan: 2 },
        { text: "City", rowSpan: 2 },
        { text: "Orders", colSpan: 2, align: "center" },
      ],
      ["2025", "2026"],
    ],
    columns: [{}, {}, { align: "right" }, { align: "right" }],
  },
);
```

<img src="images/table-spans.png" width="360" alt="A table with one cell for the two rows of the north, and one above two years">

### Pictures and drawings in cells

A cell with `draw` can have everything that you can draw on a page. Positions count from its corner, and `width` is the
space that it has. The row gets as high as the drawing:

```ts
page.drawTable(
  [
    [{ draw: cell => cell.drawImage(logo, { x: 0, y: 0, width: 40 }) }, "Drinking water"],
    [
      {
        draw: (cell, width) => {
          const bar = { x: 0, y: 0, height: 6, radius: 3 };

          cell.drawRectangle({ ...bar, width, fill: "#eee" });
          cell.drawRectangle({ ...bar, width: width * 0.7, fill: "#06c" });
        },
      },
      "70 % of the cups are sold",
    ],
  ],
  { x: 40, y: 40, columns: [{ width: 80 }], verticalAlign: "middle" },
);
```

<img src="images/table-draw.png" width="360" alt="A table with a logo in a cell, and a blue bar below it">

`draw` is called more than once, because the height of the row has to be known before anything is on the page. So it
should do nothing but draw.

### Tables over several pages

Rows that do not fit into `height` come back as `rest`, as with long texts. The columns stay as wide as they are, and
each page has the head again:

```ts
const options = { x: 40, y: 40, width: 515, height: 700, head: [["Item", "Count", "Amount"]] };
let { rest } = page.drawTable(manyRows, options);

while (rest) {
  ({ rest } = pdf.addPage().drawTable(rest, options));
}
```

A row that does not fit goes to the next page as a whole, and so do rows that share a cell. Only what is too high for any
page is divided. With `splitRows: true`, rows are divided wherever the page ends, which leaves no empty space.

`drawTable()` also gives the `height` of what it drew, and the places of its `rows` and `columns`, for whatever
else you want to put there. In TypeScript, options that have a name need their type, as in
`const options: TableOptions = { … }`.

## Example: an invoice with a table

This is a whole program for Bun and Node.js, which needs only a `logo.png`:

```ts
import { PdfDocument } from "kradat";
import { readFileSync, writeFileSync } from "node:fs";

const items = [
  { name: "Drinking water, 20 litres, with delivery to the second floor", count: 12, price: 4.5 },
  { name: "Water dispenser, rent for one month", count: 1, price: 15 },
  { name: "Cups", count: 200, price: 0.04 },
];
const money = new Intl.NumberFormat("en", { minimumFractionDigits: 2 });
const bold = "Helvetica-Bold";

const pdf = PdfDocument.create();
const page = pdf.addPage({ size: "a4" });

page.drawImage(readFileSync("logo.png"), { x: 40, y: 40, height: 50 });
page.drawText("Invoice INV-001", { x: 555, y: 40, font: bold, size: 22, align: "right" });
page.drawText("Mali Jaidee\n12 River Road\nBangkok", { x: 40, y: 115 });

const rows = items.map(({ name, count, price }) => [
  name,
  count,
  money.format(price),
  money.format(count * price),
]);

// For more items than one page can have, go on with `table.rest` as above
const table = page.drawTable(rows, {
  x: 40,
  y: 192,
  width: 515,
  head: [["Item", "Count", "Price", "Amount"]],
  columns: [
    {},
    { width: 90, align: "right" },
    { width: 90, align: "right" },
    { width: 95, align: "right" },
  ],
  lines: "rows",
  // The texts begin and end where those above do
  padding: { x: 0, y: 8 },
});

const y = 200 + table.height;
const total = items.reduce((sum, { count, price }) => sum + count * price, 0);

page.drawRectangle({ x: 350, y, width: 215, height: 30, radius: 4, fill: "#e6f4f1" });
page.drawText("Total", { x: 360, y: y + 8, font: bold });
page.drawText(money.format(total), { x: 555, y: y + 8, font: bold, align: "right" });

writeFileSync("invoice.pdf", pdf.save());
```

<img src="images/invoice.png" width="833" alt="The invoice that it makes">

## In the API

[Drawing](api.md#drawing) · [Options for text](api.md#options-for-text) ·
[Fonts, images and measures](api.md#fonts-images-and-measures) · [Layers](api.md#layers)
