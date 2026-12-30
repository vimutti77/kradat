# Drawing

You can draw on every page, also on those of a file that you opened. `x` and `y` count from the top left
corner, with `y` going down, in points of 1/72 inch. What you draw goes in front of what the page has.
All functions that draw also take `page.background`, for what lies behind it.

## Text

```ts try=page
import * as k from "kradat";

k.drawText(page, { text: "Water bill", x: 40, y: 40 });
k.drawText(
  page,
  { text: "Paid", x: 40, y: 80 },
  { font: "Helvetica-Bold", fontSize: 24, color: "#0a5" },
);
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
3. Read its bytes, and give them to `loadFont()`:

|         | Load a font                                                                    |
| ------- | ------------------------------------------------------------------------------ |
| Bun     | `loadFont(await Bun.file("fonts/NotoSansJP-Regular.ttf").bytes())`             |
| Node.js | `loadFont(readFileSync("fonts/NotoSansJP-Regular.ttf"))`                       |
| Browser | `loadFont(await (await fetch("/fonts/NotoSansJP-Regular.ttf")).arrayBuffer())` |

Then draw with it. If you give a list, each letter is written with the first font that has it:

```ts
import * as k from "kradat";

const japaneseFont = k.loadFont(fontFile);

k.drawText(page, { text: "合計", x: 40, y: 40 }, { font: japaneseFont });
k.drawText(page, { text: "Total 合計", x: 40, y: 80 }, { font: ["Helvetica", japaneseFont] });
```

- Load a font once, and use it in as many documents as you like. Each gets only the letters that it uses.
- TTF, OTF, TTC and WOFF files work, and WOFF2 files [with one more step](#fonts-of-web-pages).
- Bold and italic letters are in files of their own, such as `NotoSansJP-Bold.ttf`, or
  [all in one file](#one-file-for-many-looks).

#### One file for many looks

Most fonts of Google Fonts come as one file that has all looks, from thin to black. These are called variable
fonts, and have names such as `Inter[opsz,wght].ttf`. `loadFont()` alone uses only the usual look, which each
font chooses for itself. **In many, that is the thinnest**, such as in Montserrat, Noto Sans JP, Outfit, Public Sans and
Raleway. So if a text is too thin to read well, or for any other look, `extractStaticFont()` makes the one that you want:

```ts
import * as k from "kradat";

const regular = k.loadFont(k.extractStaticFont(variableFontFile, { wght: 400 }));
const bold = k.loadFont(k.extractStaticFont(variableFontFile, { wght: 700 }));

k.drawText(page, { text: "Total", x: 40, y: 40 }, { font: bold });
```

<img src="images/variable-fonts.png" width="840" alt="Texts in five weights, with five slants, and in four widths">

These are the most common things that can be changed, which are called axes. Fonts can have others:

| Axis   | What it changes     | Values                                                                     |
| ------ | ------------------- | -------------------------------------------------------------------------- |
| `wght` | How thick it is     | From 100 to 900, with 400 for regular and 700 for bold letters             |
| `wdth` | How wide it is      | In percent, such as 75 for narrow letters                                  |
| `slnt` | How far it leans    | In degrees. Below 0 is to the right, such as -10                           |
| `ital` | If it is italic     | 1 for italic letters, 0 for others                                         |
| `opsz` | What size it is for | The size of the text in points. Letters for small sizes are easier to read |

`extractFontAxes()` lists what a font has, with the smallest, the usual and the largest value:

```ts
for (const { tag, name, min, default: usual, max } of k.extractFontAxes(variableFontFile)) {
  console.log(`${tag} (${name}): from ${min} to ${max}, usually ${usual}`);
}
```

- Axes that you leave out have their usual value. An axis or a value that the font does not have is
  [no reason to stop](documents.md#what-is-no-reason-to-stop) in production: the font has the nearest value.
- Make each look once, and not for every document: it takes 5 to 90 milliseconds for most fonts, and half a second for
  one with all letters of Japanese.
- TTF, OTF, TTC and WOFF files work. For a TTC file, the option `face` says which font of it to use.

#### Fonts of web pages

Most of them are in the format WOFF2. `decompressWoff2()` makes a TTF or OTF file of it:

```ts
const font = k.loadFont(k.decompressWoff2(woff2File));

