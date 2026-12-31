# @kradat/plugin-webp

Draws WebP images with [Kradat](../../README.md), in browsers, Node.js and Bun.

PDF files cannot contain WebP images. This package decodes them, and converts photos into JPEG files, which are much smaller in
a PDF than pixels.

```sh
npm install kradat @kradat/plugin-webp
```

```ts
import { webp } from "@kradat/plugin-webp";
import * as k from "kradat";

const pdf = k.createPdf({ plugins: [await webp()] });

k.drawImage(k.addPage(pdf), { image: webpFile, x: 40, y: 40 }, { width: 200 });
```

`loadPdf()` also has the option `plugins`, for images that you add to an existing file.

## Quality and file size

- **Lossy WebP images**, such as most photos, become JPEG files. This loses a little quality. The option `quality` is a
  number from 1 to 100, as in most programs for images.
- **Lossless WebP images**, such as most logos and screenshots, keep every pixel exactly.
- **Transparency** always stays exactly as it is in the WebP file.

To keep every pixel of photos as well, use `await webp({ lossless: true })`. This is how much space photos take in the PDF:

| Options              | Size, compared with the WebP file | Quality                                     |
| -------------------- | --------------------------------- | ------------------------------------------- |
| None, `quality: 80`  | 1 to 1.4 times                    | You can see differences when you zoom in    |
| `{ quality: 90 }`    | 1.6 to 2.1 times                  | Differences are hard to see                 |
| `{ quality: 100 }`   | 3.6 to 5.3 times                  | Nearly the same, only colors are rounded    |
| `{ lossless: true }` | 7 to 10 times                     | Every pixel is the same as in the WebP file |

Measured with the photos in [Google's gallery](https://developers.google.com/speed/webp/gallery1) and a page of A4 size.

## Good to know

- **Color profiles and rotation:** Kradat uses the ICC color profile and the Exif orientation of the file.
- **Animated images:** the plugin draws the first frame.
- **The same image several times:** pass the same `Uint8Array` each time, and the document contains the image only once.
  `loadImage()` cannot load WebP files, because it does not know the plugins of the document.
- **Damaged files:** if the end of a file is missing, Kradat draws the part that is there, as it does with PNG files.
- **Code size:** the decoder is included as WebAssembly, so there is no other file to load. It makes an app about 20 KB
  larger, or 14 KB compressed.
- **Content Security Policy (CSP):** if your web page has one, allow WebAssembly with `script-src 'wasm-unsafe-eval'`.

## License

[Apache-2.0](../../LICENSE.md). The decoder and the JPEG encoder are our own, written from
[RFC 6386](https://www.rfc-editor.org/rfc/rfc6386), [RFC 9649](https://www.rfc-editor.org/rfc/rfc9649) and
[ITU-T T.81](https://www.w3.org/Graphics/JPEG/itu-t81.pdf).
