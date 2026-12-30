# API

Everything that Kradat has, on one page. The guides show how to use it.

The pages behind "All details" say for each function what every name inside can be: its type, with links to what that is
made of, its default, and what `null` does. On [the web site](https://vimutti77.github.io/kradat/api/), the names here lead
there as well. Your editor shows the same.

- [Change what is there](#change-what-is-there)
- [Document](#document): [open and save](#open-and-save), [pages](#pages), [information](#information),
  [bookmarks](#bookmarks), [attachments](#attachments), [layers](#layers),
  [tags](#tags)
- [Page](#page): [drawing](#drawing), [reading text](#reading-text), [reading images](#reading-images),
  [annotations](#annotations), such as links and comments
- [Form](#form): [fields](#fields), [adding fields](#adding-fields)
- [Fonts, images and measures](#fonts-images-and-measures)
- [Errors](#errors)
- [Signing](#signing) and [checking signatures](#checking-signatures)
- [Standards](#standards): PDF/A and PDF/UA
- [Plugins](#plugins)
- [SVG files](#svg-files)
- [Variable fonts](#variable-fonts) and [WOFF2 fonts](#woff2-fonts)
- [The objects of a file](#the-objects-of-a-file)
- [Types](#types)

Objects say what there is, and functions do things with them: `page.rotation`, but
`drawText(page, { text: "Hi", x: 50, y: 50 }, { fontSize: 24 })`. What something is done to comes first, then what the function
needs, and then the options, which can be left out. If a function needs only one thing, it takes that as it is, such as
`addLayer(pdf, "Notes")`. Bundlers leave out the functions that an app does not use.

In the tables, `options` are only there if a function has some. Leave out what you do not need, or give `undefined`:
`null` is [a wrong value](documents.md#what-is-no-reason-to-stop) there.

Names without `()` are properties, which are only for reading. [One of the functions with `update`](#change-what-is-there)
changes those marked with ✎.

The examples in all guides import everything as `k`, so that editors suggest what there is after `k.`:

```ts
import * as k from "kradat";

const pdf = k.createPdf();
```

`import { createPdf } from "kradat"` works as well, and bundlers leave out just as much. This page has the names alone.

## Change what is there

What you read as a property, you change with a function, by the same name:

```ts
import * as k from "kradat";

const pdf = k.loadPdf(file);
const [page] = pdf.pages;

console.log(page.rotation, pdf.info.title, pdf.info.author);

k.updatePage(page, { rotation: 90 });
k.updateInfo(pdf, { title: "Water bill", author: null });
```

- What you do not name stays as it is, and so does what is `undefined`: the document above keeps its `subject`
- What you name is replaced as a whole. To add something to a list, give the old ones too:
  `updateInfo(pdf, { keywords: [...pdf.info.keywords, "water"] })`
- `null` takes something away, where that can be: the document above has no `author` anymore. An empty text is a text, and
  `false` is only for what is on or off
- What you read can be written back, and then nothing changes. `undefined` leaves a value as it is, so to put an old one back that
  may not have been there, write `title: before ?? null`. A link to another PDF file has no `target` to put back, so there is a warning if
  you replace it. The date of a document has no milliseconds in the file
- You can give what you read from another object, such as `updateInfo(copy, pdf.info)`. What that one does not have stays as it is
- During development, a wrong value is an error, and nothing is changed. In production, it is
  [reported](documents.md#what-is-no-reason-to-stop), and everything else is changed. A wrong `value` of a field is always
  an error

|                                         | What it changes                                                                                             |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `updatePdf(pdf, changes)`               | `language`, `direction`, `pageLabels`                                                                       |
| `updateInfo(pdf, changes)`              | What `pdf.info` has: `title`, `author`, `subject`, `keywords`, `creator`, `producer`, `created`, `modified` |
| `updatePage(page, changes)`             | `rotation`, `mediaBox`, `cropBox`, `bleedBox`, `trimBox`, `artBox`                                          |
| `updateBookmark(bookmark, changes)`     | `title`, `target`, `bold`, `italic`, `color`, `open`                                                        |
| `updateLayer(layer, changes)`           | `name`, `visible`, `print`, `locked`                                                                        |
| `updateAnnotation(annotation, changes)` | `contents`, `author`, `visible`, and for links their `target`                                               |
| `updateField(field, changes)`           | `value`, `label`, `readOnly`, `required`, and [what its kind has](#change-a-field)                          |

`setInfoEntry()`, `setFormFonts()` and `setTargetStandards()` are for what is no property. They replace all that there was,
as each `set` does. `updateXmpProperties()` leaves the properties that it does not name.

## Document

A `PdfDocument`, which most functions call `pdf`. Guide: [Documents and pages](documents.md). All details: [Document](https://vimutti77.github.io/kradat/api/document.html)

### Open and save

|                             | What it does                                                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `loadPdf(file, options)`    | Open a file. Options: `password`, `autoTag`, `linkStyle`, `plugins`, [`onError`, `onWarning`](#errors)                                             |
| `createPdf(options)`        | Start a document without pages. Options: `tagged`, `autoTag`, `linkStyle`, `plugins`, [`onError`, `onWarning`](#errors)                            |
| `mergePdfs(files, options)` | Make one document of several files or documents. Options: `continuePageLabels`, `mergeFields`, `keepTags`, and those of `createPdf()` but `tagged` |
| `savePdf(pdf, options)`     | Give the bytes of the file. Options: `incremental`, `objectStreams`                                                                                |
| `pdf.canSaveIncrementally`  | Whether changes can be added behind the original file                                                                                              |
| `protectPdf(pdf, options)`  | Set `userPassword`, `ownerPassword`, `permissions`, `algorithm`, `plainMetadata`                                                                   |
| `unprotectPdf(pdf)`         | Take the protection away                                                                                                                           |
| `pdf.protection`            | The `permissions`, and `isOwner`. `undefined` without protection                                                                                   |
| `pdf.isSigned`              | Whether the document has a signature                                                                                                               |
| `pdf.version`               | The version of PDF that the file has                                                                                                               |
| `pdf.standards`             | What the file says that it follows, such as `PDF/A-3u`. [`setTargetStandards()`](#standards) has that checked                                      |

The `permissions` are `print`, `printHighQuality`, `modify`, `copy`, `annotate`, `fillForms`,
`accessibility` and `assemble`. The `algorithm` is `aes-256`, `aes-128` or `rc4-128`.

### Pages

|                                       | What it does                                                                                                                                               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pdf.pages`                           | All pages                                                                                                                                                  |
| `addPage(pdf, options)`               | Add an empty page. Options: `size`, `landscape`, `rotation`, `at`, `shiftPageLabels`                                                                       |
| `removePage(pdf, page)`               | Remove a page                                                                                                                                              |
| `movePage(pdf, { page, to })`         | Move a page. `to` is its new place in `pdf.pages`                                                                                                          |
| `addPagesFrom(pdf, other, options)`   | Copy pages of another document. Options: `pages`, `at`, `keepBookmarks`, `continuePageLabels`, `mergeFields`                                               |
| `extractPages(pdf, [0, 1], options)`  | Make a new document from some of the pages. Options: `keepPageLabels`, `keepTags`, and those of `createPdf()` but `tagged`. They default to those of `pdf` |
| `pdf.pageLabels` ✎                    | [How viewers number pages](documents.md#number-the-pages): `from`, `style`, `prefix`, `start`                                                              |
| `redact(pdf, areas, options)`         | [Take out](documents.md#black-out-names-and-numbers) what `findText()` has found, for good. Options: `fill`, `text`, `font`, `fontSize`, `color`, `align`  |
| `layoutText(pdf, text, options)`      | Measure text before you draw it. Options: those of [text](#options-for-text)                                                                               |
| `createStamp(pdf, { width, height })` | Make a drawing to use many times. [Draw](#drawing) on it as on a page                                                                                      |
| `flattenPdf(pdf)`                     | Make form fields and annotations a part of the pages, not links and files. Gives what is left                                                              |

`addPagesFrom()` gives the new `pages`, and what got another name: `renamedFields` and
`renamedAttachments`, each with `from` and `to`. `mergePdfs()` and `extractPages()` tell it with a warning. With `mergeFields: true`, fields with the same name
[become one](documents.md#merge-and-split) instead, if their values and kinds do not differ.

The `style` of numbers is `Decimal`, `LowerRoman`, `UpperRoman`, `LowerAlpha`, `UpperAlpha` or `None`. With
`continuePageLabels: true`, pages of another document go on with the number of the page in front of them. With
`shiftPageLabels: true`, the numbers of the pages behind a new one go up by one, and without it, they stay. With `keepPageLabels: false`, extracted pages are counted from 1.

A `size` is `a0` to `a6`, `b4`, `b5`, `letter`, `legal`, `tabloid`, or `{ width, height }`.

### Information

`pdf.info` is a `PdfInfo`.

|                                        | What it is                                                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `pdf.language` ✎                       | The language of the text, such as `en-US`                                                                                       |
| `pdf.direction` ✎                      | `ltr`, or `rtl` for [right to left](drawing.md#from-right-to-left)                                                              |
| `pdf.info.title` ✎                     | Also `author`, `subject`, `keywords`, `creator` and `producer`                                                                  |
| `pdf.info.created` ✎                   | A `Date`. Also `modified`                                                                                                       |
| `getInfoEntry(pdf, name)`              | Any other entry. `setInfoEntry(pdf, { name, value })` sets it, and takes it away if the `value` is `null`                       |
| `getXmpProperties(pdf, namespace)`     | The properties of a standard such as [Factur-X](pdf-a.md#invoices-for-people-and-computers)                                     |
| `updateXmpProperties(pdf, properties)` | Change them: `namespace`, `prefix`, `description`, `values`. Those that are not in the `values` stay, and `null` takes one away |

The value of a property is a text, or a list of texts. The namespaces that every file can have are only for reading here, such as
`http://purl.org/dc/elements/1.1/` with all authors as its `creator`: `updateInfo()` and `setTargetStandards()` change those.
`pdf.info.author` is one text also for several authors, because PDF files have one, and PDF/A asks for it.
If it has a text for each language, it is that of the default one. Properties with parts of their own, such as the history
that design programs write, are left out, and there is a warning.

### Bookmarks

Each is a `PdfBookmark`.

|                                    | What it does                                                                                                                           |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `getBookmarks(pdf)`                | A list of the bookmarks at the top                                                                                                     |
| `addBookmark(pdf, title, options)` | Add one at the top. With a bookmark instead of `pdf`, add one below it. Options: `target`, `open`, `before`, `bold`, `italic`, `color` |
| `bookmark.children`                | A list of those below it                                                                                                               |
| `bookmark.title` ✎                 | The text                                                                                                                               |
| `bookmark.open` ✎                  | Whether those below it are shown                                                                                                       |
| `bookmark.target` ✎                | Where it leads to: `{ url }`, or a place with its `page`, `x`, `y`, `fit` and `zoom`                                                   |
| `bookmark.bold` ✎                  | Also `italic` ✎ and `color` ✎                                                                                                          |
| `removeBookmark(pdf, bookmark)`    | Remove it, with those below it                                                                                                         |

The `target` is `{ url }`, or `{ page }` with `x`, `y`, [`fit`](documents.md#bookmarks) and `zoom`. Without it, a bookmark is a
heading for those below it.

### Attachments

Each is a `PdfAttachment`.

|                                               | What it does                                                                                                                      |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `getAttachments(pdf)`                         | A list of the attached files, in the order of their names                                                                         |
| `addAttachment(pdf, { name, data }, options)` | Attach a file. If the name is taken, it gets a new one. Options: `mimeType`, `description`, `relationship`, `created`, `modified` |
| `getAttachment(pdf, name)`                    | The one with this `name`, or `undefined`. If several have it, that is one of them                                                 |
| `removeAttachment(pdf, file)`                 | Remove one, by its name or as `getAttachments()` gives it                                                                         |
| `attachment.data`                             | The bytes. It also has its `name`, and the options from above                                                                     |

### Layers

Each is a `PdfLayer`.

|                                | What it does                                                                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `getLayers(pdf)`               | A list of the layers                                                                                                     |
| `addLayer(pdf, name, options)` | Add one, for [`drawGroup()`](#drawing). Options: `visible`, `print`, `locked`                                            |
| `getLayer(pdf, name)`          | One of them, or `undefined`                                                                                              |
| `layer.name` ✎                 | Also `visible`, `print` and `locked`                                                                                     |
| `flattenLayers(pdf, options)`  | [Remove what is hidden](drawing.md#remove-hidden-layers), and make the rest a part of the pages. Options: `layers`, `as` |

### Tags

What the parts of the pages are, for screen readers. Each is a `PdfTag`. Guide: [Tags for screen readers](accessibility.md)

|                     | What it does                                                                                        |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| `pdf.tagged`        | Whether the document has tags                                                                       |
| `pdf.tags`          | What all tags are in                                                                                |
| `addTag(tag, name)` | Add a tag inside of this one, for the option `tag`. It can be `{ name, … }`, with the options below |
| `tag.name`          | The name, such as `P`                                                                               |

Options of a tag: `language`, `numbering` for `L`, `scope` for `TH`, and `colSpan` and `rowSpan` for `TH` and `TD`.

## Page

A `PdfPage`, from `pdf.pages` or `addPage(pdf)`. Positions count from the top left corner of what people
see, in points of 1/72 inch. All details: [Page](https://vimutti77.github.io/kradat/api/page.html)

|                               | What it is                                                                                                                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page.width`                  | As people see it. Also `height`                                                                                                                    |
| `page.label`                  | The number that viewers show for it, such as `iv`. `updatePdf()` changes it                                                                        |
| `page.rotation` ✎             | `0`, `90`, `180` or `270`                                                                                                                          |
| `page.background`             | What to draw on for something behind what the page has                                                                                             |
| `redact(page, area, options)` | [Take everything out](documents.md#black-out-names-and-numbers) of an area for good. Options: `fill`, `text`, `font`, `fontSize`, `color`, `align` |
| `page.cropBox` ✎              | The part that viewers show. Also `mediaBox`, `bleedBox`, `trimBox` and `artBox`, all with `y` going up                                             |
| `page.matrix`                 | Turns positions into the coordinates of the PDF file                                                                                               |

### Drawing

On pages, `page.background`, groups and stamps (`PdfStamp`). Their type is `Canvas`. Guide: [Drawing](drawing.md). All details: [Drawing](https://vimutti77.github.io/kradat/api/drawing.html)

|                                                           | What it draws                                                                                                    |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `drawText(canvas, { text, x, y }, options)`               | A text. Options: [see below](#options-for-text). With `layout` instead of `text`, what `layoutText()` gave       |
| `drawTable(canvas, { rows, x, y }, options)`              | Rows of texts. Options: [see below](#options-for-tables)                                                         |
| `drawRectangle(canvas, { x, y, width, height }, options)` | A rectangle. Options: `radius` for round corners                                                                 |
| `drawEllipse(canvas, { x, y, radius }, options)`          | A circle around `x` and `y`, or an ellipse with `radiusX` and `radiusY` instead                                  |
| `drawLine(canvas, { from, to }, options)`                 | A line. Both ends have an `x` and a `y`                                                                          |
| `drawPath(canvas, path, options)`                         | The path of an SVG. Options: `x`, `y`, `scale`, `fillRule`                                                       |
| `drawImage(canvas, { image, x, y }, options)`             | The bytes of an image, or a `PdfImage`. Options: `width`, `height`, `fit`                                        |
| `drawStamp(canvas, { stamp, x, y }, options)`             | What `createStamp()` made. Options: as for images                                                                |
| `drawPage(canvas, { page, x, y }, options)`               | Another page. Options: as for images                                                                             |
| `drawGroup(canvas, options, draw)`                        | Several things together. Options: `x`, `y`, `scale`, `transform`, `clip`, `clipRule`, `mask`, `isolate`, `layer` |
| `layoutText(canvas, text, options)`                       | Nothing. It tells how large a text gets                                                                          |

These options work for more than one of them:

| Option                                                                     | For                                                                              |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `opacity`, `blend`                                                         | Everything but tables                                                            |
| `tag`, `alt`                                                               | Everything, in documents with [tags](accessibility.md). A table has only a `tag` |
| `rotate`                                                                   | Everything but lines and tables. In degrees, clockwise around `x` and `y`        |
| `fill`                                                                     | Rectangles, ellipses and paths. A color, gradient or pattern                     |
| `stroke`, `strokeWidth`, `dash`, `dashOffset`, `cap`, `join`, `miterLimit` | Rectangles, ellipses, paths and lines                                            |

A `drawGroup()` around a table can have those that a table does not.

A color is `"#f00"`, `"#ff0000"`, `{ gray }`, `{ rgb }` or `{ cmyk }`, with numbers from 0 to 1.

`fill`, `stroke` and the `color` of text can also be a [gradient](drawing.md#gradients): `{ linear, angle }` or
`{ radial, to }`. Both have a list of colors, or of `{ color, at, opacity }`, where `at` is a place from 0 to 1. The
`angle` is in degrees, clockwise from up, and defaults to 180, which is down. `to` is `"sides"` or `"corners"`, and
defaults to `"sides"`. The `focus` of a `radial` gradient is where its first color is: `{ x, y }`, from -1 for the left or
the top to 1.

A [pattern](drawing.md#patterns) is `{ pattern, width, height, x, y }`: a drawing that is repeated. `pattern` is a
function that gets something to draw on, like that of `drawGroup()`.

### Options for text

| Option                       | What it does                                                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `baseline`                   | With `true`, `y` is where the letters of the first line stand                                                                 |
| `font`                       | A `Font`, the name of a standard font, or a list of them. Defaults to `"Helvetica"`                                           |
| `fontSize`                   | In points. Defaults to 12                                                                                                     |
| `color`                      | A color or a gradient. Defaults to black                                                                                      |
| `width`                      | Where lines have to end                                                                                                       |
| `height`, `maxLines`         | How much is drawn. What is left comes back as `rest`                                                                          |
| `ellipsis`                   | End the text with "…" if some of it is left                                                                                   |
| `align`                      | `left`, `center`, `right` or `justify`. With a `width`, `rtl` text defaults to `right`                                        |
| `direction`                  | `ltr` or `rtl`. By default, the first letter of each paragraph decides                                                        |
| `lineHeight`                 | From one line to the next, as a multiple of the size                                                                          |
| `letterSpacing`              | Space to add between letters, in points                                                                                       |
| `underline`, `strikethrough` | Lines under and through the text                                                                                              |
| `outline`                    | A line around the letters, with the options for lines. With `hollow`, only the line                                           |
| `rise`                       | How far to move the text up, in points                                                                                        |
| `features`                   | What the font can do on demand, such as `{ tnum: true }` for digits of the same width                                         |
| `link`                       | Where a click on it leads to: `{ url }`, or `{ page }` with `x`, `y`, `fit` or `zoom`                                         |
| `linkStyle`                  | How links look: `"auto"` for blue and underlined, `false` as other text, or only what you say, such as `{ color, underline }` |

A text can be a list, with `{ text, … }` for parts that look different. They take `font`, `fontSize`, `color`,
`underline`, `strikethrough`, `letterSpacing`, `outline`, `rise`, `features` and `link`.

`drawText()` and `layoutText()` give the `width`, `height`, `lines` and `rest` of the text. A line has its
`text`, `x`, `y`, `width`, `height`, `baseline`, and `fragments` that look the same.

### Options for tables

| Option                        | What it does                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| `width`                       | Defaults to what the cells need, but not more than there is to the right side of the page               |
| `height`                      | Rows that do not fit into it come back as `rest`                                                        |
| `columns`                     | For each column a `width`, a `tag`, and [how its cells look](#cells-of-a-table)                         |
| `head`                        | The rows above the others, on each page                                                                 |
| `headStyle`                   | How the cells of the head look. They are bold if there is no `font` for them and for the table          |
| `foot`                        | The rows below all others, such as a total. They are there once, at the end                             |
| `footStyle`                   | How the cells of the foot look. They are bold as those of the head are                                  |
| `repeatFoot`                  | Whether the foot is at the end of each page. Defaults to `false`                                        |
| `padding`                     | The space around what is in a cell, as a number or as `{ x, y }`. Defaults to `{ x: 6, y: 4 }`          |
| `verticalAlign`               | Where texts and drawings are in higher rows: `top`, which is the default, `middle` or `bottom`          |
| `minHeight`                   | How high each row is at least. Defaults to one line of text                                             |
| `stripe`                      | The color of every other row, or a gradient                                                             |
| `lines`                       | `grid`, `rows`, `head` for only the one below the head, or `false`. Defaults to `grid`                  |
| `stroke`, `strokeWidth`       | The color of the lines, and how wide they are. Defaults to `#ccc` and 0.5                               |
| `splitRows`                   | Whether the end of a page can divide a row. Defaults to `false`: only if it is too high for a page      |
| `tag`                         | What it is [for screen readers](accessibility.md#tables). Defaults to `Table`                           |
| `font`, `fontSize`, `color` … | The look of all texts, with `lineHeight`, `direction` and `linkStyle`, [as for text](#options-for-text) |

`drawTable()` gives the `width` and `height` of the table, its `columns` with `x` and `width`, its `rows` with `y` and
`height`, and the `rest`.

### Cells of a table

A cell is a text, a number, `null` for an empty one, or an object:

| Option                                     | What it does                                                                                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`                                     | A text as for `drawText()`, or a number                                                                                                       |
| `draw`                                     | `(cell, width) => …` draws something in it. The row gets as high as that                                                                      |
| `colSpan`, `rowSpan`                       | How many columns and rows it takes                                                                                                            |
| `link`                                     | Where a click on the text leads to                                                                                                            |
| `tag`                                      | `TH` or `TD`, for screen readers                                                                                                              |
| `align`, `verticalAlign`                   | Where the text is. Defaults to `left`, or `right` for text from right to left, and `top`                                                      |
| `fill`                                     | The color of the area, or a gradient                                                                                                          |
| `minHeight`                                | How high its row is at least                                                                                                                  |
| `lines`                                    | [Which sides have a line](drawing.md#lines-and-totals), as `true`, `false`, or `{ top, right, bottom, left }`. Defaults to those of the table |
| `font`, `fontSize`, `color`, `underline` … | The look of its text, [as for parts of a text](#options-for-text)                                                                             |

Those from `align` on are also for `columns`, `headStyle` and `footStyle`.

### Reading text

Guide: [Reading text](reading-text.md). All details: [Reading](https://vimutti77.github.io/kradat/api/reading.html)

|                                 | What it does                                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `extractText(page, options)`    | Extract the text of a page: a `PageText`. Option: `detectColumns`                                                       |
| `findText(pdf, query, options)` | Find a text or a regular expression on all pages, on one `page`, or in a `PageText`. Options: `matchCase`, `wholeWords` |
| `extractTextIn(text, area)`     | The text of a `PageText` in a box, or in a match                                                                        |

A match has its `text`, a `box`, and `quads` for each line. Those in a document or on a page also have the `page`.

With [`detectColumns: false`](reading-text.md#columns-and-tables), all text at the same height is one line, as in a table.

A `PageText` has:

|              | What it is                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------- |
| `text.text`  | All text of the page                                                                              |
| `text.lines` | The lines. Each has `text`, `box`, `quad`, and `spans`, which also have `fontName` and `fontSize` |

A `box` has `x`, `y`, `width` and `height`. A `quad` has four corners, for text that is turned.

### Reading images

`extractImages(page)` gives a list of `PageImage`. Guide: [Images](reading-text.md#images)

|                             | What it is                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------- |
| `saveImage(image, options)` | A file with `data`, a `type` such as `image/png`, and an `extension` such as `png` |
| `image.width`               | In pixels. Also `height`                                                           |
| `image.box`                 | Where it is on the page. Also `quad`, with the corners                             |
| `image.ref`                 | The same for each place that shows the same image                                  |

The file is a JPEG or a PNG that looks as the image does on the page. An image that Kradat cannot read is
[no reason to stop](documents.md#what-is-no-reason-to-stop) in production: its file is `undefined`, or the one of the
document. With `maxPixels`, images can be [larger or smaller](reading-text.md#images) than usual.

`saveImage(image, { keepOriginal: true })` gives JPEG and JPEG 2000 files
[exactly as they are in the document](reading-text.md#the-original-files). What is transparent is a second file then:
`mask`. With `isInverted`, the file looks like a negative.

The option `attachColorProfile` says how much the file has of the [color profile](reading-text.md#color-profiles):
`"full"`, the default, `"compact"` or `false`.

The first corner of the `quad` is the top left one of the image itself, also if it is turned, and the others follow
clockwise.

### Annotations

What lies on top of a page, such as links and comments. Each is a `PdfAnnotation`. Links are a `PdfLink`, and marked text
is a `PdfTextMarkup`. The `type` says which one it is, also to TypeScript: only after `annotation.type === "Link"`, there is a
`target` to change. Guide: [Links and comments](annotations.md). All details: [Annotations](https://vimutti77.github.io/kradat/api/annotations.html)

|                                                                  | What it does                                                                                                                            |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `getAnnotations(page)`                                           | A list of all of them                                                                                                                   |
| `addLink(page, { area, target }, options)`                       | Add a link to `{ url }`, or to `{ page }` with `x`, `y`, `fit` and `zoom`. Options: `contents`, `tag`                                   |
| `addMarkup(page, area, options)`                                 | Highlight text. Options: `style`, `color`                                                                                               |
| `addNote(page, { contents, x, y }, options)`                     | Add a small sign that shows a text. Options: `color`                                                                                    |
| `addFileAnnotation(page, { name, data, x, y }, options)`         | Add a file as a paper clip. Options: `color`, and `mimeType`, `description` and others as for [attachments](#attachments)               |
| `addTextBoxAnnotation(page, { text, x, y }, options)`            | Add a text on the page. Options: `width`, `height`, `padding`, `fill`, `stroke`, `strokeWidth`, and those for [text](#options-for-text) |
| `addLineAnnotation(page, { from, to }, options)`                 | Add a line. Options: `start` and `end`, such as arrows, `stroke`, `strokeWidth`, `dash`, and a `fill` for these ends                    |
| `addRectangleAnnotation(page, { x, y, width, height }, options)` | Add a rectangle. Options: `stroke`, `strokeWidth`, `dash`, `fill`                                                                       |
| `addEllipseAnnotation(page, { x, y, radius }, options)`          | Add a circle or an ellipse around `x` and `y`, with a `radius`, or `radiusX` and `radiusY`. Options as for a rectangle                  |
| `addPolyLineAnnotation(page, points, options)`                   | Add a line that goes through all these points. Options as for `addLineAnnotation()`                                                     |
| `addPolygonAnnotation(page, points, options)`                    | Add an area with these corners. Options as for a rectangle                                                                              |
| `addInkAnnotation(page, lines, options)`                         | Add lines that somebody drew, each as a list of points                                                                                  |
| `addStampAnnotation(page, { stamp, x, y }, options)`             | Add what `createStamp()` made. Options: `width`, `height`, `fit`                                                                        |
| `flattenAnnotations(page)`                                       | Make them a part of the page, but not links and files. Gives those that it could not                                                    |

Comments also take `author` and `opacity`, and all but text boxes take `contents`. In documents with
[tags](accessibility.md), the `tag` is the one to put them in.

|                                       | What it is                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `annotation.type`                     | Such as `Link`, `Highlight`, `StrikeOut` or `Stamp`, `Text` for a note, and `FreeText` for a text box   |
| `annotation.contents` ✎               | The text of a comment. A text box shows the new one                                                     |
| `annotation.author` ✎                 | Who wrote it                                                                                            |
| `annotation.visible` ✎                | Whether viewers show it                                                                                 |
| `annotation.box`                      | Where it is on its `page`. For rectangles and ellipses, without the outer half of their line            |
| `annotation.quads`                    | Its parts, with one for each line of marked text. So it is an area for `extractTextIn()` and `redact()` |
| `annotation.created`                  | Also `modified`                                                                                         |
| `annotation.color`                    | The color of a note, a mark, or the text of a text box                                                  |
| `annotation.stroke`                   | The color of a line, or around a shape. `fill` is that of its area, or of a text box                    |
| `annotation.replies`                  | The answers to it. `replyTo` is the comment that it answers                                             |
| `addReply(annotation, text, options)` | Add an answer. Options: `author`                                                                        |
| `annotation.file`                     | Its `name` and `data`. Only for files                                                                   |
| `annotation.target` ✎                 | Where it leads to: `{ url }`, or a place with its `page`. Only for links                                |
| `removeAnnotation(page, annotation)`  | Remove it                                                                                               |
| `flattenAnnotation(page, annotation)` | Make it a part of the page. Gives `false` if it could not                                               |

## Form

The fields of a document. Guide: [Forms](forms.md). All details: [Forms](https://vimutti77.github.io/kradat/api/forms.html)

|                            | What it does                                                                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getFields(pdf)`           | A list of all fields                                                                                                                                 |
| `fillForm(pdf, values)`    | Fill in several fields by their names. `null` clears one, and `undefined` leaves it as it is                                                         |
| `getFormValues(pdf)`       | The values of all fields, by their names, with `null` where nothing is chosen                                                                        |
| `setFormFonts(pdf, fonts)` | Set the fonts to use if that of a field does not have a letter                                                                                       |
| `getField(pdf, name)`      | A field of any kind, or `undefined`                                                                                                                  |
| `getTextField(pdf, name)`  | A field of this kind, or an error. Also `getCheckbox()`, `getRadioGroup()`, `getDropdown()`, `getListBox()`, `getButton()` and `getSignatureField()` |
| `flattenForm(pdf)`         | Make all fields a part of the pages                                                                                                                  |
| `parseFdf(file)`           | What a [button](forms.md#get-what-people-send) has sent, with the `values` for `fillForm()`                                                          |

### Fields

|                            | What it is                                                               |
| -------------------------- | ------------------------------------------------------------------------ |
| `field.value` ✎            | What is filled in. [What it can be](forms.md#kinds-of-fields)            |
| `field.name`               | The full name, such as `address.city`                                    |
| `field.type`               | `text`, `checkbox`, `radio`, `dropdown`, `list`, `button` or `signature` |
| `field.label` ✎            | The name that people see                                                 |
| `field.readOnly` ✎         | Whether viewers let nobody change it                                     |
| `field.required` ✎         | Whether it has to be filled in                                           |
| `field.places`             | Where it is: a list with a `page` and a `box`                            |
| `flattenField(pdf, field)` | Make it a part of the page                                               |
| `removeField(pdf, field)`  | Remove it                                                                |

Each kind has a type of its own, and some have more:

| Type                | What else it has                                                       |
| ------------------- | ---------------------------------------------------------------------- |
| `PdfTextField`      | `multiline`, `maxLength`, `comb`                                       |
| `PdfCheckbox`       | Nothing                                                                |
| `PdfRadioGroup`     | `options`: a list with a `value`. Where the buttons are is in `places` |
| `PdfDropdown`       | `options`: a list with a `value` and a `label`. `editable`             |
| `PdfListBox`        | `options`: as for dropdowns. `multiple`                                |
| `PdfButton`         | `text` ✎: what is written on it                                        |
| `PdfSignatureField` | `isSigned`: whether somebody has signed in it                          |

### Change a field

`updateField(field, changes)` changes what is in the table above, and more. TypeScript knows from the kind of the field
which of these it has:

|                        | For                        | What it can be                                                                                                  |
| ---------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `value`                | Text fields, dropdowns     | A text, or the `value` of an option                                                                             |
|                        | Check boxes                | `true` or `false`                                                                                               |
|                        | Radio groups               | The `value` of an option                                                                                        |
|                        | List boxes                 | The `value` of an option, or a list with several                                                                |
| `label`                | All                        | A text. With `null`, that is the name of the field                                                              |
| `readOnly`, `required` | All                        | `true` or `false`                                                                                               |
| `font`                 | All with text, and buttons | [A font](#options-for-text), or a list of them                                                                  |
| `fontSize`             | All but signature fields   | In points, or `"auto"` for one that fits                                                                        |
| `color`                | All but signature fields   | [A color](#drawing). For check boxes and radio groups, that of the sign                                         |
| `align`                | All with text              | `"left"`, `"center"` or `"right"`                                                                               |
| `text`                 | Buttons                    | What is written on it                                                                                           |
| `action`               | Buttons                    | [What it does](#adding-fields). With `null`, nothing                                                            |
| `stamp`                | Buttons, signature fields  | What `createStamp()` made, to show it instead of the text, or before somebody signs. With `null`, there is none |

With `null` as its `value`, a field is empty, and a check box is not checked. How a field looks cannot be read, because files
can have it in many ways.

### Adding fields

|                                                                           | What it adds                                                                                                                                                                                        |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `addTextField(pdf, { name, page, x, y, width, height }, options)`         | A field for text. Options: `value`, `multiline`, `password`, `maxLength`, `comb`                                                                                                                    |
| `addCheckbox(pdf, { name, page, x, y, width, height }, options)`          | A check box. Options: `value`, `mark`                                                                                                                                                               |
| `addRadioGroup(pdf, { name, options }, options)`                          | Radio buttons that belong together. Options: `value`, `mark`                                                                                                                                        |
| `addDropdown(pdf, { name, options, page, x, y, width, height }, options)` | A list that opens. Options: `value`, `editable`                                                                                                                                                     |
| `addListBox(pdf, { name, options, page, x, y, width, height }, options)`  | A list that is always open. Options: `value`, `multiple`                                                                                                                                            |
| `addButton(pdf, { name, page, x, y, width, height }, options)`            | A button. Options: `text`, `action`, `print`                                                                                                                                                        |
| `addSignatureField(pdf, { name, page }, options)`                         | A field to sign in. Options: `x`, `y`, `width` and `height`, without which nobody sees it                                                                                                           |
| `addFieldPlace(field, { page, x, y, width, height }, options)`            | [Another place](forms.md#one-field-at-several-places) for a field, which it gives. For a radio group, it also needs the `value` of one of the buttons. Options: `fontSize`, `color`, `align`, `tag` |

These options work for more than one of them:

| Option                                                           | For                                                                                                                          |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `label`                                                          | All. It is the name that people see                                                                                          |
| `readOnly`, `fontSize`, `color`, `fill`, `stroke`, `strokeWidth` | All but signature fields                                                                                                     |
| `required`                                                       | All but signature fields and buttons                                                                                         |
| `font`                                                           | Text fields, dropdowns, list boxes and buttons                                                                               |
| `align`                                                          | Text fields, dropdowns and list boxes                                                                                        |
| `tag`                                                            | All, in documents with [tags](accessibility.md). It is the one to put the field in. Each option of a radio group has its own |

- The first `options` are what people can choose from. For dropdowns and lists, each is a text or `{ value, label }`. For a
  radio group, each has a `value` and its place: `page`, `x`, `y`, `width` and `height`
- A `mark` is `check`, `cross`, `circle`, `square`, `diamond` or `star`
- An `action` is `{ url }` or a place such as `{ page, y }`, as for links, or one of `{ type: "SubmitForm", url, format, fields }`,
  `{ type: "ResetForm", fields }` and `{ type: "Print" }`. [What they do](forms.md#a-button)

## Fonts, images and measures

All details: [Fonts](https://vimutti77.github.io/kradat/api/fonts.html), and [Drawing](https://vimutti77.github.io/kradat/api/drawing.html) for images

|                                  | What it does                                                                                                                  |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `loadFont(file, options)`        | [Read a font file](drawing.md#fonts): TTF, OTF, TTC or WOFF. Options: `face` in a TTC file, `subset`                          |
| `getStandardFont(name)`          | One of the 14 standard fonts                                                                                                  |
| `findMissingLetters(font, text)` | The letters of a text that it does not have                                                                                   |
| `font.name`                      | Such as `NotoSans-Bold`                                                                                                       |
| `font.metrics`                   | `ascent`, `descent`, `lineGap`, `capHeight` and `xHeight`, in 1/1000 of the size                                              |
| `font.bytes`                     | The font file. Also `subset`                                                                                                  |
| `loadImage(file)`                | Read a JPEG or PNG file, to draw it often. A `PdfImage` has a `width` and a `height` in pixels, and `dpi` if the file says it |
| `mm(10)`, `inch(1)`              | Turn millimeters and inches into points                                                                                       |
| `Matrix`                         | For `transform` of a group: `translate()`, `scale()`, `rotate()`, `andThen()`, `inverse`, `apply()`, `applyToBox()`           |

The [standard fonts](drawing.md#standard-fonts) are `Helvetica`, `Helvetica-Bold`, `Helvetica-Oblique`,
`Helvetica-BoldOblique`, `Times-Roman`, `Times-Bold`, `Times-Italic`, `Times-BoldItalic`, `Courier`,
`Courier-Bold`, `Courier-Oblique`, `Courier-BoldOblique`, `Symbol` and `ZapfDingbats`.

## Errors

What a caller can cause is a `PdfError`. Its `code` tells the cases apart. All details: [Errors](https://vimutti77.github.io/kradat/api/errors.html)

| `code`           | What happened                                                 |
| ---------------- | ------------------------------------------------------------- |
| `invalid-file`   | The bytes are not a file of this kind, or too damaged to read |
| `password`       | The file needs a password, or that one is wrong               |
| `unsupported`    | Something that Kradat, the platform or PDF files cannot do    |
| `missing-glyph`  | The fonts do not have all letters of a text                   |
| `invalid-use`    | The call is not possible now, or not with these arguments     |
| `standard`       | The document does not follow a [standard](#standards)         |
| `tags`           | A [tag](accessibility.md) is where it cannot be               |
| `foreign-object` | Something belongs to another document, or to another page     |
| `too-large`      | Something is larger than allowed, such as unpacked data       |
| `network`        | A server did not answer as it should                          |

A new version can have more codes, and more kinds of other things that functions give, such as the `problems` of a signature. If you
`switch` over them, have a `default`.

A `missing-glyph` has the letters as its `text`, and so has an `unsupported` for letters that need a plugin. These two,
`standard`, `tags`, links in comments, most wrong values, and all errors of `saveImage()` are
[no reason to stop](documents.md#what-is-no-reason-to-stop) in production. The option `onError(error)` of `loadPdf()`,
`createPdf()`, `mergePdfs()` and `extractPages()` decides about them: throw the error, or go on. `onWarning(warning)` gets the
warnings, which go to the console without it.

## Signing

Guide: [Signatures](signatures.md). All details: [Signing](https://vimutti77.github.io/kradat/api/signing.html)

|                                                        | What it does                                                                                                                                                                                          |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sign(pdf, signer, options)`                           | Sign, and give the bytes of the file. Options: `field`, `reason`, `location`, `contact`, `date`, `timestamp`, [`level`](signatures.md#keep-signatures-checkable-for-years), `allowedChanges`, `fetch` |
| `timestampPdf(pdf, timestamp)`                         | Let a server confirm that the document was there at this time, and give the bytes of the file                                                                                                         |
| `extendSignatures(file, trustedCertificates, options)` | Keep signatures [checkable for years](signatures.md#keep-signatures-checkable-for-years). Options: `timestamp`, `level`, `date`, `password`, `fetch`, `onWarning`                                     |
| `loadP12(file, password)`                              | Make a signer from a `.p12` or `.pfx` file                                                                                                                                                            |
| `createSigner({ key, certificates })`                  | Make a signer from a key of Web Crypto, or from its bytes                                                                                                                                             |
| `parseCertificates(file)`                              | Parse a file with certificates                                                                                                                                                                        |

A `Certificate` has `name`, `issuerName`, `validFrom`, `validTo`, `serialNumber` and `bytes`, and
`isSameCertificate(one, other)` compares two of them. A `Signer` has `certificates`, an `algorithm` and `sign(data)`, so you can also
write your own.

These functions and `checkSignatures()` are asynchronous, except for `parseCertificates()` and `isSameCertificate()`. Nothing else
in Kradat is.

### Checking signatures

`checkSignatures(file, options)` gives a list of all signatures, the oldest one first. Options: `password`,
[`trustedCertificates` and `date`](signatures.md#find-out-who-it-was) to find out who it was, and
[`checkRevocation` and `fetch`](signatures.md#revoked-certificates) to find out if a certificate was revoked. Each
signature has:

|                                 | What it is                                                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `isIntact`                      | Whether nothing is wrong. That does not say [if the name is true](signatures.md#find-out-who-it-was)                                                        |
| `problems`                      | [What is wrong](signatures.md#what-can-be-wrong): `changed`, `later-changes`, `damaged`, `wrong-certificate`, `weak`, `unsupported`                         |
| `isTrusted`                     | Whether nothing is wrong, somebody in `trustedCertificates` vouches for the certificate, and nobody has revoked it                                          |
| `trustProblem`                  | [Why not](signatures.md#find-out-who-it-was): `unknown`, `expired`, `revoked`, `revocation-unknown`, `wrong-use`, `weak`, `unsupported`                     |
| `revocation`                    | [What authorities say](signatures.md#revoked-certificates) about the certificate: `good`, `revoked` or `unknown`                                            |
| `certificate`                   | Whose key it was made with                                                                                                                                  |
| `certificates`                  | All certificates that came with it                                                                                                                          |
| `date`                          | When it was made, as the signer says                                                                                                                        |
| `timestamp`                     | The date that a server has confirmed. It has the eight above as well                                                                                        |
| `type`                          | `signature`, or `timestamp` if a server has confirmed the date of the whole document                                                                        |
| `field`                         | The name of the field that it is in                                                                                                                         |
| `reason`, `location`, `contact` | What the signer says                                                                                                                                        |
| `allowedChanges`                | `nothing`, `forms` or `comments`, if it says so                                                                                                             |
| `laterChanges`                  | [What was changed after it](signatures.md#what-was-changed-after-it). The `type` is `signature`, `timestamp`, `field`, `comment`, `page`, `info` or `other` |
| `signedFile`                    | The file as it was signed                                                                                                                                   |

## Standards

Guides: [PDF/A](pdf-a.md) and [PDF/UA](accessibility.md#pdfua-check-it). All details: [Standards](https://vimutti77.github.io/kradat/api/standards.html)

|                                      | What it does                                                                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `setTargetStandards(pdf, standards)` | Have `savePdf()` add what they ask for, and look for what they do not allow. `pdf.standards` has those that were reached then |

The `standards` are a list of one kind of PDF/A, which is `PDF/A-2a`, `PDF/A-2b`, `PDF/A-2u`, `PDF/A-3a`, `PDF/A-3b` or
`PDF/A-3u`, and `PDF/UA-1`, or one of the two. `PDF/UA-1` also needs `pdf.info.title`
and `pdf.language`.

## Plugins

`loadPdf()` and `createPdf()` take a list of `plugins`. All details: [Plugins](https://vimutti77.github.io/kradat/api/plugins.html)

- [`@kradat/plugin-harfbuzz`](../packages/plugin-harfbuzz/README.md) writes Arabic, Khmer, Burmese, the scripts of
  India and others: `await harfbuzz()`
- [`@kradat/plugin-thai-break`](../packages/plugin-thai-break/README.md) makes line endings in Thai better:
  `thaiBreak(options)`, with more words to keep whole as the option `words`

A plugin of your own is an object with a `name`, and any of these:

|                      | What it does                                                               |
| -------------------- | -------------------------------------------------------------------------- |
| `findWords(text)`    | Divide text into words, for languages without spaces between them          |
| `createShaper(font)` | Turn text into glyphs, for writing systems that need more than Kradat does |
| `script`             | Which letters the two are for, such as `/\p{Script=Thai}/u`                |
| `imageDecoder`       | Read other image formats, with `canDecode(file)` and `decode(file)`        |

Packages that draw tell about wrong values with `reportError(canvas, error)`: an error during development, and a warning in
production. What is no mistake, but can look a little different, goes to `reportWarning(canvas, error)`, which is always a
warning. The option `outcome` of both says in the warning how it went on, such as `". It is left out"`.

## SVG files

Guide: [SVG files](drawing.md#svg-files)

|                                           | What it does                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `drawSvg(canvas, { svg, x, y }, options)` | Draw a file, or what `loadSvg()` gave, on a page, a group or a stamp, and give the box that it takes |
| `loadSvg(file)`                           | Read a file once, to draw it often. An `Svg` has a `width` and a `height`, in points                 |

The options are those of images, also `alt` and `tag`, and besides these `font`, `fonts` by the names that the file has
for them, and `color` for icons that have none.

## Variable fonts

For fonts with many looks in one file. Guide: [One file for many looks](drawing.md#one-file-for-many-looks)

|                                          | What it does                                                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `extractStaticFont(file, axes, options)` | Extract one look as a font file, as in `loadFont(extractStaticFont(file, { wght: 700 }))`. Option: `face` in a TTC file |
| `extractFontAxes(file, options)`         | The axes, which say what can be changed: a list with `tag`, `name`, `min`, `default` and `max` for each. Option: `face` |

## WOFF2 fonts

Guide: [Fonts of web pages](drawing.md#fonts-of-web-pages)

|                         | What it does                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------ |
| `decompressWoff2(file)` | Turn a WOFF2 file into one for `loadFont()`, as in `loadFont(decompressWoff2(file))` |

## The objects of a file

For what the functions above do not cover. You need to know how PDF files are made (ISO 32000). All details:
[Objects of a file](https://vimutti77.github.io/kradat/api/objects.html)

|               | What it is                                                                                                                                    |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `pdf.catalog` | The dictionary that everything hangs on                                                                                                       |
| `pdf.objects` | All objects: `add()`, `get()`, `set()`, `remove()`, `ref()`, `refOf()`, `numbers()`, `trailer`                                                |
| `page.dict`   | The object of a page. Attachments, layers, bookmarks, annotations and fields have a `dict` as well                                            |
| `page.ref`    | The reference to it. Layers, stamps and annotations have a `ref` as well                                                                      |
| `PdfDict`     | A dictionary: `get()`, `set()`, `has()`, `delete()`, and `name()`, `text()`, `number()`, `dict()`, `array()` and others for one kind of value |
| `PdfName`     | A name, from `PdfName.of("Page")`                                                                                                             |
| `PdfString`   | A string, from `PdfString.ofText()` or `PdfString.ofDate()`. Read it with `text` or `date`                                                    |
| `PdfStream`   | A `dict` with `data`. `decodeStream(stream, options)` unpacks it. Option: `maxSize`, in bytes                                                 |
| `PdfRef`      | A reference. Its `value` is the object                                                                                                        |

Null, booleans, numbers and arrays are those of JavaScript.

## Types

What functions take has types too, for functions of your own. Options have the name of their function, such as
`LoadPdfOptions`, `SavePdfOptions`, `AddPageOptions`, `DrawRectangleOptions` and `AddTextFieldOptions`. What functions need
has the name of what it is, such as `PlacedText`, `PlacedImage`, `Box`, `NamedFile` and `PlacedField`.
