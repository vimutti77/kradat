# Roadmap

This page lists what Kradat can already do, what comes next, and ideas that are not decided.

## Done

- [x] Files and their objects: reading, repair, encryption, writing, incremental saves
- [x] Fonts: TrueType, OpenType, WOFF2, variable fonts and the 14 standard fonts, with subsets, combining marks and
      ligatures
- [x] Documents: pages, page numbers, merging, metadata, bookmarks, attachments, layers
- [x] Drawing: text, tables, shapes, images, stamps, pages
- [x] SVG files
- [x] Layers, also to remove hidden layers permanently
- [x] Text extraction and search
- [x] Image extraction, also from scans
- [x] Redaction: remove the content of an area permanently, such as names and numbers
- [x] Better line breaks in Thai: `@kradat/plugin-thai-break`
- [x] Annotations: links, highlights, notes and replies, text boxes, stamps, lines and shapes, attached files
- [x] Forms: read, fill, create, flatten and merge fields, show one field in several places, and add buttons that send,
      reset or print a form
- [x] Digital signatures, with timestamps
- [x] Checking signatures: who signed, if somebody trusted confirms the certificate, and if the document was changed after
      that
- [x] Long-term signatures: ask if a certificate was revoked, and keep in the file what others need to check that later
- [x] Text from right to left, and Arabic, Khmer and the scripts of India: `@kradat/plugin-harfbuzz`
- [x] [PDF/A](pdf-a.md), the standard for documents that are kept for years. Also for invoices with attached data that
      computers can read, such as Factur-X and the e-Tax invoice of Thailand
- [x] [Tags](accessibility.md), so that screen readers can read what Kradat draws, and PDF/UA, the standard for
      accessibility. Kradat keeps the tags when you copy or merge pages
- [x] Release: the packages are on npm, and tested in Bun, Node.js and browsers
- [x] Examples that you can change and run on the [web site](https://vimutti77.github.io/kradat/), without installing
      anything

## Next

Nothing is decided. The ideas are below.

## Ideas

Not decided yet:

- **Images:** convert CMYK colors to RGB exactly, with the color profile of the image
- **Images:** draw WebP files. Until then, you need a plugin for them
- **Images:** make the images in a document smaller, for files that are too large to send
- **Forms:** calculate a total from other fields. Until then, you have to fill in the total as well
- **Documents:** set which page viewers show first, and its zoom
- **Documents:** open files that are protected with a certificate instead of a password
- **PDF/A:** colors in CMYK, with the color profile of a printer
- **Speed:** faster hashes and encryption in browsers, where Kradat uses its own code. In Chrome, noble needs 6.4 ms to
  decrypt 1 MB, and Kradat needs 7.7 ms. MD5 takes 2.1 ms instead of 1.2 ms, and SHA-256 of a few bytes takes four times
  as long
- **Web pages:** show the pages of a document, with `@kradat/render`. Until then, there is
  [an example with PDF.js](documents.md#show-it-on-a-web-page)
- **Web pages:** do common work in a Web Worker, such as merging files and filling in forms, with `@kradat/worker`