k.drawText(page, { text: "Invoice", x: 40, y: 40 }, { font });
```

- These fonts are often divided into many files, such as one for Latin and one for Thai letters. Load those that you need,
  and draw with all of them: `font: [latin, thai]`.
- It makes an app about 65 KB larger when it is compressed. Most of that is a list of words that every program for this
  format needs. So take a font in another format if you can choose.

### Languages

Latin, Greek, Cyrillic and Hebrew letters work, and so do Chinese, Japanese, Korean, Thai and Lao, if the font
has them:

```ts
k.drawText(page, { text: "Xin chào, Привет, Γειά σου", x: 40, y: 120 }, { font });
```

<img src="images/languages.png" width="840" alt="Greetings in Vietnamese, Russian, Greek, Thai, Japanese, Korean and Chinese">

Arabic, Khmer, Burmese and the scripts of India change the form and the order of letters. They need
[`@kradat/plugin-harfbuzz`](../packages/plugin-harfbuzz/README.md), and a font that has the letters:

```ts
import { harfbuzz } from "@kradat/plugin-harfbuzz";
import * as k from "kradat";

const pdf = k.createPdf({ plugins: [await harfbuzz()] });

k.drawText(k.addPage(pdf), { text: "नमस्ते, សួស្តី", x: 40, y: 40 }, { font });
```

<img src="images/more-languages.png" width="840" alt="Greetings in Arabic, Hebrew, Hindi, Bengali, Tamil, Khmer and Burmese">

Without the plugin, [the letters are not as they should be](#letters-that-are-missing).

#### From right to left

Arabic and Hebrew go from right to left, and words of other languages and numbers in them from left to right.
Kradat puts all of them in their places. With a `width`, such a text begins on the right:

```ts
k.drawText(page, { text: "חשבונית INV-001 לתשלום", x: 40, y: 40 }, { width: 515, font });

// It begins with a Latin letter, so say that it goes from right to left
k.drawText(
  page,
  { text: "PDF הוא סוג של קובץ", x: 40, y: 80 },
  { width: 515, direction: "rtl", font },
);
```

Without a `direction`, the first letter of each paragraph decides. Without a `width`, `x` is on the left also here:
with `align: "right"`, it is where the text begins.

If most of the document goes from right to left, say so with `updatePdf(pdf, { direction: "rtl" })`. Viewers then show two pages side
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
const pdf = k.createPdf({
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

```ts try=page,font,longText
const place = { x: 40, y: 40 };
const options = { width: 200, height: 60, font };
let { rest } = k.drawText(page, { ...place, text: longText }, options);

