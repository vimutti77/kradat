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
`letterSpacing`, `lineHeight`, and an `outline` around the letters.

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
- Bold and italic letters are in files of their own, such as `NotoSansJP-Bold.ttf`. If one file has all of them
  (a variable font), Kradat uses only its usual look.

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
- `radial` goes from the middle to the sides, or to the corners with `to: "corners"`. With `focus: { x, y }`, it starts
  somewhere else, from -1 for the left or the top to 1.
- The colors are spread evenly, but with `{ color, at }` they can be anywhere from 0 to 1.

In a text, a gradient goes over all of its lines together. If only a part of the text has it, it goes over that part.

White, gray and black can be in a gradient with colors for printing. Others are made with ink there, and can look
different from the same color elsewhere. That is why there is a warning then, but no error.

### Patterns

An area can also be full of a small drawing, which is repeated:

```ts
const stripes = {
  width: 8,
  height: 8,
  tile: tile => tile.drawPath("M 0 8 L 8 0 M -2 2 L 2 -2 M 6 10 L 10 6", { stroke: "#06c" }),
};
const dots = {
  width: 10,
  height: 10,
  tile: tile => tile.drawEllipse({ x: 5, y: 5, radius: 2, fill: "#c00" }),
};

page.drawRectangle({ x: 40, y: 320, width: 180, height: 60, fill: stripes, stroke: "#06c" });
page.drawRectangle({ x: 240, y: 320, width: 180, height: 60, radius: 30, fill: dots });
```

<img src="images/patterns.png" width="630" alt="A rectangle with blue stripes, and one with round corners and red dots">

`tile` draws it once, in an area of that `width` and `height`. The first one starts in the top left corner of what is
filled, or `x` and `y` away from it.

## Images

```ts
page.drawImage(logo, { x: 40, y: 40, width: 120 });
page.drawImage(logo, { x: 40, y: 200, width: 100, height: 100, fit: "cover" });
```

The bytes can be those of a JPEG or PNG file. With only a `width` or a `height`, the image keeps its
proportions. With both, `fit` says what to do: `contain`, which is the default, `cover` or `stretch`.

<img src="images/fit.png" width="630" alt="The same image with each value of fit">

If you draw an image often, read it once with `PdfImage.load()`, and draw the result.

## SVG files

[`@kradat/svg`](../packages/svg/README.md) draws them as shapes and texts, so they stay sharp at every size:

```ts
import { drawSvg } from "@kradat/svg";

const picture = `
  <svg viewBox="0 0 200 100" font-family="sans-serif">
    <linearGradient id="sky" x2="0" y2="1">
      <stop stop-color="#06c"/><stop offset="1" stop-color="#9df"/>
    </linearGradient>
    <clipPath id="frame"><rect width="200" height="100" rx="12"/></clipPath>
    <g clip-path="url(#frame)">
      <rect width="200" height="100" fill="url(#sky)"/>
      <circle cx="156" cy="30" r="12" fill="#fd5"/>
      <path d="M-10 100 L55 30 L95 72 L125 48 L180 100 Z" fill="#146"/>
    </g>
    <text x="100" y="92" fill="#fff" font-size="12" text-anchor="middle">North Ridge</text>
  </svg>`;

drawSvg(page, picture, { x: 40, y: 40, width: 200 });
drawSvg(page, picture, { x: 260, y: 40, width: 80, rotate: 10 });
```

<img src="images/svg.png" width="510" alt="A picture of mountains with a name, and a small one that is turned">

It takes the bytes of a file as well. Its texts need fonts like any other text:
`drawSvg(page, svgFile, { x, y, font: thaiFont })`. The page of the package says
[what it leaves out](../packages/svg/README.md#what-it-draws), such as shadows.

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

Groups can also have an `opacity`, a `scale`, and a `clip` that cuts off what is outside of it. With `isolate: true`,
a `blend` in the group mixes only with the rest of the group, and not with what is behind it.

A `mask` can do that softly. What is white in it can be seen, what is black or empty cannot, and gray is in
between:

```ts
const place = { x: 40, y: 40, width: 200, height: 120 };

page.drawGroup(
  { mask: mask => mask.drawRectangle({ ...place, fill: { linear: ["#fff", "#000"] } }) },
  group => group.drawImage(logo, place),
);
```

## Example: an invoice with a table

Kradat has no tables of its own. `drawText()` gives the height of a text, and that is all you need to draw
one. This is a whole program for Bun and Node.js, which needs only a `logo.png`:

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
let page = pdf.addPage({ size: "a4" });
let y = 200;

page.drawImage(readFileSync("logo.png"), { x: 40, y: 40, height: 50 });
page.drawText("Invoice INV-001", { x: 555, y: 40, font: bold, size: 22, align: "right" });
page.drawText("Mali Jaidee\n12 River Road\nBangkok", { x: 40, y: 115 });

// Numbers end at the right of their column, so `x` is there
page.drawText("Item", { x: 40, y, font: bold });
page.drawText("Count", { x: 370, y, font: bold, align: "right" });
page.drawText("Price", { x: 460, y, font: bold, align: "right" });
page.drawText("Amount", { x: 555, y, font: bold, align: "right" });
y += 28;

for (const { name, count, price } of items) {
  // Go on with another page if this one is full
  if (y > page.height - 100) {
    page = pdf.addPage({ size: "a4" });
    y = 40;
  }

  page.drawLine({ from: { x: 40, y: y - 8 }, to: { x: 555, y: y - 8 }, stroke: "#ccc" });

  // A long name takes several lines, and the row is as high as they are
  const { height } = page.drawText(name, { x: 40, y, width: 240 });

  page.drawText(String(count), { x: 370, y, align: "right" });
  page.drawText(money.format(price), { x: 460, y, align: "right" });
  page.drawText(money.format(count * price), { x: 555, y, align: "right" });
  y += height + 16;
}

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
