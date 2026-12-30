# @kradat/plugin-harfbuzz

Adds Arabic, Khmer, Burmese, the scripts of India and many others to [Kradat](../../README.md), with the text shaping of
[HarfBuzz](https://harfbuzz.github.io).

In these writing systems, letters are joined, stand on top of each other, or are drawn in another order than they are
spoken. You do not need this package for Latin, Hebrew, Chinese, Japanese, Korean, Thai and other scripts without such
rules.

```sh
npm install kradat @kradat/plugin-harfbuzz
```

```ts
import { harfbuzz } from "@kradat/plugin-harfbuzz";
import * as k from "kradat";

const pdf = k.createPdf({ plugins: [await harfbuzz()] });
const font = k.loadFont(fontFile);

k.drawText(k.addPage(pdf), { text: "مرحبا بالعالم", x: 40, y: 40 }, { width: 515, font });
```

<img src="../../docs/images/more-languages.png" width="840" alt="Greetings in Arabic, Hebrew, Hindi, Bengali, Tamil, Khmer and Burmese">

- The font has to contain the letters. [Noto](https://fonts.google.com/noto) has free fonts for almost every language.
- `loadPdf()` also has the option `plugins`, for text that you add to an existing file or fill into its form.
- HarfBuzz is included as WebAssembly, so there is no other file to load. It makes an app about 240 KB larger, or 180 KB
  compressed.
- If your web page has a Content Security Policy, allow WebAssembly with `script-src 'wasm-unsafe-eval'`.

See [Languages](https://vimutti77.github.io/kradat/guides/drawing.html#languages) for text from right to left.

## License

[Apache-2.0](../../LICENSE.md). See [NOTICE](NOTICE) for the licenses of HarfBuzz.
