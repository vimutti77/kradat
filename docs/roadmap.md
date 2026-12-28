# Roadmap

What is done and what comes next, in this order.

## Done

- [x] Objects and files: reading, repair, encryption, writing, incremental updates
- [x] Fonts: TrueType, OpenType, the 14 standard fonts, subsets, Thai
- [x] Documents: pages, merging, information, bookmarks, attachments, layers
- [x] Drawing: text, shapes, images, stamps, pages
- [x] Reading and finding text
- [x] Better line endings in Thai: `@kradat/plugin-thai-break`
- [x] Annotations: links, highlights, notes, text boxes and stamps
- [x] Forms: read, fill, create, flatten and merge fields

## Next

1. [ ] Signatures: `@kradat/sign`, with `crypto.subtle`
2. [ ] Writing systems that need more than a font says, such as Arabic and those of India:
       `@kradat/plugin-harfbuzz`
3. [ ] Release: test the built packages in Bun, Node.js and browsers, and publish them

## Ideas

Not decided yet:

- Drawing: links on parts of a text, gradients, tables, right-to-left text
- Standards: PDF/A-3 for e-Tax invoices, tagged PDFs, page labels
- Fonts: instances of variable fonts
- Annotations: add drawn lines, shapes and attached files. Read the answers to comments
- Forms: buttons that do something
- Layers: remove the hidden ones for good
