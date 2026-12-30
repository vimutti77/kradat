# @kradat/variable-fonts

Bold, narrow and other looks of variable fonts for [Kradat](../../README.md), in Bun, Node.js and browsers. Most fonts of
Google Fonts are such a font: one file with all looks, and a name such as `Inter[opsz,wght].ttf`.

```sh
npm install kradat @kradat/variable-fonts
```

```ts
import { createStaticFont } from "@kradat/variable-fonts";
import { addPage, createPdf, drawText, loadFont } from "kradat";

const pdf = createPdf();
const regular = loadFont(createStaticFont(variableFontFile, { wght: 400 }));
const bold = loadFont(createStaticFont(variableFontFile, { wght: 700 }));

drawText(
  addPage(pdf),
  { text: [{ text: "Total: ", font: bold }, "120.00"], x: 40, y: 40 },
  { font: regular },
);
```

`createStaticFont()` makes a TTF or OTF file that has only this look. It takes TTF, OTF, TTC and WOFF files. For a TTC file,
the option `face` says which font of it to use.

## What can be changed

`readAxes()` lists it, with the smallest, the usual and the largest value:

```ts
import { readAxes } from "@kradat/variable-fonts";

for (const { tag, name, min, default: usual, max } of readAxes(variableFontFile)) {
  console.log(`${tag} (${name}): from ${min} to ${max}, usually ${usual}`);
}
```

These are the most common axes. Fonts can have others:

| Axis   | What it changes     | Values                                                                     |
| ------ | ------------------- | -------------------------------------------------------------------------- |
| `wght` | How thick it is     | From 100 to 900, with 400 for regular and 700 for bold letters             |
| `wdth` | How wide it is      | In percent, such as 75 for narrow letters                                  |
| `slnt` | How far it leans    | In degrees. Below 0 is to the right, such as -10                           |
| `ital` | If it is italic     | 1 for italic letters, 0 for others                                         |
| `opsz` | What size it is for | The size of the text in points. Letters for small sizes are easier to read |

- Axes that you leave out have their usual value. That is not always the regular look: some fonts begin with the
  thinnest. If a text is too thin, say `wght: 400`.
- An axis or a value that the font does not have is an error if `NODE_ENV` is `development` or `test`. Otherwise, there is
  a warning in the console, and the font has the nearest value.
- Make each look once, and not for every document: it takes 5 to 90 milliseconds for most fonts, and half a second for
  one with all letters of Japanese.
- Documents get only the letters that they use, as with every font.

## License

[Apache-2.0](../../LICENSE.md)
