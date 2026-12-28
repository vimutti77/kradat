# Roadmap

What is done and what comes next, in this order.

## Done

- [x] Objects and files: reading, repair, encryption, writing, incremental updates
- [x] Fonts: TrueType, OpenType, the 14 standard fonts, subsets, marks and joined letters
- [x] Documents: pages, merging, information, bookmarks, attachments, layers
- [x] Drawing: text, shapes, images, stamps, pages
- [x] Reading and finding text
- [x] Better line endings in Thai: `@kradat/plugin-thai-break`
- [x] Annotations: links, highlights, notes, text boxes and stamps
- [x] Forms: read, fill, create, flatten and merge fields
- [x] Signatures: `@kradat/sign`, with timestamps
- [x] Checking signatures: who signed, and if the document was changed after that

## Next

1. [ ] Writing systems that need more than a font says: Arabic and Hebrew, with text from right to
       left, Khmer, and the scripts of India. The letters come from `@kradat/plugin-harfbuzz`
2. [ ] Release: test the built packages in Bun, Node.js and browsers, and publish them
3. [ ] PDF/A, the standard for documents that are kept for years. Also with an invoice for computers
       attached, such as Factur-X and the e-Tax invoice of Thailand
4. [ ] Tags, so that screen readers can read what Kradat draws

## Ideas

Not decided yet:

- Signatures: check if a certificate can be trusted, or was revoked
- Images: get them out of a document. JBIG2 and JPEG 2000 with plugins
- Drawing: links on parts of a text, gradients, tables. SVG files with a plugin
- Documents: page labels
- Fonts: instances of variable fonts. WOFF2 with a plugin
- Annotations: add drawn lines, shapes and attached files. Read the answers to comments
- Forms: buttons that do something
- Layers: remove the hidden ones for good
- Web pages: common work in a Web Worker, such as merging files and filling in forms: `@kradat/worker`
