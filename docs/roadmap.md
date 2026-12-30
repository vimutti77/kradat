# Roadmap

What is done and what comes next, in this order.

## Done

- [x] Objects and files: reading, repair, encryption, writing, incremental updates
- [x] Fonts: TrueType, OpenType, the 14 standard fonts, subsets, marks and joined letters. Variable fonts with a package
- [x] Documents: pages and their numbers, merging, information, bookmarks, attachments, layers
- [x] Drawing: text, tables, shapes, images, stamps, pages
- [x] SVG files: `@kradat/svg`
- [x] Layers, also to remove the hidden ones for good
- [x] Reading and finding text
- [x] Getting images out of documents, also scans
- [x] Taking what is in an area out of a page, so that nobody can find it anymore, such as names and numbers
- [x] Better line endings in Thai: `@kradat/plugin-thai-break`
- [x] Annotations: links, highlights, notes and answers to them, text boxes, stamps, lines and shapes, files
- [x] Forms: read, fill, create, flatten and merge fields, one field at several places, and buttons that send, empty or
      print a form
- [x] Signatures: `@kradat/sign`, with timestamps
- [x] Checking signatures: who signed, if somebody trusted vouches for them, and if the document was changed after that
- [x] Signatures for years: ask if a certificate was revoked, and keep what others need to check that later
- [x] Text from right to left, and Arabic, Khmer and the scripts of India: `@kradat/plugin-harfbuzz`
- [x] [PDF/A](pdf-a.md), the standard for documents that are kept for years. Also with an invoice for computers
      attached, such as Factur-X and the e-Tax invoice of Thailand: `@kradat/standards`
- [x] [Tags](accessibility.md), so that screen readers can read what Kradat draws, and PDF/UA, the standard for that.
      Pages take them along when they are copied and merged
- [x] Release: the packages are on npm, and tested in Bun, Node.js and browsers
- [x] Examples that people can change and run on the [web site](https://vimutti77.github.io/kradat/), without installing
      anything

## Next

Nothing is decided. The ideas are below.

## Ideas

Not decided yet:

- Images: the exact colors when those for printing become those of screens, with their color profile
- Images: draw WebP files. Until then, that takes a plugin
- Images: make those in a document smaller, for files that are too large to send
- Forms: add up the fields that a total is made of. Until then, you have to fill in the total as well
- Documents: say which page viewers show first, and how large
- Documents: open files that are protected with a certificate, and not with a password
- PDF/A: colors in CMYK, with a profile of the printer
- Speed: hashes and encryption in browsers, which run our own code. In Chrome, noble needs 6.4 ms to decrypt 1 MB, and
  we need 7.7. MD5 takes 2.1 ms instead of 1.2, and SHA-256 of a few bytes four times as long
- Web pages: show the pages of a document: `@kradat/render`. Until then, there is
  [an example with PDF.js](documents.md#show-it-on-a-web-page)
- Web pages: common work in a Web Worker, such as merging files and filling in forms: `@kradat/worker`
