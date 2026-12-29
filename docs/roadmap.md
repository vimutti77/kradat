# Roadmap

What is done and what comes next, in this order.

## Done

- [x] Objects and files: reading, repair, encryption, writing, incremental updates
- [x] Fonts: TrueType, OpenType, the 14 standard fonts, subsets, marks and joined letters
- [x] Documents: pages and their numbers, merging, information, bookmarks, attachments, layers
- [x] Drawing: text, shapes, images, stamps, pages
- [x] Reading and finding text
- [x] Better line endings in Thai: `@kradat/plugin-thai-break`
- [x] Annotations: links, highlights, notes, text boxes and stamps
- [x] Forms: read, fill, create, flatten and merge fields, and buttons that send, empty or print a form
- [x] Signatures: `@kradat/sign`, with timestamps
- [x] Checking signatures: who signed, and if the document was changed after that
- [x] Text from right to left, and Arabic, Khmer and the scripts of India: `@kradat/plugin-harfbuzz`
- [x] [PDF/A](pdf-a.md), the standard for documents that are kept for years. Also with an invoice for computers
      attached, such as Factur-X and the e-Tax invoice of Thailand: `@kradat/standards`
- [x] [Tags](accessibility.md), so that screen readers can read what Kradat draws
- [x] Release: the packages are on npm, and tested in Bun, Node.js and browsers

## Next

Nothing is decided. The ideas are below.

## Ideas

Not decided yet:

- Signatures: check if a certificate can be trusted, or was revoked
- Images: read those with JBIG2, which scanners make. JPEG 2000 as files that all programs open. Maybe with plugins
- Images: the exact colors when those for printing become those of screens, with their color profile. The color of
  stencils, which are black now. Images in patterns
- Drawing: tables. SVG files with a plugin. Gradients with colors that can be seen through more and more
- Tags: take them along when pages are copied and merged. Say in the file that it follows PDF/UA. Footnotes and
  tables of contents
- PDF/A: colors in CMYK, with a profile of the printer. Level "a", after the tags
- Fonts: instances of variable fonts. WOFF2 with a plugin
- Annotations: add drawn lines, shapes and attached files. Read the answers to comments
- Layers: remove the hidden ones for good
- Speed: hashes and encryption in browsers, which run our own code. In Chrome, noble needs 6.4 ms to decrypt 1 MB, and
  we need 7.7. MD5 takes 2.1 ms instead of 1.2, and SHA-256 of a few bytes four times as long
- Web pages: show the pages of a document: `@kradat/render`. Until then, there is
  [an example with PDF.js](documents.md#show-it-on-a-web-page)
- Web pages: common work in a Web Worker, such as merging files and filling in forms: `@kradat/worker`
