# @kradat/plugin-harfbuzz

Arabic, Khmer, Burmese, the scripts of India and many others for [Kradat](../../README.md), written by the rules
of [HarfBuzz](https://harfbuzz.github.io).

In these writing systems, letters are joined, stand on top of each other, or are drawn in another order than they
are spoken. Kradat writes others without this package, such as Latin, Hebrew, Chinese, Japanese, Korean and Thai.

```sh
npm install kradat @kradat/plugin-harfbuzz
```

```ts
import { harfbuzz } from "@kradat/plugin-harfbuzz";
import { addPage, createPdf, drawText, loadFont } from "kradat";

const pdf = createPdf({ plugins: [await harfbuzz()] });
const font = loadFont(fontFile);

drawText(addPage(pdf), { text: "مرحبا بالعالم", x: 40, y: 40 }, { width: 515, font });
```

<img src="../../docs/images/more-languages.png" width="840" alt="Greetings in Arabic, Hebrew, Hindi, Bengali, Tamil, Khmer and Burmese">

- The font has to have the letters. [Noto](https://fonts.google.com/noto) has free ones for almost every language.
- `loadPdf()` takes `plugins` as well, for text that you add to a file or fill into its form.
- HarfBuzz is a part of this package, so there is no other file to load. It is WebAssembly, and makes an app about
  240 KB larger, or 180 KB when it is compressed.
- A web page with a Content Security Policy has to allow it with `script-src 'wasm-unsafe-eval'`.

See [Languages](https://vimutti77.github.io/kradat/guides/drawing.html#languages) for text from right to left.

## License

[Apache-2.0](../../LICENSE.md). See [NOTICE](NOTICE) for the licenses of HarfBuzz.