while (rest) {
  ({ rest } = k.drawText(k.addPage(pdf), { ...place, text: rest }, options));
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

```ts try=page
const layout = k.layoutText(pdf, "Paid", { fontSize: 30 });
const { width, height } = layout;

k.drawRectangle(page, { x: 40, y: 40, width, height }, { fill: "#fd0" });
k.drawText(page, { layout, x: 40, y: 40 });
```

`drawText()` takes the `layout` instead of a `text`. It has its size and look already, so options such as `fontSize` and
`width` belong to `layoutText()`.

### Different looks in one text

Give a list, with an object for each part that looks different:

```ts try=page
k.drawText(page, {
  text: ["Due in ", { text: "7 days", font: "Helvetica-Bold", color: "#c00" }],
  x: 40,
  y: 40,
});
```

A part can also have a [`link`](annotations.md#add-links), and is blue and underlined then.

## Shapes

```ts try=page
k.drawRectangle(page, { x: 40, y: 40, width: 100, height: 50 }, { radius: 8, fill: "#eee" });
k.drawEllipse(page, { x: 200, y: 65, radius: 25 }, { stroke: "#06c", strokeWidth: 2 });
k.drawLine(page, { from: { x: 40, y: 120 }, to: { x: 300, y: 120 } }, { dash: [4, 2] });
k.drawPath(page, "M 0 0 L 20 0 L 10 16 Z", { x: 40, y: 140, scale: 2, fill: "#c00" });
```

<img src="images/shapes.png" width="510" alt="A gray rectangle, a blue circle, a dashed line and a red triangle">

`fill` is the color of the area, and `stroke` that of the line around it. Everything that you draw but [tables](#tables) can have
an `opacity` and a `blend` mode such as `"Multiply"`, and everything but lines and tables can `rotate`. Colors are `#rgb`, `#rrggbb`,
`{ gray }`, `{ rgb }`, or `{ cmyk }` for printing.

### Gradients

Areas, lines and text can have colors that go over into others, two or more of them:

```ts try=page
const box = { y: 220, width: 80, height: 60 };

k.drawRectangle(page, { ...box, x: 40 }, { fill: { linear: ["#06c", "#0cf"] } });
k.drawRectangle(page, { ...box, x: 140 }, { fill: { linear: ["#c00", "#fc0"], angle: 90 } });
k.drawEllipse(page, { x: 270, y: 250, radius: 30 }, { fill: { radial: ["#fff", "#c00"] } });
k.drawRectangle(
  page,
  { ...box, x: 320 },
  { fill: { linear: ["#060", { color: "#6c6", at: 0.8 }, "#fff"], angle: 45 } },
);
k.drawText(
  page,
  { text: "Summer Sale", x: 40, y: 300 },
  { fontSize: 40, color: { linear: ["#c00", "#fa0", "#06c"], angle: 90 } },
);
k.drawRectangle(
  page,
  { x: 320, y: 305, width: 80, height: 40 },
  { radius: 8, stroke: { linear: ["#06c", "#0cf"] }, strokeWidth: 6 },
);
```

<img src="images/gradients.png" width="660" alt="A rectangle that goes from blue at the top to light blue, one from red on the left to yellow, a circle that is white in the middle and red outside, and a rectangle from green in the bottom left corner to white. Below them, a text that goes from red to orange and blue, and a frame that goes from blue to light blue">

- `linear` goes down, or to where the `angle` says, as in CSS: 0 is up, and 90 to the right.
- `radial` goes from the middle to the sides, or to the corners with `to: "corners"`, as `radial-gradient()` of CSS does.
  With `focus: { x, y }`, it starts somewhere else, from -1 for the left or the top to 1.
- The colors are spread evenly, but with `{ color, at }` they can be anywhere from 0 to 1.
- With `{ color, opacity }`, one can see through a color: 0 is invisible, and 1 is as without it. It goes over into that of
  the next color, so that something can fade out.

This makes a picture darker at the bottom, so that one can read white text there:

```ts
const photo = { x: 40, y: 40, width: 240, height: 160 };

k.drawImage(
  page,
  { image: logo, x: photo.x, y: photo.y },
  { width: photo.width, height: photo.height, fit: "cover" },
);
k.drawRectangle(page, photo, { fill: { linear: [{ color: "#000", opacity: 0 }, "#000"] } });
k.drawText(page, { text: "Summer in Chiang Mai", x: 52, y: 172 }, { color: "#fff" });
```

In a text, a gradient goes over all of its lines together. If only a part of the text has it, it goes over that part.

White, gray and black can be in a gradient with colors for printing. Others are made with ink there, and can look
different from the same color elsewhere. That is why there is a warning then, but no error.

### Patterns

An area can also be full of a small drawing, which is repeated:

```ts try=page
k.drawRectangle(
  page,
  { x: 40, y: 320, width: 180, height: 60 },
  {
    fill: {
      width: 8,
      height: 8,
      pattern: canvas =>
        k.drawPath(canvas, "M 0 8 L 8 0 M -2 2 L 2 -2 M 6 10 L 10 6", { stroke: "#06c" }),
    },
    stroke: "#06c",
  },
);
k.drawRectangle(
  page,
  { x: 240, y: 320, width: 180, height: 60 },
  {
    radius: 30,
    fill: {
      width: 10,
      height: 10,
      pattern: canvas => k.drawEllipse(canvas, { x: 5, y: 5, radius: 2 }, { fill: "#c00" }),
    },
  },
);
```

<img src="images/patterns.png" width="630" alt="A rectangle with blue stripes, and one with round corners and red dots">

`pattern` draws it once, in an area of that `width` and `height`. The first one starts in the top left corner of what is
filled, or `x` and `y` away from it.

## Images

```ts try=page,logo
k.drawImage(page, { image: logo, x: 40, y: 40 }, { width: 120 });
k.drawImage(page, { image: logo, x: 40, y: 200 }, { width: 100, height: 100, fit: "cover" });
```

The bytes can be those of a JPEG or PNG file. With only a `width` or a `height`, the image keeps its
proportions. With both, `fit` says what to do: `contain`, which is the default, `cover` or `stretch`.

<img src="images/fit.png" width="630" alt="The same image with each value of fit">

If you draw an image often, read it once with `loadImage()`, and draw the result.

Without a size, a pixel is as large as a point, so that an image with 595 pixels is as wide as a page of A4. For a scan,
`dpi` says how many pixels an inch of the paper had, if that is in the file:

```ts
const scan = k.loadImage(readFileSync("scan.jpg"));

k.drawImage(page, { image: scan, x: 0, y: 0 }, { width: k.inch(scan.width / (scan.dpi ?? 300)) });
```

Many programs write 72 into files without a reason. That is why `drawImage()` does not use it by itself.

### Other formats

Kradat draws no WebP, AVIF or HEIC files, because PDF files cannot have them. In a browser, a canvas makes a PNG file of
everything that the browser can show:

```ts
// The file that somebody chose, or a Blob
const bitmap = await createImageBitmap(webpFile);
const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);

canvas.getContext("2d")?.drawImage(bitmap, 0, 0);

const png = await canvas.convertToBlob({ type: "image/png" });

k.drawImage(page, { image: await png.arrayBuffer(), x: 40, y: 40 }, { width: 120 });
```

For photos, `{ type: "image/jpeg", quality: 0.9 }` makes much smaller files, but these cannot be transparent. In Bun and
Node.js, a package such as [sharp](https://sharp.pixelplumbing.com) does the same: `await sharp(webpFile).png().toBuffer()`.

## SVG files

`drawSvg()` draws them as shapes and texts. So logos, icons and charts stay sharp at every size, and people can select and
find the texts in them:

```ts try=page
import * as k from "kradat";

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

k.drawSvg(page, { svg: picture, x: 40, y: 40 }, { width: 200 });
k.drawSvg(page, { svg: picture, x: 260, y: 40 }, { width: 80, rotate: 10 });
```

<img src="images/svg.png" width="510" alt="A picture of mountains with a name, and a small one that is turned">

It takes the bytes of a file as well. Without a `width` or a `height`, the drawing is as large as the file says, where 96
pixels are an inch. The function gives the box that it takes on the page.

- **Often the same file?** Read it once with `loadSvg(file)`, and draw the result. On every page, such as a letterhead,
  draw it on [a stamp](#watermarks-logos-and-other-stamps), and the document has it only once.
- **Screen readers** need words for a picture. In [documents with tags](accessibility.md#pictures), give it an `alt`, such
  as `alt: "Water works of Chiang Mai"`. They do not read the texts in it. If it is only decoration, write `alt: ""`.
- **Icons** often have no color of their own: `color: "#06c"` says what `currentColor` is.
- **Fonts** are not in the file. Give those that it asks for, by their names:
  `fonts: { Inter: regular, "Inter bold": bold }`. All other texts are written with `font`. Without that, they are in
  Helvetica, Times or Courier, which have only Latin letters.

It draws shapes, gradients, patterns, clips, masks, marks on lines, copies and symbols, style sheets with variables,
blending, and texts, also along a line or from the top to the bottom. Pictures are drawn if they are in the file itself, as
a PNG, JPEG or SVG. This is what it leaves out:

- Filters, such as shadows and blur. What they are for is drawn without them.
- Pictures with an address, and those in other formats, such as WebP. Nothing is loaded from anywhere, so files of
  people that you do not know are safe to draw.
- HTML in the file (`foreignObject`), animations and scripts.
- Letters with several colors, such as emoji.

If a file has filters, HTML, or pictures and copies that would have to be loaded, there is a warning in the console that
names them. It is no error, because the rest is drawn as usual. With `onWarning`, you get it instead of the console, with
the code `unsupported`.

Files that end with `.svgz` have to be unpacked first, such as with `gunzipSync()` of `node:zlib`.

## Watermarks, logos and other stamps

A stamp is a drawing to use many times. The file has it only once.

```ts try=bill
const stamp = k.createStamp(pdf, { width: 200, height: 40 });

k.drawText(
  stamp,
  { text: "DRAFT", x: 100, y: 0 },
  { fontSize: 32, align: "center", color: "#c00" },
);

for (const page of pdf.pages) {
  k.drawStamp(page, { stamp, x: 200, y: 300 }, { rotate: -30, opacity: 0.3 });
}
```

<img src="images/watermark.png" width="595" alt="An invoice with DRAFT across it">

`drawPage(page, { page: other, x, y }, { width })` draws a whole page in the same way, also one of another document. Its form
fields, comments and links are not a part of it, so they are left out, with a warning. `flattenPdf()` makes what people see of
them a part of it.

## Groups and layers

```ts try=page
const draft = k.addLayer(pdf, "Draft", { print: false });

k.drawGroup(page, { x: 100, y: 100, rotate: 45, layer: draft }, group => {
  k.drawRectangle(group, { x: 0, y: 0, width: 50, height: 50 });
  k.drawText(group, { text: "Turned together", x: 0, y: 60 });
});
```

Links in a text go with the group. Comments, form fields and `addLink()` belong to the page, and count from its corner.

Groups can also have an `opacity`, a `scale`, and a `clip` that cuts off what is outside of it. With `isolate: true`,
a `blend` in the group mixes only with the rest of the group, and not with what is behind it.

A `mask` can do that softly. What is white in it can be seen, what is black or empty cannot, and gray is in
between:

```ts try=page,logo
const box = { x: 40, y: 40, width: 200, height: 120 };

k.drawGroup(
  page,
  { mask: mask => k.drawRectangle(mask, box, { fill: { linear: ["#fff", "#000"] } }) },
  group => k.drawImage(group, { image: logo, x: 40, y: 40 }, { width: 200, height: 120 }),
);
```

### Remove hidden layers

A hidden layer is still in the file, and everyone can show it again. `flattenLayers()` removes what is hidden, and makes
the rest a part of the pages, without layers:

```ts
import * as k from "kradat";

const prices = k.getLayer(pdf, "Prices");

if (prices) {
  k.updateLayer(prices, { visible: false });
}

k.flattenLayers(pdf);
```

Text, pictures, comments and form fields in hidden layers are gone for good, and so are their tags.

- **Only some layers:** with `flattenLayers(pdf, { layers: [prices] })`, people can still show and hide the others.
- **For printing:** what counts is which layers are `visible`. With `{ as: "print" }`, it is which ones are printed.

Nothing of what was hidden stays in the file, except that a font can still have letters which nothing shows anymore. The
file has to be written anew for that: `pdf.canSaveIncrementally` is `false` after that, and earlier signatures end.
Programs such as Illustrator can also keep a copy of their original in the file, with all layers. That is gone too, so
they open the file as any other PDF.

## Tables

`drawTable()` takes rows of texts and numbers. Its columns are as wide as they need to be, and share the `width` that
you give, except for those with a `width` of their own. Without one, the table can go up to the right side of the page:

```ts try=page
k.drawTable(
  page,
  {
    rows: [
      ["Drinking water", 12, "54.00"],
      ["Cups", 200, "8.00"],
    ],
    x: 40,
    y: 40,
  },
  {
    width: 300,
    head: [["Item", "Count", "Amount"]],
    headStyle: { fill: "#06c", color: "#fff" },
    foot: [
      [
        { text: "Total", colSpan: 2 },
        { text: "62.00", fill: "#fe9" },
      ],
    ],
    columns: [{}, { align: "right" }, { width: 80, align: "right" }],
  },
);
```

<img src="images/table.png" width="420" alt="A table with a blue head, and a yellow cell with the total">

A cell is a text as for `drawText()`, a number, or an object with a `text` and what is different about it: `align`,
`verticalAlign`, `fill`, `minHeight`, a `link`, and the options for the look of text. `columns`,
`headStyle` and `footStyle` take the same for all cells of a column, of the head and of the foot. `null` and `undefined`
are empty cells, and those at the end of a row can be missing.

Numbers are as JavaScript writes them. `Intl.NumberFormat` makes `"1,234.50"` of them.

`stripe` is a color for every other row, and `padding` the space around what is in a cell. With `direction: "rtl"`, the
first column is on the right.

### Lines and totals

`lines` are a `grid` around all cells, only between the `rows`, only below the `head`, or not there with `false`. They
take `stroke` and `strokeWidth`. A cell, a column, the head and the foot can say for each side what is different there,
with `true`, `false`, or a line with a look of its own:

```ts
k.drawTable(
  page,
  { rows, x: 40, y: 40 },
  {
    width: 300,
    lines: "head",
    head: [["Item", "Count", "Amount"]],
    foot: [
      [
        { text: "Total", colSpan: 2 },
        { text: "62.00", lines: { bottom: { stroke: "#06c", strokeWidth: 2 } } },
      ],
    ],
    footStyle: { lines: { top: true } },
    columns: [{}, { align: "right" }, { width: 80, align: "right" }],
  },
);
```

<img src="images/table-lines.png" width="420" alt="A table with a line below the head and one above the total, which has a wide blue line below it">

Cells next to each other share the line between them. If both say something about it, it is the wider one.

The `foot` is a list of rows as the `head` is, and is bold like it if you say nothing about its font.

### Cells over several columns and rows

`colSpan` says how many columns a cell takes, and `rowSpan` how many rows. Leave out what is under it, as in HTML. The
`head` is a list of rows too, so it can have groups of columns:

```ts try=page
k.drawTable(
  page,
  {
    rows: [
      [{ text: "North", rowSpan: 2, verticalAlign: "middle" }, "Chiang Mai", 120, 135],
      ["Lamphun", 64, 60],
      ["South", "Krabi", 88, null],
    ],
    x: 40,
    y: 40,
  },
  {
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

```ts try=page,logo
k.drawTable(
  page,
  {
    rows: [
      [
        { draw: cell => k.drawImage(cell, { image: logo, x: 0, y: 0 }, { width: 40 }) },
        "Drinking water",
      ],
      [
        {
          draw: (cell, width) => {
            const bar = { x: 0, y: 0, width, height: 6 };

            k.drawRectangle(cell, bar, { radius: 3, fill: "#eee" });
            k.drawRectangle(cell, { ...bar, width: width * 0.7 }, { radius: 3, fill: "#06c" });
          },
        },
        "70 % of the cups are sold",
      ],
    ],
    x: 40,
    y: 40,
  },
  { columns: [{ width: 80 }], verticalAlign: "middle" },
);
```

<img src="images/table-draw.png" width="360" alt="A table with a logo in a cell, and a blue bar below it">

`draw` is called more than once, because the height of the row has to be known before anything is on the page. So it
should do nothing but draw.

### Tables over several pages

Rows that do not fit into `height` come back as `rest`, as with long texts. The columns stay as wide as they are, and
each page has the head again:

```ts try=page,manyRows
const place = { x: 40, y: 40 };
const options = { width: 515, height: 700, head: [["Item", "Count", "Amount"]] };
let { rest } = k.drawTable(page, { ...place, rows: manyRows }, options);

while (rest) {
  ({ rest } = k.drawTable(k.addPage(pdf), { ...place, rows: rest }, options));
}
```

The `foot` is there once, below the last row. If it has no space there, the last row goes with it to the next page, so
that a total is not alone, unless that row is the only one on its page. With `repeatFoot: true`, the foot is at the end
of each page.

A row that does not fit goes to the next page as a whole, and so do rows that share a cell. Only what is too high for any
page is divided. With `splitRows: true`, rows are divided wherever the page ends, which leaves no empty space.

`drawTable()` also gives the `height` of what it drew, and the places of its `rows` and `columns`, for whatever
else you want to put there. In TypeScript, what has a name needs its type if it has words or colors in it, as in
`const options: DrawTableOptions = { … }` and `const rows: TableRow[] = [ … ]`.

## Example: an invoice with a table

This is a whole program for Bun and Node.js, which needs only a `logo.png`:

```ts try
import * as k from "kradat";
import { readFileSync, writeFileSync } from "node:fs";

const items = [
  { name: "Drinking water, 20 litres, with delivery to the second floor", count: 12, price: 4.5 },
  { name: "Water dispenser, rent for one month", count: 1, price: 15 },
  { name: "Cups", count: 200, price: 0.04 },
];
const money = new Intl.NumberFormat("en", { minimumFractionDigits: 2 });
const bold = "Helvetica-Bold";

const pdf = k.createPdf();
const page = k.addPage(pdf, { size: "a4" });

k.drawImage(page, { image: readFileSync("logo.png"), x: 40, y: 40 }, { height: 50 });
k.drawText(
  page,
  { text: "Invoice INV-001", x: 555, y: 40 },
  { font: bold, fontSize: 22, align: "right" },
);
k.drawText(page, { text: "Mali Jaidee\n12 River Road\nBangkok", x: 40, y: 115 });

const rows = items.map(({ name, count, price }) => [
  name,
  count,
  money.format(price),
  money.format(count * price),
]);

// For more items than one page can have, go on with `table.rest` as above
const table = k.drawTable(
  page,
  { rows, x: 40, y: 192 },
  {
    width: 515,
    head: [["Item", "Count", "Price", "Amount"]],
    columns: [
      {},
      { width: 90, align: "right" },
      { width: 90, align: "right" },
      { width: 95, align: "right" },
    ],
    lines: "rows", // The texts begin and end where those above do
    padding: { x: 0, y: 8 },
  },
);

const y = 200 + table.height;
const total = items.reduce((sum, { count, price }) => sum + count * price, 0);

k.drawRectangle(page, { x: 350, y, width: 215, height: 30 }, { radius: 4, fill: "#e6f4f1" });
k.drawText(page, { text: "Total", x: 360, y: y + 8 }, { font: bold });
k.drawText(page, { text: money.format(total), x: 555, y: y + 8 }, { font: bold, align: "right" });

writeFileSync("invoice.pdf", k.savePdf(pdf));
```

<img src="images/invoice.png" width="833" alt="The invoice that it makes">

## In the API

[Drawing](api.md#drawing) · [Options for text](api.md#options-for-text) ·
[Fonts, images and measures](api.md#fonts-images-and-measures) · [Layers](api.md#layers)
