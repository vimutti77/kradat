# Changelog

What is new in each version, for all packages. They always have the same version. Until version 1.0, the API can
still change, and this says what you have to change then.

## Unreleased

- New: `checkSignatures()` finds out if [somebody that you trust](docs/signatures.md#find-out-who-it-was) vouches for who has
  signed, with the option `trusted`. With `online`, it asks if they have
  [revoked the certificate](docs/signatures.md#revoked-certificates).
- New: signatures that can be [checked for years](docs/signatures.md#keep-signatures-checkable-for-years), also after the
  certificates have expired: `longTerm` for `sign()`, and `extendSignatures()` for files that are signed already.
  `addTimestamp()` confirms when a document was there.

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
