# Changelog

What is new in each version, for all packages. They always have the same version. Until version 1.0, the API can
still change, and this says what you have to change then.

## Unreleased

- **To change:** all methods are functions now, which you import from `kradat`. Bundlers leave out those that an app does
  not use, so an app that only writes text loads 113 KB with gzip, and not the 208 KB of all of it. What was in front of
  the dot comes first: `pdf.addPagesFrom(other)` is `addPagesFrom(pdf, other)`. With `import * as pdf from "kradat"`,
  editors still suggest all of them after the dot. Properties are what they were, such as `page.rotation = 90`. These have
  a new name as well:

  | Before                                                               | Now                                                                                                                    |
  | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
  | `PdfDocument.create()`, `.load(file)`, `.merge(files)`               | `createPdf()`, `loadPdf(file)`, `mergePdfs(files)`                                                                     |
  | `pdf.save()`, `pdf.saveSigned()`                                     | `savePdf(pdf)`, `saveSignedPdf(pdf)`                                                                                   |
  | `pdf.protect()`, `pdf.unprotect()`, `pdf.flatten()`                  | `protectPdf(pdf)`, `unprotectPdf(pdf)`, `flattenPdf(pdf)`                                                              |
  | `pdf.removePage(page)`, `pdf.movePage(page, to)`                     | `removePage(pdf, page)`, `movePage(pdf, { page, to })`. With a number: `removePage(pdf, pdf.pages[0])`                 |
  | `pdf.info.get(name)`, `.set(name, value)`, `.createXmp()`            | `getInfoEntry(pdf, name)`, `setInfoEntry(pdf, { name, value })`, `addXmp(pdf)`                                         |
  | `pdf.bookmarks`, `pdf.bookmarks.add()`, `bookmark.add()`             | `getBookmarks(pdf)`, `addBookmark(pdf, title)`, `addBookmark(bookmark, title)`                                         |
  | `bookmark.set()`, `bookmark.remove()`                                | `setBookmark(bookmark)`, `removeBookmark(pdf, bookmark)`                                                               |
  | `pdf.attachments`, with `add()`, `get()`, `has()`, `remove()`        | `getAttachments(pdf)`, `addAttachment(pdf, { name, data })`, `getAttachment(pdf, name)`, `removeAttachment(pdf, name)` |
  | `pdf.layers`, with `add()` and `get()`                               | `getLayers(pdf)`, `addLayer(pdf, name)`, `getLayer(pdf, name)`                                                         |
  | `page.readText()`, `pdf.find(query)`, `text.find(query)`             | `readText(page)`, `findText(pdf, query)`, `findText(text, query)`                                                      |
  | `text.textIn(area)`, `String(text)`                                  | `getTextIn(text, area)`, `text.text`                                                                                   |
  | `page.annotations`                                                   | `getAnnotations(page)`                                                                                                 |
  | `page.annotations.addTextBox()`, `.addStamp()`                       | `addTextBoxAnnotation(page)`, `addStampAnnotation(page)`                                                               |
  | `page.annotations.flatten()`                                         | `flattenAnnotations(page)`                                                                                             |
  | `annotation.setTarget()`, `.remove()`, `.flatten()`                  | `setLinkTarget(annotation, target)`, `removeAnnotation(page, annotation)`, `flattenAnnotation(page, annotation)`       |
  | `pdf.form`, `pdf.form.get(name)`, `pdf.form.has(name)`               | `getFields(pdf)`, and `getField(pdf, name)`, which gives `undefined` if there is none                                  |
  | `pdf.form.textField(name)` and others                                | `getTextField(pdf, name)` and others                                                                                   |
  | `pdf.form.fill(values)`, `pdf.form.values`, `pdf.form.fonts = fonts` | `fillForm(pdf, values)`, `readFormValues(pdf)`, `setFormFonts(pdf, fonts)`                                             |
  | `pdf.form.flatten()`                                                 | `flattenForm(pdf)`                                                                                                     |
  | `field.setStyle()`, `.flatten()`, `.remove()`                        | `setFieldStyle(field, style)`, `flattenField(pdf, field)`, `removeField(pdf, field)`                                   |
  | `Font.load(file)`, `Font.standard(name)`                             | `loadFont(file)`, `getStandardFont(name)`                                                                              |
  | `font.supports(text)`                                                | `findMissingLetters(font, text).length === 0`                                                                          |
  | `PdfImage.load(file)`                                                | `loadImage(file)`                                                                                                      |

