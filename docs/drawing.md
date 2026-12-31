# Drawing

This guide shows how to draw text, shapes, images, SVG files and tables. You can draw on new pages, and on the pages of
a file that you opened.

`x` and `y` are measured from the top left corner of the page, and `y` goes down. They are in points, which are 1/72 of
an inch. New drawings go in front of everything that is already on the page. To draw behind it, pass `page.background`
instead of `page`.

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

`x` and `y` are the top left corner of the text. With `baseline: true`, `y` is the line that the letters stand on. There
are [more options](api.md#options-for-text), such as `underline`, `letterSpacing`, `lineHeight` and `outline`.

### Fonts

#### Standard fonts

These 14 fonts work without a font file. Pass the name as `font`:

| Looks like                             | Regular        | Bold             | Italic              | Bold and italic         |
| -------------------------------------- | -------------- | ---------------- | ------------------- | ----------------------- |
| Arial                                  | `Helvetica`    | `Helvetica-Bold` | `Helvetica-Oblique` | `Helvetica-BoldOblique` |
| Times New Roman                        | `Times-Roman`  | `Times-Bold`     | `Times-Italic`      | `Times-BoldItalic`      |
| A typewriter                           | `Courier`      | `Courier-Bold`   | `Courier-Oblique`   | `Courier-BoldOblique`   |
| Greek letters and signs, such as α ≤ ∞ | `Symbol`       |                  |                     |                         |
| Small pictures, such as ✓ ✗ ★          | `ZapfDingbats` |                  |                     |                         |

<img src="images/standard-fonts.png" width="840" alt="The standard fonts, in the order of the table">

The default is `Helvetica`. The first three rows only have Latin letters, and some viewers only show those of Western
Europe. For Polish or Turkish, for example, use a font file.

#### Font files

For other letters or another look, use a font file:

1. Download a font that has the letters that you need. [Noto](https://fonts.google.com/noto) has free fonts for almost
   every language.
2. Put the file into your project, for example into a folder `fonts`. For a browser, it has to be in a folder that the
   browser can load from, which is `public` in many projects.
3. Read its bytes, and pass them to `loadFont()`:

|         | Load a font                                                                    |
| ------- | ------------------------------------------------------------------------------ |
| Bun     | `loadFont(await Bun.file("fonts/NotoSansJP-Regular.ttf").bytes())`             |
| Node.js | `loadFont(readFileSync("fonts/NotoSansJP-Regular.ttf"))`                       |
| Browser | `loadFont(await (await fetch("/fonts/NotoSansJP-Regular.ttf")).arrayBuffer())` |

Then draw with the font. If you pass a list of fonts, Kradat writes each letter with the first font that has it:

```ts
import * as k from "kradat";

const japaneseFont = k.loadFont(fontFile);

k.drawText(page, { text: "合計", x: 40, y: 40 }, { font: japaneseFont });
k.drawText(page, { text: "Total 合計", x: 40, y: 80 }, { font: ["Helvetica", japaneseFont] });
```

- Load a font once, and use it in as many documents as you like. Each document stores only the letters that it uses.
- TTF, OTF, TTC and WOFF files work. WOFF2 files need [one more step](#woff2-fonts).
- Bold and italic letters have their own files, such as `NotoSansJP-Bold.ttf`, or are [all in one
  file](#variable-fonts).
- **Emoji** have one color. If the font has several colors for a letter, Kradat draws its outline, and there is a warning.
  Some fonts only have colored pictures and no outlines, such as Apple Color Emoji and many versions of Noto Color Emoji.
  Kradat cannot draw their letters. Use [Noto Emoji](https://fonts.google.com/noto/specimen/Noto+Emoji), or draw the
  emoji as [an image](#images).

#### Variable fonts

A variable font has all looks in one file, from thin to black. Most fonts from Google Fonts are variable, and have names
such as `Inter[opsz,wght].ttf`.

`loadFont()` alone uses the default look of the font. **In many fonts, that is the thinnest one**, such as in
Montserrat, Noto Sans JP, Outfit, Public Sans and Raleway. To get another look, use `extractStaticFont()`:

```ts
import * as k from "kradat";

const regular = k.loadFont(k.extractStaticFont(variableFontFile, { wght: 400 }));
const bold = k.loadFont(k.extractStaticFont(variableFontFile, { wght: 700 }));

k.drawText(page, { text: "Total", x: 40, y: 40 }, { font: bold });
```

<img src="images/variable-fonts.png" width="840" alt="Texts in five weights, with five slants, and in four widths">

The properties that you can change are called axes. These are the most common ones:

| Axis   | What it changes      | Values                                                                     |
| ------ | -------------------- | -------------------------------------------------------------------------- |
| `wght` | How thick it is      | From 100 to 900, with 400 for regular and 700 for bold letters             |
| `wdth` | How wide it is       | In percent, such as 75 for narrow letters                                  |
| `slnt` | How far it leans     | In degrees. Below 0 is to the right, such as -10                           |
| `ital` | Whether it is italic | 1 for italic letters, 0 for others                                         |
| `opsz` | What size it is for  | The size of the text in points. Letters for small sizes are easier to read |

`extractFontAxes()` lists the axes of a font, with the smallest, the default and the largest value:

```ts
for (const { tag, name, min, default: usual, max } of k.extractFontAxes(variableFontFile)) {
  console.log(`${tag} (${name}): from ${min} to ${max}, usually ${usual}`);
}
```

- An axis that you leave out keeps its default value. If the font does not have an axis or a value, you get [an error
  during development](documents.md#errors-in-development-and-production). In production, the font gets the nearest value.
- Make each look once, and not again for every document. It takes 5 to 90 milliseconds for most fonts, and half a second
  for a font with all Japanese letters.
- TTF, OTF, TTC and WOFF files work. For a TTC file, the option `face` selects the font.

#### WOFF2 fonts

Most fonts on web pages are WOFF2 files. `decompressWoff2()` turns one into a TTF or OTF file:

```ts
const font = k.loadFont(k.decompressWoff2(woff2File));

k.drawText(page, { text: "Invoice", x: 40, y: 40 }, { font });
```

- Web fonts are often split into several files, such as one for Latin and one for Thai letters. Load the files that you
  need, and draw with all of them: `font: [latin, thai]`.
- `decompressWoff2()` adds about 65 KB to your app when compressed. Most of that is a dictionary that the format
  requires. If you can choose, use a font in another format.

### Languages

Kradat writes Latin, Greek, Cyrillic, Hebrew, Chinese, Japanese, Korean, Thai and Lao, if the font has the letters:

```ts
k.drawText(page, { text: "Xin chào, Привет, Γειά σου", x: 40, y: 120 }, { font });
```

<img src="images/languages.png" width="840" alt="Greetings in Vietnamese, Russian, Greek, Thai, Japanese, Korean and Chinese">

In Arabic, Khmer, Burmese and the scripts of India, letters change their shape and order. They need
[`@kradat/plugin-harfbuzz`](../packages/plugin-harfbuzz/README.md), and a font that has the letters:

```ts
import { harfbuzz } from "@kradat/plugin-harfbuzz";
import * as k from "kradat";

const pdf = k.createPdf({ plugins: [await harfbuzz()] });

k.drawText(k.addPage(pdf), { text: "नमस्ते, សួស្តី", x: 40, y: 40 }, { font });
```

<img src="images/more-languages.png" width="840" alt="Greetings in Arabic, Hebrew, Hindi, Bengali, Tamil, Khmer and Burmese">

Without the plugin, [these letters come out wrong](#letters-that-are-missing).

#### Right-to-left text

Arabic and Hebrew run from right to left, but numbers and words of other languages in them run from left to right.
Kradat puts everything in the correct order. With a `width`, right-to-left text starts on the right:

```ts
k.drawText(page, { text: "חשבונית INV-001 לתשלום", x: 40, y: 40 }, { width: 515, font });

// The text begins with a Latin letter, so set the direction
k.drawText(
  page,
  { text: "PDF הוא סוג של קובץ", x: 40, y: 80 },
  { width: 515, direction: "rtl", font },
);
```

Without a `direction`, the first letter of each paragraph decides. Without a `width`, `x` is the left edge of the text,
also for right-to-left text. To place the start of the text at `x`, use `align: "right"`.

If most of the document runs from right to left, call `updatePdf(pdf, { direction: "rtl" })`. Viewers then show two
pages side by side in that order, and Chrome copies the words in the right order.

### Letters that are missing

If Kradat cannot write a letter correctly, the result [depends on `NODE_ENV`](documents.md#errors-in-development-and-production):

|                           | `development` and `test`  | `production`, or not set                       |
| ------------------------- | ------------------------- | ---------------------------------------------- |
| No font has the letter    | The error `missing-glyph` | A box, and a warning in the console            |
| Its script needs a plugin | The error `unsupported`   | Separate letters, and a warning in the console |

With a standard font such as Helvetica, many viewers replace the box with the letter in one of their own fonts. That
helps with an unexpected name, but the result looks different in each viewer.

Separate letters are not joined, and some are in the wrong place. People can guess the words, but the text does not look
right.

To decide yourself, use `onError`. Kradat calls it before it draws any of the text, and the `text` of the error contains
the letters:

```ts
const pdf = k.createPdf({
  onError: error => {
    // An address with a missing letter is useless, so stop
    if (error.code === "missing-glyph") {
      throw error;
    }

    console.warn(error.message, error.text);
  },
});
```

### Paragraphs

With a `width`, lines break where readers expect it: between words, also in Thai and Lao, which have no spaces between
them, and after almost every character in Chinese and Japanese. `align` aligns the lines to the `left`, `right` or
`center`, or to both sides with `justify`.

<img src="images/align.png" width="840" alt="The same text with each value of align">

Text that does not fit into `height` comes back as `rest`, so you can continue a long text on the next page:

```ts try=page,font,longText
const place = { x: 40, y: 40 };
const options = { width: 200, height: 60, font };
let { rest } = k.drawText(page, { ...place, text: longText }, options);

while (rest) {
  ({ rest } = k.drawText(k.addPage(pdf), { ...place, text: rest }, options));
}
```

This loop always ends. If not even one line fits into `height`, nothing is drawn, because the next page may have more
space. If a line does not fit there either, Kradat draws one line, which goes beyond the `height`. That is [an error
during development](documents.md#errors-in-development-and-production), and a warning in production.

You can also control line breaks in the text itself: a line never breaks at `\u2060`, and can break at `\u200b`. For
Thai and Lao, Kradat finds the words with the dictionary of the platform, which lacks many loanwords and names. For
Thai, [`@kradat/plugin-thai-break`](../packages/plugin-thai-break/README.md) knows more of them.

### Measure text

To find out how much space a text needs before you draw it, use `layoutText()`:

```ts try=page
const layout = k.layoutText(pdf, "Paid", { fontSize: 30 });
const { width, height } = layout;

k.drawRectangle(page, { x: 40, y: 40, width, height }, { fill: "#fd0" });
k.drawText(page, { layout, x: 40, y: 40 });
```

`drawText()` accepts the `layout` in place of a `text`. The layout already has a size and a look, so pass options such
as `fontSize` and `width` to `layoutText()`.

### Style parts of a text

Pass a list as the `text`, with an object for each part that looks different:

```ts try=page
k.drawText(page, {
  text: ["Due in ", { text: "7 days", font: "Helvetica-Bold", color: "#c00" }],
  x: 40,
  y: 40,
});
```

A part can also have a [`link`](annotations.md#add-links). It is then blue and underlined.

## Shapes

```ts try=page
k.drawRectangle(page, { x: 40, y: 40, width: 100, height: 50 }, { radius: 8, fill: "#eee" });
k.drawEllipse(page, { x: 200, y: 65, radius: 25 }, { stroke: "#06c", strokeWidth: 2 });
k.drawLine(page, { from: { x: 40, y: 120 }, to: { x: 300, y: 120 } }, { dash: [4, 2] });
k.drawPath(page, "M 0 0 L 20 0 L 10 16 Z", { x: 40, y: 140, scale: 2, fill: "#c00" });
```

<img src="images/shapes.png" width="510" alt="A gray rectangle, a blue circle, a dashed line and a red triangle">

`fill` is the color of the area, and `stroke` is the color of the line around it. Everything that you draw, except
[tables](#tables), can have an `opacity` and a `blend` mode such as `"Multiply"`. Everything except lines and tables can also
`rotate`. A color is `#rgb`, `#rrggbb`, `{ gray }`, `{ rgb }`, or `{ cmyk }` for printing.

### Gradients

Areas, lines and text can have a gradient of two or more colors:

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

- `linear` runs from top to bottom, or in the direction of the `angle`. As in CSS, 0 is up and 90 is to the right.
- `radial` runs from the center to the sides, or to the corners with `to: "corners"`, like `radial-gradient()` in CSS.
  To start somewhere else, use `focus: { x, y }`, with values from -1 for the left or the top to 1 for the right or the
  bottom.
- The colors are spread evenly. To place a color yourself, use `{ color, at }`, where `at` goes from 0 to 1.
- To fade a color out, use `{ color, opacity }`, where 0 is invisible and 1 is solid. The opacity changes gradually up
  to the next color.

This makes a picture darker at the bottom, so that white text is easy to read there:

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

In a text, the gradient covers all lines together. If only a part of the text has the gradient, it covers that part.

You can combine CMYK colors with white, gray and black in one gradient. With other colors, there is a warning, because
Kradat converts them to CMYK, and they can look different from the same color elsewhere.

### Patterns

You can also fill an area with a small drawing that repeats:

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

`pattern` draws one tile, with that `width` and `height`. The first tile starts in the top left corner of the area. `x`
and `y` move it.

## Images

```ts try=page,logo
k.drawImage(page, { image: logo, x: 40, y: 40 }, { width: 120 });
k.drawImage(page, { image: logo, x: 40, y: 200 }, { width: 100, height: 100, fit: "cover" });
```

`image` takes the bytes of a JPEG or PNG file. For [WebP images](#webp-images), there is a plugin. With only a `width` or
a `height`, the image keeps its proportions. With both, `fit` decides how the image fits into them: `contain`, which is the
default, `cover` or `stretch`.

<img src="images/fit.png" width="630" alt="The same image with each value of fit">

To draw the same image several times, load it once with `loadImage()`, and draw the result.

Without a size, each pixel is one point, so an image with a width of 595 pixels is as wide as an A4 page. For a scan,
`dpi` is the number of pixels per inch of paper, if the file contains it:

```ts
const scan = k.loadImage(readFileSync("scan.jpg"));

k.drawImage(page, { image: scan, x: 0, y: 0 }, { width: k.inch(scan.width / (scan.dpi ?? 300)) });
```

`drawImage()` does not use this value by itself, because many programs write 72 into every file.

### WebP images

To draw WebP images, install the plugin [`@kradat/plugin-webp`](../packages/plugin-webp/README.md):

```ts
import { webp } from "@kradat/plugin-webp";
import * as k from "kradat";

const pdf = k.createPdf({ plugins: [await webp()] });

k.drawImage(k.addPage(pdf), { image: webpFile, x: 40, y: 40 }, { width: 200 });
```

PDF files cannot contain WebP images, so the plugin converts them. Lossy images, such as most photos, become JPEG files with a
quality of 80. Lossless images keep every pixel exactly, and transparency always stays as it is.

To change the quality of photos, use `webp({ quality: 90 })`. With `webp({ lossless: true })`, photos keep every pixel too, but
they take 7 to 10 times as much space as the WebP file. The plugin has [a table of qualities and
sizes](../packages/plugin-webp/README.md#quality-and-file-size).

### Other formats

Kradat cannot draw AVIF or HEIC files, because PDF files do not support these formats. In a browser, you can use a canvas
to convert any image that the browser can show into a PNG file:

```ts
// The file that somebody chose, or a Blob
const bitmap = await createImageBitmap(avifFile);
const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);

canvas.getContext("2d")?.drawImage(bitmap, 0, 0);

const png = await canvas.convertToBlob({ type: "image/png" });

k.drawImage(page, { image: await png.arrayBuffer(), x: 40, y: 40 }, { width: 120 });
```

For photos, `{ type: "image/jpeg", quality: 0.9 }` makes much smaller files, but they cannot be transparent. In Bun and
Node.js, use a package such as [sharp](https://sharp.pixelplumbing.com): `await sharp(avifFile).png().toBuffer()`.

## SVG files

`drawSvg()` draws an SVG file as shapes and text, and not as a picture made of pixels. Logos, icons and charts stay
sharp at every size, and people can select and search the text in them:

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

`svg` can also be the bytes of a file. Without a `width` or a `height`, the drawing has the size that the file defines,
where 96 pixels are an inch. `drawSvg()` returns the box that the drawing takes on the page, before any `rotate`.

- **To draw a file several times**, load it once with `loadSvg(file)`, and draw the result. For a drawing on every page,
  such as a letterhead, use [a stamp](#watermarks-logos-and-other-stamps). The document then stores the drawing only
  once.
- **Screen readers** need alternative text. In [documents with tags](accessibility.md#alternative-text-for-pictures), add an `alt`, such as
  `alt: "Water works of Chiang Mai"`, because they do not read the text inside the drawing. For a decorative drawing,
  use `alt: ""`.
- **Icons** often have no color of their own. `color: "#06c"` sets the color for `currentColor`.
- **A drawing for light and dark screens** gets the light colors, because paper is light. Style rules for `@media print`
  apply too, as if a browser printed the file. Rules for `@media screen` do not.
- **Fonts** are not part of an SVG file. Pass the fonts that it uses by their names:
  `fonts: { Inter: regular, "Inter bold": bold }`. All other text uses `font`, or Helvetica, Times or Courier by
  default, which only have Latin letters.

`drawSvg()` supports shapes, gradients, patterns, clips, masks, markers, `<use>` and symbols, style sheets with
variables, blending, the background color of the file, lines that keep their width in a scaled drawing (`vector-effect`), and
text, also along a path or from top to bottom. It draws embedded PNG, JPEG and SVG images.

Colors can also be written with the newer functions of CSS, such as `oklch()`, `lab()` and `color(display-p3 …)`. If a color is
too bright for normal screens, Kradat uses the color that these screens show instead.

`drawSvg()` leaves out:

- Filters, such as shadows and blur. The shape itself is drawn without the filter.
- Images that are not embedded in the file. Kradat never loads anything from the web, so SVG files from people that you do
  not know are safe to draw.
- Embedded images in other formats. For WebP, use [the plugin](#webp-images).
- HTML in the file (`foreignObject`), animations and scripts.
- Letters with several colors, such as emoji.
- Newer parts of CSS: mixed colors with `color-mix()`, formulas such as `calc()`, `clip-path` with a shape such as
  `circle()`, `rotate`, `scale` and `translate` as properties, and the position or the size of a shape in a style sheet.
- Lines above text (`overline`), and an image or a gradient as the background of the file.
- Style rules with selectors or conditions that Kradat does not support, such as `:nth-of-type()` and
  `@media (min-width: 600px)`.

If a file has such parts, there is a warning that names them. The warning goes to the console, or to `onWarning` with
the code `unsupported`. It is not an error, because Kradat draws everything else as usual. There is no warning for
animations, scripts, and rules that only matter on a screen, such as `:hover`.

Files with the ending `.svgz` are compressed. Unpack them first, for example with `gunzipSync()` from `node:zlib`.

## Watermarks, logos and other stamps

A stamp is a drawing that you can use many times. The file stores it only once:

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

`drawPage(page, { page: other, x, y }, { width })` draws a whole page in the same way, also from another document. It
leaves out form fields, comments and links, with a warning, because these are not part of the page content. To include
what people see of them, call `flattenPdf()` first.

## Groups and layers

```ts try=page
const draft = k.addLayer(pdf, "Draft", { print: false });

k.drawGroup(page, { x: 100, y: 100, rotate: 45, layer: draft }, group => {
  k.drawRectangle(group, { x: 0, y: 0, width: 50, height: 50 });
  k.drawText(group, { text: "Turned together", x: 0, y: 60 });
});
```

Links in a text move with the group. Comments, form fields and `addLink()` belong to the page, so their positions are
measured from the corner of the page.

Groups can also have an `opacity`, a `scale`, and a `clip` that cuts off everything outside of it. With `isolate: true`,
a `blend` mode inside the group only mixes with the rest of the group, and not with what is behind the group.

A `mask` hides parts of a group gradually. The group is visible where the mask is white, hidden where the mask is black
or empty, and partly transparent where the mask is gray:

```ts try=page,logo
const box = { x: 40, y: 40, width: 200, height: 120 };

k.drawGroup(
  page,
  { mask: mask => k.drawRectangle(mask, box, { fill: { linear: ["#fff", "#000"] } }) },
  group => k.drawImage(group, { image: logo, x: 40, y: 40 }, { width: 200, height: 120 }),
);
```

### Remove hidden layers

A hidden layer is still in the file, and everyone can show it again. `flattenLayers()` removes hidden layers, and turns
the visible ones into normal page content:

```ts
import * as k from "kradat";

const prices = k.getLayer(pdf, "Prices");

if (prices) {
  k.updateLayer(prices, { visible: false });
}

k.flattenLayers(pdf);
```

This permanently removes the text, pictures, comments, form fields and tags in hidden layers.

- **Only some layers:** `flattenLayers(pdf, { layers: [prices] })` keeps all other layers, so people can still show and
  hide them.
- **For printing:** by default, a layer stays if it is `visible`. With `{ as: "print" }`, a layer stays if it is
  printed.

Nothing that was hidden stays in the file, except that a font can still contain letters that no text uses anymore.

`savePdf()` has to write a new file after that, so `pdf.canSaveIncrementally` is `false`, and earlier signatures are
lost. Programs such as Illustrator can also store a copy of their original in the file, with all layers. Kradat removes
that copy too, so these programs then open the file like any other PDF.

## Tables

`drawTable()` draws rows of text and numbers. Each column is as wide as its content needs, within the `width` of the
table, unless you set a `width` for the column. Without a `width` for the table, the table can extend to the right side
of the page:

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

A cell is one of these:

- A text, as for `drawText()`
- A number. It appears as JavaScript writes it. For `"1,234.50"`, use `Intl.NumberFormat`
- An object with a `text` and the settings of this cell: `align`, `verticalAlign`, `fill`, `minHeight`, a `link`, and
  the options for the look of text
- `null` or `undefined` for an empty cell. You can leave out empty cells at the end of a row

`columns`, `headStyle` and `footStyle` take the same settings, for all cells of a column, of the head and of the foot.

`stripe` is a color for every other row, and `padding` is the space around the content of a cell. With
`direction: "rtl"`, the first column is on the right.

### Lines and totals

`lines` sets which lines the table has:

- `"grid"`: around all cells
- `"rows"`: only between the rows
- `"head"`: only below the head
- `false`: none

`stroke` and `strokeWidth` set the look of the lines. A cell, a column, the head and the foot can also change the line
on each side, with `true`, `false`, or a look of its own:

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

Cells next to each other share the line between them. If both cells set this line, the wider one is drawn.

Like the `head`, the `foot` is a list of rows, and is bold unless you set a font.

### Cells over several columns and rows

`colSpan` is the number of columns that a cell covers, and `rowSpan` is the number of rows. As in HTML, leave out the
cells that are covered. The `head` is also a list of rows, so it can have groups of columns:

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

With `draw`, a cell can contain everything that you can draw on a page. Positions are measured from the corner of the
cell, and `width` is the space inside it. The row becomes as high as the drawing:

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

Kradat calls `draw` more than once, because it needs the height of the row before it draws the table. So the function
should only draw, and change nothing else.

### Tables over several pages

Rows that do not fit into `height` come back as `rest`, as with long texts. On the next page, the columns keep their
widths, and the head is repeated:

```ts try=page,manyRows
const place = { x: 40, y: 40 };
const options = { width: 515, height: 700, head: [["Item", "Count", "Amount"]] };
let { rest } = k.drawTable(page, { ...place, rows: manyRows }, options);

while (rest) {
  ({ rest } = k.drawTable(k.addPage(pdf), { ...place, rows: rest }, options));
}
```

The `foot` appears once, below the last row. If it does not fit there, the last row moves to the next page with it, so
that a total never stands alone. The only exception is a page with just one row, or with rows that all share a cell. With
`repeatFoot: true`, the foot appears at the end of each page.

A row that does not fit moves to the next page as a whole, together with all rows that share a cell with it. Only rows
that are too high for any page are split. With `splitRows: true`, Kradat splits rows wherever the page ends, which
leaves no empty space.

`drawTable()` also returns the `height` of the table, and the positions of its `rows` and `columns`, so that you can
draw something next to them.

In TypeScript, a variable with options or rows needs a type if it contains fixed words or colors:
`const options: DrawTableOptions = { … }` and `const rows: TableRow[] = [ … ]`.

## Example: an invoice with a table

This is a complete program for Bun and Node.js. It only needs a `logo.png`:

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

// If the items do not fit on one page, continue with `table.rest` as above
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
    lines: "rows", // Aligns the text with the text above the table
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
