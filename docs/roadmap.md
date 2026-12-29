# Roadmap

What is done and what comes next, in this order.

## Done

- [x] Objects and files: reading, repair, encryption, writing, incremental updates
- [x] Fonts: TrueType, OpenType, the 14 standard fonts, subsets, marks and joined letters
- [x] Documents: pages, merging, information, bookmarks, attachments, layers
- [x] Drawing: text, shapes, images, stamps, pages
- [x] Layers, also to remove the hidden ones for good
- [x] Reading and finding text
- [x] Taking what is in an area out of a page, so that nobody can find it anymore, such as names and numbers
- [x] Better line endings in Thai: `@kradat/plugin-thai-break`
- [x] Annotations: links, highlights, notes, text boxes and stamps
- [x] Forms: read, fill, create, flatten and merge fields
- [x] Signatures: `@kradat/sign`, with timestamps
- [x] Checking signatures: who signed, and if the document was changed after that
- [x] Text from right to left, and Arabic, Khmer and the scripts of India: `@kradat/plugin-harfbuzz`
- [x] Release: the packages are on npm, and tested in Bun, Node.js and browsers

## Next

1. [ ] PDF/A, the standard for documents that are kept for years. Also with an invoice for computers
       attached, such as Factur-X and the e-Tax invoice of Thailand
2. [x] Tags, so that screen readers can read what Kradat draws

## Ideas

Not decided yet:

- Signatures: check if a certificate can be trusted, or was revoked
- Images: read those with JBIG2, and JPEG 2000 for all programs, with plugins
- Drawing: links on parts of a text, gradients, tables. SVG files with a plugin
- Documents: page labels
- Tags: take them along when pages are copied and merged. Say in the file that it follows PDF/UA. Footnotes and
  tables of contents
- Fonts: instances of variable fonts. WOFF2 with a plugin
- Annotations: add drawn lines, shapes and attached files. Read the answers to comments
- Forms: buttons that do something
- Layers: remove the hidden ones for good
- Web pages: common work in a Web Worker, such as merging files and filling in forms: `@kradat/worker`
