# @kradat/plugin-thai-break

Better line endings in Thai for [Kradat](../../README.md), with the dictionary of
[thai-break](https://github.com/kamthorn/thai-break).

Kradat finds the words of Thai without this package, with the dictionary of the platform. That one
lacks many loanwords: a line can end in the middle of ครัวซองต์ or โลจิสติกส์. This package knows more of
them, and you can add your own. It makes an app about 260 KB larger, or 145 KB when it is compressed.

```sh
npm install kradat @kradat/plugin-thai-break
```

```ts
import { thaiBreak } from "@kradat/plugin-thai-break";
import { addPage, createPdf, drawText, loadFont } from "kradat";

const pdf = createPdf({
  // Names that should stay on one line are in no dictionary
  plugins: [thaiBreak({ words: ["บางน้ำเปรี้ยว", "รัตนกาญจนาพร"] })],
});

drawText(
  addPage(pdf),
  { text: "สั่งครัวซองต์ไปส่งที่อำเภอบางน้ำเปรี้ยว", x: 40, y: 40 },
  { width: 120, font: loadFont(fontFile) },
);
```

`loadPdf()` takes `plugins` as well, for text that you add to a file or fill into its form.

## License

[Apache-2.0](../../LICENSE.md). See [NOTICE](NOTICE) for the word list.