- **To change:** options are only what can be left out. What a function needs comes before them. If that is one thing, it is
  given as it is, such as `addLayer(pdf, "Notes")`. If it is more, it is an object with a name for each:

  | Before                                                              | Now                                                                         |
  | ------------------------------------------------------------------- | --------------------------------------------------------------------------- |
  | `page.drawText("Hi", { x, y, size })`                               | `drawText(page, { text: "Hi", x, y }, { size })`                            |
  | `page.drawText(layout, { x, y })`                                   | `drawText(page, { layout, x, y })`                                          |
  | `page.drawImage(image, { x, y, width })`                            | `drawImage(page, { image, x, y }, { width })`                               |
  | `page.drawStamp(stamp, { x, y })`, `page.drawPage(other, { x, y })` | `drawStamp(page, { stamp, x, y })`, `drawPage(page, { page: other, x, y })` |
  | `page.drawRectangle({ x, y, width, height, fill })`                 | `drawRectangle(page, { x, y, width, height }, { fill })`                    |
  | `page.drawEllipse({ x, y, radius, fill })`                          | `drawEllipse(page, { x, y, radius }, { fill })`                             |
  | `page.drawLine({ from, to, stroke })`                               | `drawLine(page, { from, to }, { stroke })`                                  |
  | `page.annotations.addLink(area, target)`                            | `addLink(page, { area, target })`                                           |
  | `page.annotations.addNote({ x, y, contents, color })`               | `addNote(page, { contents, x, y }, { color })`                              |
  | `page.annotations.addTextBox(text, { x, y, width })`                | `addTextBoxAnnotation(page, { text, x, y }, { width })`                     |
  | `page.annotations.addStamp(stamp, { x, y, width })`                 | `addStampAnnotation(page, { stamp, x, y }, { width })`                      |
  | `pdf.bookmarks.add({ title, page })`                                | `addBookmark(pdf, title, { page })`                                         |
  | `pdf.attachments.add(name, bytes, { mimeType })`                    | `addAttachment(pdf, { name, data: bytes }, { mimeType })`                   |
  | `pdf.form.addTextField(name, { page, x, y, width, height, font })`  | `addTextField(pdf, { name, page, x, y, width, height }, { font })`          |
  | `pdf.form.addDropdown(name, { options, page, … })`                  | `addDropdown(pdf, { name, options, page, … })`                              |
  | `pdf.form.addRadioGroup(name, { options, mark })`                   | `addRadioGroup(pdf, { name, options }, { mark })`                           |
  | `pdf.form.addSignatureField(name, { page, x, y, … })`               | `addSignatureField(pdf, { name, page }, { x, y, … })`                       |
  | `pdf.saveSigned({ entries, size, field }, sign)`                    | `saveSignedPdf(pdf, { entries, size, sign }, { field })`                    |
  | `sign(pdf, { signer, reason })`                                     | `sign(pdf, signer, { reason })`                                             |

  The types of options have the name of the function, such as `AddTextFieldOptions` instead of `TextFieldOptions`. What
  `createSigner()` takes is a `CertifiedKey`, and not `SignerOptions`.

- **To change:** `addAttachment()` with a name that is taken does not replace the file anymore, so that nothing gets lost
  without anybody asking for it. That is an error during development, and the new file has another name in production, with
  a warning. To replace a file, use `removeAttachment()` first. For the name of a new form field, it is the same.
- **To change:** `onError` takes the place of the options `missing` and `onMissing` of `createPdf()` and `loadPdf()`. It gets a `PdfError` with the `code`, the `message`, and the letters as its `text`. Throw it
  instead of `missing: "throw"`, and do not throw it instead of `missing: "box"`. A single text has no option
  `missing` anymore. Without `onError`, nothing is different.
