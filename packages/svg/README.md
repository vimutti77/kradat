# @kradat/svg

Draws SVG files with [Kradat](../../README.md), in Bun, Node.js and browsers. Logos, icons and charts stay sharp at
every size, and people can select and find the texts in them.

```sh
npm install kradat @kradat/svg
```

```ts
import { drawSvg } from "@kradat/svg";
import { addPage, createPdf } from "kradat";

const pdf = createPdf();
const page = addPage(pdf);

drawSvg(page, { svg: svgFile, x: 40, y: 40 }, { width: 200 });
```

The file can be its bytes or the text in it. Without a `width` or a `height`, the drawing is as large as the file says,
where 96 pixels are an inch. The function gives the box that it takes on the page.

- **Often the same file?** Read it once with `loadSvg(file)`, and draw the result. On every page, such as a
  letterhead, draw it on [a stamp](../../docs/drawing.md#watermarks-logos-and-other-stamps), and the document has it
  only once.
- **Screen readers** need words for a picture. In [documents with tags](../../docs/accessibility.md#pictures), give it
  an `alt`, such as `alt: "Water works of Chiang Mai"`. They do not read the texts in it.
  If it is only decoration, write `alt: ""`.
- **Icons** often have no color of their own: `color: "#06c"` says what `currentColor` is.
- **Fonts** are not in the file. Give those that it asks for, by their names:
  `fonts: { Inter: regular, "Inter bold": bold }`. All other texts are written with `font`. Without that, they are in
  Helvetica, Times or Courier, which have only Latin letters.

## What it draws

Shapes, gradients, patterns, clips, masks, marks on lines, copies and symbols, style sheets with variables, blending,
and texts, also along a line or from the top to the bottom. Pictures are drawn if they are in the file itself, as a
PNG, JPEG or SVG.

What it leaves out:

- Filters, such as shadows and blur. What they are for is drawn without them.
- Pictures with an address, and those in other formats, such as WebP. Nothing is loaded from anywhere, so files of
  people that you do not know are safe to draw.
- HTML in the file (`foreignObject`), animations and scripts.
- Letters with several colors, such as emoji.

If a file has filters, HTML, or pictures and copies that would have to be loaded, there is a warning in the console that
names them. It is no error, because the rest is drawn as usual. With `onWarning`, you get it instead of the console, with
the code `unsupported`.

Files that end with `.svgz` have to be unpacked first, such as with `gunzipSync()` of `node:zlib`.

It makes an app about 54 KB larger, or 21 KB when it is compressed.

## License

[Apache-2.0](../../LICENSE.md)
