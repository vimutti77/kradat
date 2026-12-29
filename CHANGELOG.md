# Changelog

What is new in each version, for all packages. They always have the same version. Until version 1.0, the API can
still change, and this says what you have to change then.

## Unreleased

- New: [tags for screen readers](docs/accessibility.md). `PdfDocument.create({ tagged: true })` makes documents that
  have them, and `tag` and `alt` say what a drawing is.
- What is drawn on a document that has tags gets one too, so that screen readers find it. Tags go together with the page
  or the comment that they are for.
- New: [PDF/A](docs/pdf-a.md), for documents that are kept for years, and for invoices with XML such as Factur-X.
  `pdf.standards = ["PDF/A-3u"]` makes them, and `save()` says what is not allowed.
- New: `pdf.standards = ["PDF/UA-1"]` makes documents that everyone can read, and `save()` says what is missing, such as words
  for a picture. Also the level "a" of PDF/A.
- The signs in check boxes are drawn, and do not need the font ZapfDingbats anymore.

## 0.1.0

The first version, for Bun, Node.js 20 or later, and browsers.

### `kradat`

- Open PDF files, also damaged and protected ones, and save them. Changes can be added so that earlier signatures
  stay valid.
- Create documents, add, move and remove pages, and merge files.
- Draw text, shapes, images and pages of other files. Fonts are embedded with only the letters that are used.
- Write in many languages, with line endings where readers expect them, and from right to left.
- Read the text, and find words and their positions.
- Fill in forms, add fields, and turn them into normal content.
- Add links, highlights, notes, text boxes and stamps.
- Bookmarks, attachments, layers, metadata and passwords.

### `@kradat/sign`

- Sign documents with a certificate, also with a timestamp.
- Check who signed a document, and if it was changed after that.

### `@kradat/plugin-harfbuzz`

- Write Arabic, Khmer, Burmese, the scripts of India and others, by the rules of HarfBuzz.

### `@kradat/plugin-thai-break`

- Better line endings in Thai than those of the platform.

[What Kradat cannot do](README.md#what-it-cannot-do) is in the readme.
