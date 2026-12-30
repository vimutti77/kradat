# @kradat/woff2

Fonts in the format WOFF2 for [Kradat](../../README.md), in Bun, Node.js and browsers. Most fonts of web pages are in
this format.

```sh
npm install kradat @kradat/woff2
```

```ts
import { readWoff2 } from "@kradat/woff2";
import { addPage, createPdf, drawText, loadFont } from "kradat";

const pdf = createPdf();
const font = loadFont(readWoff2(woff2File));

drawText(addPage(pdf), { text: "Invoice", x: 40, y: 40 }, { font });
```

- `readWoff2()` takes the bytes of the file, and gives those of a TTF or OTF file. If there are several fonts in it,
  that is a TTC file, and the option `face` of `loadFont()` says which one to use.
- Fonts for web pages are often divided into many files, such as one for Latin and one for Thai letters. Load those
  that you need, and draw with all of them: `font: [latin, thai]`.
- It makes an app about 95 KB larger, or 65 KB when it is compressed. Most of that is a list of words that every
  program for this format needs. TTF, OTF and WOFF files work without this package, so take them if you can choose.

## License

[Apache-2.0](../../LICENSE.md). See [NOTICE](NOTICE) for the list of words.