- New: `onWarning` gets the warnings of `createPdf()`, `loadPdf()`, `mergePdfs()` and `extractPages()`, such as for your
  log. `onError` only gets what is an error during development, so that you can throw all of it. `extendSignatures()` has
  `onWarning` for signatures that it cannot extend.
- **To change:** `annotation.type` and the `style` of `addMarkup()` have the names of PDF files, as tags and
  attachments do: `Highlight`, `Underline`, `StrikeOut`, `Squiggly`, `Link` and `Stamp` instead of the same with a small
  first letter, `Text` instead of `note`, and `FreeText` instead of `textBox`.
- **To change:** `blend` and the `fit` of links and bookmarks have the names of PDF files as well: `Multiply` instead of
  `multiply`, `ColorDodge` instead of `color-dodge`, `Fit` instead of `page`, and `FitH` instead of `width`. The `fit` of
  images stays as it is.
- **To change:** wrong values for drawings, comments, pages and form fields, such as the color `#red`, an `opacity` of 2,
  the page size `A4`, or an image that is damaged, are no longer an error in production, but
  [a warning](docs/documents.md#what-is-no-reason-to-stop), and something else takes their place. Throw them in
  `onError` if they have to stop your program.
- A wrong value in a part of a text, or in a cell of a table, does not make it black or 12 points large anymore. It looks
  like what is around it. A color such as `{ rgb: [1, 0] }`, which has too few parts, is told and does not damage the page.
- **To change:** a word that an option does not know, such as `align: "middle"`, is an error during development, and a
  warning in production, which goes on as without the option. Some of them did nothing, or something else, without
  saying so, and others stopped your program.
- **To change:** only `undefined` means that something is not given. `null` is a wrong value now, and so is `""` where no
  text belongs, such as `link: ""`. Before, `x: null` drew something at the left side of the page, `title: null` stopped
  your program, and most others did nothing, all without a word. Now it is an error during development, and a warning in
  production. For data with `null` in it, write `color: customer.color ?? undefined`. Cells of tables and the values of
  `fillForm()` can still be `null`. A place or size that is a text, such as `x: "50"`, is no number, so the drawing is left
  out.
- **To change:** some values that Kradat cannot go on without are an error in production too: the `data` of
  `addAttachment()` that is no file, which was attached as an empty one, the `value` of a checkbox that is not
  `true` or `false`, and texts or lists that signatures, forms and `mergePdfs()` need. `setButtonAction(button, null)`
  leaves the action as it is. To remove it, use `undefined`.
- A wrong `padding` of a table is as without it, and no longer 0. A cell with `colSpan: 2.5` takes one column, as its tag
  does, and no longer 2.
- **To change:** `redact()` with a place that is none, such as with `NaN` as its `x`, is an error in production too, and
  removes nothing. Before, there was only a warning, and what should be gone was still in the file.
- **To change:** `protectPdf()` is an error if it protects nothing, such as without a password and `permissions`, or if a
  password is there but empty or undefined. Everyone could open such a document, and with an empty `ownerPassword` also
  do everything with it, whatever the `userPassword` was.
- **To change:** `protectPdf()` does not take `permissions` or an `algorithm` that it does not know. Before, a wrong
  spelling such as `printing: false` allowed what you wanted to forbid.
- **To change:** `getAttachment()` and `removeAttachment()` take the `name` that the attachment has. Some programs keep
  files under another one, so that Kradat did not find them, or `addAttachment()` replaced a file with another name.
  Attachments that get a new name because two merged documents have the same one now show it in viewers, too.
- **To change:** in documents with tags, a picture without `alt` is no longer decoration, because nobody noticed if
  somebody forgot it. It is a picture without words now, which `verifyStandards()` does not accept for PDF/UA and
  `PDF/A-3a`. For decoration, write `alt: ""` or `tag: "Artifact"`, also for a watermark that is a stamp. A tag that does
  not exist, such as `H7`, is a warning in production, and no longer an error.
- New: [PDF/A](docs/pdf-a.md), for documents that are kept for years, and for invoices with XML such as Factur-X. The
  new package `@kradat/standards` makes them with `verifyStandards(pdf, ["PDF/A-3u"])`, and says what is not allowed.
  `PDF/A-2b` and `PDF/A-3b` are for files where nobody knows the letters, such as scans.
- Fixed: a file that says it is PDF/A does not say it anymore [when you change it](docs/pdf-a.md#files-that-you-have) and
  it cannot be PDF/A, such as with a password or with Helvetica. If something else is new, there is a warning that nobody
  has checked it. PDF/A-1 files are saved without `objectStreams`, which they cannot have.
- New: [PDF/UA](docs/accessibility.md#pdfua-check-it), the standard for documents that everyone can read. With `PDF/UA-1`,
  `verifyStandards()` says what is missing, such as the label of a form field.
- New: [tags for screen readers](docs/accessibility.md). `createPdf({ tagged: true })` makes documents that
  have them, and `tag` and `alt` say what a drawing is. There are also tags for tables of contents and footnotes.
- New: [bold, narrow and other looks of variable fonts](docs/drawing.md#one-file-for-many-looks), such as most of Google
  Fonts, with the new package `@kradat/variable-fonts`: `loadFont(createStaticFont(file, { wght: 700 }))`.
- What is drawn on a file that has tags gets one too, so that screen readers find it.
  `loadPdf(file, { autoTag: false })` leaves that to you. Tags go together with the page or the comment that they
  are for.
- New: pages [take their tags along](docs/accessibility.md#merge-and-split) when they are copied, merged and moved. Use
  `keepTags: false` for `mergePdfs()` and `extractPages()` if nobody needs them. If only some of the files have tags, there is
  a warning about the pages without any.
- Documents from `extractPages()` keep the `language`, and those from `mergePdfs()` do if all files have the same one, or if they
  have tags.
- What you draw on a file of Acrobat that has tags is read after the rest of it, and not in a second document next to it.
- Pages and pictures from a file with tags no longer lead to the tags of something else in another document.
- New: [numbers of pages](docs/documents.md#number-the-pages) such as "iv" or "A-3", for viewers. Merged pages keep those
  that they had, or go on with the others with `continuePageLabels: true`. If you add a page, the others keep theirs, or go
  up by one with `shiftPageLabels: true`.
- New: [`readImages(page)`](docs/reading-text.md#images) gets the images out of a document, as JPEG and PNG files that
  look as on the page. It reads scans of all kinds, also those with JBIG2, and makes PNG files of JPEG 2000 images as
  well, which few programs open. `keepOriginal: true` gives the JPEG and JPEG 2000 files of the document. If a part of
  an image is missing, there is a warning, and `maxPixels` allows larger ones.
- New: `loadImage(file).dpi` says how many pixels per inch an image has, to draw a [scan](docs/drawing.md#images) as large as the
  paper was.
- New: a text, or a part of it, can have a [`link`](docs/annotations.md#add-links), also on a stamp. `linkStyle` says how
  links look.
- New: shapes, lines and text can have [gradients](docs/drawing.md#gradients), such as
  `fill: { linear: ["#06c", "#0cf"] }`, or `radial`. Their colors can have an `opacity`, so that something can fade out.
- New: SVG files, with the new package `@kradat/svg`: `drawSvg(page, { svg: file, x: 40, y: 40 }, { width: 200 })`.
- New: shapes can be full of [a drawing that is repeated](docs/drawing.md#patterns): `fill: { pattern, width, height }`.
- New: letters can have a line around them, with `outline`.
- New: groups have a `mask`, which shows some parts of them more than others. With `isolate`, what is in them does not
  mix with what is behind them.
- New: [buttons in forms](docs/forms.md#a-button) that send, empty or print a form, or open a page. `readFdf()` reads on
  the server what they send.
- New: a form field can be [at several places](docs/forms.md#one-field-at-several-places), with `addFieldPlace()`, such as
  the name of a customer on each page. With `mergeFields: true`, fields with the same name become one when documents are
  merged. Without it, they still get different names.
- Fields that are added with a value get it back when somebody empties the form.
- New: links and bookmarks can fit [all kinds of parts](docs/documents.md#bookmarks) of a page into the window, such as an area with
  `FitR`. Bookmarks of other programs that do so no longer show the whole page after documents were merged.
- Links and bookmarks to a place with a number like `NaN` no longer make it impossible to save the document in production.
- New: [`drawTable()`](docs/drawing.md#tables) draws tables, also over several pages, with cells over several
  columns and rows, pictures in them, a `foot` for totals, and lines for each side of a cell. Screen readers know what the
  cells are.
- New: comments can be [lines, arrows, rectangles, ellipses, polygons and handwriting](docs/annotations.md#highlight-and-comment):
  `addLineAnnotation()` and others. `annotation.replies` has the answers to a comment.
- New: a [reference](https://vimutti77.github.io/kradat/api/) of all functions and options, with their types
  and defaults. Editors show the same.
- All packages need Node.js 22 or later. Node.js 20 has not had any security fixes since April 2026.
- `kradat` and `@kradat/sign` have no dependencies anymore. Encryption comes from Node.js and Bun, and browsers use
  code of Kradat.
- Much faster, above all for reading and writing text, and for files with PNG pictures.
- Documents with thousands of pages, form fields, attachments, links or comments do not take minutes anymore, and texts
  that go on over many pages neither. Merging 300 invoices that have an XML file each took 17 seconds, and takes 0.1 now.
- WOFF2 fonts, with the new package `@kradat/woff2`: `loadFont(readWoff2(file))`.
- What documents have in common, such as a logo or a font, is in the file only once after merging them: 300 invoices
  with the same logo were 43 MB, and are 0.3 MB now.
- New: `readText(page, { detectColumns: false })` reads [row by row](docs/reading-text.md#columns-and-tables), for tables.
- Reading the text of a page with a wide table no longer takes minutes. It took 19 seconds for 20 columns, and almost
  twice as long for each column more, and takes 0.02 now. Neither do pages with the same letter at thousands of places,
  and texts with thousands of lines, or of accents on one letter.
- A link to a URL with half of an emoji is not an error anymore.
- Thai text from Office has its vowel "am": สำนักงาน, and not ส านักงาน.
- A new title or author is no longer lost in files that have them in the trailer itself, when only the changes are saved.
- The signs in check boxes are drawn, and do not need the font ZapfDingbats anymore.
- Files that are written anew have a page tree without damage, even if that of the original was damaged.
- Damaged pages, fonts and PNG files no longer take minutes or all memory, and damaged keys and pictures give a `PdfError`.
- Small files whose parts use each other many times no longer keep a server busy for years: rules about layers, bookmarks
  in several lists, form fields, and what was added after a signature. Each bookmark is only in the first list that has
  it.
- Files with names that have no letters can be read again after they were saved.
- Pages are found also if the page tree is damaged or lost, and form fields if the fields above them do not list them.
- Much more text can be read: papers made with TeX, also with accents ("naïve", and not "na¨ıve") and old bitmap fonts,
  small capitals, old figures, bills from the printers of data centers, and fonts of Windows that are not in the file.
- Letters with several accents, such as "Ṝ" and "ậ", are not missing anymore if the font has them with only one of the
  accents. "Ș" and "Ț" have a comma, and not a cedilla, if the font has one.
- Accents are on the letter also where a font divides it into several glyphs.
- Letters that a standard font such as Helvetica does not have were all written as the first of them in production, and over
  each other: "ССССССС" instead of "СУВОРОВ". Now each is written as itself, and many viewers can show it.
- Some protected files could not be opened anymore after they were saved, and some damaged ones could not be saved.
- Lines under a text no longer go on below the space where the text goes on in the next line.
- A link or a bookmark to a page of another document is an error at once, and not when the document is saved.
- To remove or flatten something twice does nothing the second time. A bookmark that was removed twice took others with it.
- `flattenPdf()` leaves form fields above the comments, as viewers show them, and draws the boxes around the check marks
  of files made with TCPDF.
- Fields for numbers show them as the form asks for it, such as "1,234.50" for the value "1234.5", or in red if they are
  less than zero. If you give them "1,234.50", the value is "1234.50" now, because viewers took it for 1.234.
- `fillForm()` also takes numbers for texts and options, and `null` to clear a field.
- Viewers go on calculating the totals of a form after `mergePdfs()`, `addPagesFrom()` and `extractPages()`, from the fields
  of the same form. If that is not possible, there is a warning.
- If a page with buttons is copied twice, those that empty or hide fields change the ones on their own page. Buttons
  that hide fields also know their new names.
- The text of form fields is where Acrobat puts it, and as large. Before, there was less room for it, so that some texts of
  several lines went on in the next line earlier.
- `flattenPdf()` gives [the comments that are left](docs/annotations.md#flatten-make-them-a-part-of-the-page), because
  nobody can say how they look.
- Flattening also draws text boxes, lines, shapes, arrows and handwriting of files that do not say how they look.
  Highlights like that are no longer drawn if they are hidden, and a color that does not exist is not an error anymore.
- New: `flattenLayers(pdf)` [removes hidden layers](docs/drawing.md#remove-hidden-layers) from the file for good, all of
  them or only some.
- New: `redact()` [takes names and numbers out](docs/documents.md#black-out-names-and-numbers) of pages for good: text,
  lines, the pixels of pictures, comments, links and form fields. With `text: "[Name]"`, it says what was there, for
  screen readers too. It also takes [what somebody has marked](docs/documents.md#let-somebody-check-it-first), such as in
  Acrobat, and covers it as the mark says.
- All annotations have `quads`, and not only marked text. So `getTextIn(text, annotation)` gives the words of a highlight
  over several lines, and not all in the box around them.
- Merging with a document that leaves it to the viewer how its form fields look no longer changes the look of all other
  fields. Kradat draws the fields of that document now.
- `drawPage()` with a page of another document leaves hidden layers hidden.
- Text is not read anymore where a rule such as "layer A, and not layer B" hides it, or in a layer that is only for
  printing. `layer.visible` is right for such layers too.
- A comment that is removed takes the answers to its answers along, and not only its own.
- Pages with a `UserUnit`, such as large plans, have the size that viewers show, and what you draw on them does too.
- Going on with the `rest` of a text comes to an end, also if no page has space for even one line. There were new pages
  until no memory was left.
- An address alone as a link, such as `link: "https://…"`, no longer stops production. The text is there without a link,
  and the error says how to write it. It is the same for `addLink()`, bookmarks and buttons.
- Links end where a `clip` or the edge of a stamp cuts off their text. People could click on them where they saw nothing.
- A link that a stamp gets later is no longer in the corner of a page if the drawing with the stamp was left out.
- Lines with a gradient are as wide in Chrome as in other viewers, also around an area or letters with one color. Only their
  outer half was there.
- An empty path with a gradient no longer covers all of the page, and a `scale` that is not a number no longer damages it.
- New: `checkSignatures()` finds out if [somebody that you trust](docs/signatures.md#find-out-who-it-was) vouches for who has
  signed, with the option `trustedCertificates`. `checkRevocation` says how to find out if they have
  [revoked the certificate](docs/signatures.md#revoked-certificates), and what nobody knows is not trusted.
- New: signatures that can be [checked for years](docs/signatures.md#keep-signatures-checkable-for-years), also after the
  certificates have expired: the `level` `B-LT` or `B-LTA` for `sign()`, and `extendSignatures()` for files that are
  signed already. `addTimestamp()` confirms when a document was there.
- New: comments can have [answers](docs/annotations.md#read-change-and-remove) with `annotation.reply()`, and `addFile()` puts
  a file on a page. `annotation.file` reads one.
- Flattening comments leaves files on a page as they are, like links. Only their paper clip was left, and nobody could open
  the file anymore. It also no longer gives back answers that are gone with their comment.
- A date that is none, such as `new Date("")`, no longer stops production. It is left out with a warning.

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
