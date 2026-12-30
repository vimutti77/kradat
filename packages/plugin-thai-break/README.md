# @kradat/plugin-thai-break

Better line breaks in Thai text for [Kradat](../../README.md), with the dictionary of
[thai-break](https://github.com/kamthorn/thai-break).

Without this package, Kradat finds Thai words with the dictionary of the platform. That dictionary lacks many loanwords,
so a line can break in the middle of ครัวซองต์ or โลจิสติกส์. This package knows more of them, and you can add your own
words. It makes an app about 260 KB larger, or 145 KB compressed.

```sh
npm install kradat @kradat/plugin-thai-break
```

```ts
import { thaiBreak } from "@kradat/plugin-thai-break";
import * as k from "kradat";

const pdf = k.createPdf({
  // Names that are in no dictionary, but should stay on one line
  plugins: [thaiBreak({ words: ["บางน้ำเปรี้ยว", "รัตนกาญจนาพร"] })],
});

k.drawText(
  k.addPage(pdf),
  { text: "สั่งครัวซองต์ไปส่งที่อำเภอบางน้ำเปรี้ยว", x: 40, y: 40 },
  { width: 120, font: k.loadFont(fontFile) },
);
```

`loadPdf()` also has the option `plugins`, for text that you add to an existing file or fill into its form.

## License

[Apache-2.0](../../LICENSE.md). See [NOTICE](NOTICE) for the word list.
