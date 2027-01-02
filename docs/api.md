# API

This page lists all functions and objects of Kradat. The guides show how to use them.

The links named "All details" lead to a reference for each function: the type of every option, its default, and what
`null` does. Your editor shows the same information. On [the web site](https://vimutti77.github.io/kradat/api/), the
names in the tables link to the reference as well.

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

Objects contain data, and functions do things with them. You read `page.rotation`, and you call
`drawText(page, { text: "Hi", x: 50, y: 50 }, { fontSize: 24 })`. All functions take their parameters in the same order:

1. The object that the function works on, such as the page
2. What the function needs. If it needs only one thing, it takes that directly, as in `addLayer(pdf, "Notes")`
3. The options, which you can leave out

Bundlers remove the functions that your app does not use.

The tables show `options` only for functions that have some. Leave out the options that you do not need, or set them to
`undefined`. For most options, `null` is [a wrong value](documents.md#errors-in-development-and-production).

Names without `()` are properties, which you can only read. To change a property marked with ✎, use [the function with
`update`](#change-what-is-there) for its object.

The examples in all guides import everything as `k`, so that your editor lists all functions after `k.`:

```ts
import * as k from "kradat";

const pdf = k.createPdf();
```

`import { createPdf } from "kradat"` works as well, and makes no difference to the size of your app. This page shows the
names without `k.`.

## Change what is there

You read a value as a property, and change it with a function, under the same name:

```ts
import * as k from "kradat";

const pdf = k.loadPdf(file);
const [page] = pdf.pages;

console.log(page.rotation, pdf.info.title, pdf.info.author);

k.updatePage(page, { rotation: 90 });
k.updateInfo(pdf, { title: "Water bill", author: null });
```

- **Values that you leave out**, or that are `undefined`, stay as they are. The document above keeps its `subject`
- **Lists** are replaced as a whole. To add something to a list, include the old entries:
  `updateInfo(pdf, { keywords: [...pdf.info.keywords, "water"] })`
- **`null` removes a value**, where it can be missing. The document above no longer has an `author`. An empty string is
  a normal text, and `false` is only for settings that are on or off
- **To restore an old value**, write it back. If it may have been missing, write `title: before ?? null`, because
  `undefined` changes nothing. Dates of a document lose their milliseconds in the file. A link to another PDF file has no
  `target` that you can restore, so there is a warning if you replace it
- **To copy values from another object**, pass them directly, as in `updateInfo(copy, pdf.info)`. Values that the other
  object does not have stay as they are
- **Wrong values** are an error during development, and nothing is changed. In production, they are
  [reported](documents.md#errors-in-development-and-production), and everything else is changed. A wrong `value` of a field is
  always an error

|                                         | What it changes                                                                                                      |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `updatePdf(pdf, changes)`               | `language`, `direction`, `pageLabels`                                                                                |
| `updateInfo(pdf, changes)`              | The properties of `pdf.info`: `title`, `author`, `subject`, `keywords`, `creator`, `producer`, `created`, `modified` |
| `updatePage(page, changes)`             | `rotation`, `mediaBox`, `cropBox`, `bleedBox`, `trimBox`, `artBox`                                                   |
| `updateBookmark(bookmark, changes)`     | `title`, `target`, `bold`, `italic`, `color`, `open`                                                                 |
| `updateLayer(layer, changes)`           | `name`, `visible`, `print`, `locked`                                                                                 |
| `updateAnnotation(annotation, changes)` | `contents`, `author`, `visible`, and the `target` of a link                                                          |
| `updateField(field, changes)`           | `value`, `label`, `readOnly`, `required`, and [more for each type](#change-a-field)                                  |

`setInfoEntry()`, `setFormFonts()` and `setTargetStandards()` set things that are not properties. Like every function
with `set`, they replace the old value completely. `updateXmpProperties()` keeps the properties that you leave out.

## Document

Most functions take a `PdfDocument` as `pdf`. Guide: [Documents and pages](documents.md). All details:
[Document](https://vimutti77.github.io/kradat/api/document.html)

### Open and save

|                             | What it does                                                                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `loadPdf(file, options)`    | Open a file. Options: `password`, `autoTag`, `linkStyle`, `plugins`, [`onError`, `onWarning`](#errors)                                                           |
| `createPdf(options)`        | Start a document without pages. Options: `tagged`, `autoTag`, `linkStyle`, `plugins`, [`onError`, `onWarning`](#errors)                                          |
| `mergePdfs(files, options)` | Merge several files or documents into one. Options: `continuePageLabels`, `mergeFields`, `keepTags`, `keepPieceInfo`, and those of `createPdf()` except `tagged` |
| `savePdf(pdf, options)`     | Get the bytes of the file. Options: `incremental`, `objectStreams`                                                                                               |
| `pdf.canSaveIncrementally`  | Whether changes can be added at the end of the original file                                                                                                     |
| `protectPdf(pdf, options)`  | Set `userPassword`, `ownerPassword`, `permissions`, `algorithm`, `plainMetadata` (not with `rc4-128`)                                                            |
| `unprotectPdf(pdf)`         | Remove the password and the permissions                                                                                                                          |
| `pdf.protection`            | The `permissions`, and `isOwner`. `undefined` without protection                                                                                                 |
| `pdf.isSigned`              | Whether the document has a signature                                                                                                                             |
| `pdf.version`               | The PDF version of the file, such as `1.7`                                                                                                                       |
| `pdf.standards`             | The standards that the file declares, such as `PDF/A-3u`. [`setTargetStandards()`](#standards) checks them                                                       |

The `permissions` are `print`, `printHighQuality`, `modify`, `copy`, `annotate`, `fillForms`,
`accessibility` and `assemble`. The `algorithm` is `aes-256`, `aes-128` or `rc4-128`.

### Pages

|                                       | What it does                                                                                                                                                                                                                 |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pdf.pages`                           | All pages                                                                                                                                                                                                                    |
| `addPage(pdf, options)`               | Add an empty page. Options: `size`, `landscape`, `rotation`, `at`, `shiftPageLabels`                                                                                                                                         |
| `removePage(pdf, page)`               | Remove a page                                                                                                                                                                                                                |
| `movePage(pdf, { page, to })`         | Move a page. `to` is its new place in `pdf.pages`                                                                                                                                                                            |
| `addPagesFrom(pdf, other, options)`   | Copy pages of another document. Options: `pages`, `at`, `keepBookmarks`, `continuePageLabels`, `mergeFields`, `keepPieceInfo`                                                                                                |
| `extractPages(pdf, [0, 1], options)`  | Make a new document from some of the pages. Options: `keepPageLabels`, `keepTags`, `keepViewerPreferences`, `keepOutputIntents`, `keepPieceInfo`, and those of `createPdf()` except `tagged`. They default to those of `pdf` |
| `pdf.pageLabels` ✎                    | [How viewers number pages](documents.md#number-the-pages): `from`, `style`, `prefix`, `start`                                                                                                                                |
| `redact(pdf, areas, options)`         | [Remove](documents.md#redact-black-out-names-and-numbers) what `findText()` found, permanently. Options: `fill`, `text`, `font`, `fontSize`, `color`, `align`                                                                |
| `layoutText(pdf, text, options)`      | Measure text before you draw it. Options: those of [text](#options-for-text)                                                                                                                                                 |
| `createStamp(pdf, { width, height })` | Create a drawing that you can use many times. [Draw](#drawing) on it as on a page                                                                                                                                            |
| `flattenPdf(pdf)`                     | Turn form fields and annotations into page content, except links and files. Returns the comments that Kradat cannot draw                                                                                                     |

`addPagesFrom()` returns the new `pages`, and everything that got another name: `renamedFields` and
`renamedAttachments`, each with `from` and `to`. `mergePdfs()` and `extractPages()` give a warning instead. With
`mergeFields: true`, fields with the same name [become one field](documents.md#merge-and-split), if they have the same
type and value.

The options for page labels:

- `style` is `Decimal`, `LowerRoman`, `UpperRoman`, `LowerAlpha`, `UpperAlpha` or `None`
- `continuePageLabels: true` continues the numbers of the page before, for pages of another document
- `shiftPageLabels: true` adds one to the numbers of all pages after a new page. By default, they stay as they are
- `keepPageLabels: false` numbers extracted pages from 1

A `size` is `a0` to `a6`, `b4`, `b5`, `letter`, `legal`, `tabloid`, or `{ width, height }`.

### Information

`pdf.info` is a `PdfInfo`.

|                                        | What it is                                                                                                                             |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `pdf.language` ✎                       | The language of the text, such as `en-US`                                                                                              |
| `pdf.direction` ✎                      | `ltr`, or `rtl` for [right to left](drawing.md#right-to-left-text)                                                                     |
| `pdf.info.title` ✎                     | Also `author`, `subject`, `keywords`, `creator` and `producer`                                                                         |
| `pdf.info.created` ✎                   | A `Date`. Also `modified`                                                                                                              |
| `getInfoEntry(pdf, name)`              | Any other entry. `setInfoEntry(pdf, { name, value })` sets it, or removes it if the `value` is `null`                                  |
| `getXmpProperties(pdf, namespace)`     | The properties of a standard such as [Factur-X](pdf-a.md#invoices-for-people-and-computers)                                            |
| `updateXmpProperties(pdf, properties)` | Change them. Takes `namespace`, `prefix`, `description` and `values`. Properties that are not in `values` stay, and `null` removes one |

The value of a property is a string, or a list of strings. If a property has a text for each language, you get the default
one. Properties with parts of their own, such as the history that design programs write, are left out, with a warning.

**The standard properties of a file** are read-only here, such as `creator` in the namespace `http://purl.org/dc/elements/1.1/`,
which has all authors. To change them, use `updateInfo()` and `setTargetStandards()`. `pdf.info.author` is one string, also for
several authors, because a PDF file has one entry for all of them.

### Bookmarks

Each is a `PdfBookmark`.

|                                    | What it does                                                                                                                                          |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getBookmarks(pdf)`                | The bookmarks at the top level                                                                                                                        |
| `addBookmark(pdf, title, options)` | Add a bookmark at the top level. Pass a bookmark instead of `pdf` to add one below it. Options: `target`, `open`, `before`, `bold`, `italic`, `color` |
| `bookmark.children`                | The bookmarks below it                                                                                                                                |
| `bookmark.title` ✎                 | The text                                                                                                                                              |
| `bookmark.open` ✎                  | Whether viewers show the bookmarks below it                                                                                                           |
| `bookmark.target` ✎                | What it opens: `{ url }`, or a place with its `page`, `x`, `y`, `fit` and `zoom`                                                                      |
| `bookmark.bold` ✎                  | Also `italic` ✎ and `color` ✎                                                                                                                         |
| `removeBookmark(pdf, bookmark)`    | Remove it, and all bookmarks below it                                                                                                                 |

The `target` is `{ url }`, or `{ page }` with `x`, `y`, [`fit`](documents.md#bookmarks) and `zoom`. A bookmark without a
`target` is a heading for the bookmarks below it.

### Attachments

Each is a `PdfAttachment`.

|                                               | What it does                                                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getAttachments(pdf)`                         | The attached files, sorted by name                                                                                                                |
| `addAttachment(pdf, { name, data }, options)` | Attach a file. If the name is already taken, the file gets another one. Options: `mimeType`, `description`, `relationship`, `created`, `modified` |
| `getAttachment(pdf, name)`                    | The file with this `name`, or `undefined`. If several files have the name, you get one of them                                                    |
| `removeAttachment(pdf, file)`                 | Remove a file, by its name or its object from `getAttachments()`                                                                                  |
| `attachment.data`                             | The bytes. An attachment also has a `name`, and the options from above                                                                            |

### Layers

Each is a `PdfLayer`.

|                                | What it does                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `getLayers(pdf)`               | All layers                                                                                                              |
| `addLayer(pdf, name, options)` | Add a layer, for the option `layer` of [`drawGroup()`](#drawing). Options: `visible`, `print`, `locked`                 |
| `getLayer(pdf, name)`          | The layer with this name, or `undefined`                                                                                |
| `layer.name` ✎                 | Also `visible`, `print` and `locked`                                                                                    |
| `flattenLayers(pdf, options)`  | [Remove hidden layers](drawing.md#remove-hidden-layers), and turn the others into page content. Options: `layers`, `as` |

### Tags

Tags tell screen readers what the parts of a page are. Each is a `PdfTag`. Guide: [Tags for screen
readers](accessibility.md)

|                     | What it does                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `pdf.tagged`        | Whether the document has tags                                                                                          |
| `pdf.tags`          | The tag that contains all others                                                                                       |
| `addTag(tag, name)` | Add a tag inside this one, and pass it as the option `tag`. The name can also be `{ name, … }`, with the options below |
| `tag.name`          | The name, such as `P`                                                                                                  |

Options of a tag: `language`, `numbering` for `L`, `scope` for `TH`, and `colSpan` and `rowSpan` for `TH` and `TD`.

## Page

You get a `PdfPage` from `pdf.pages` or `addPage(pdf)`. Positions are measured from the top left corner of the visible
page, in points of 1/72 inch. All details: [Page](https://vimutti77.github.io/kradat/api/page.html)

|                               | What it is                                                                                                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page.width`                  | The width of the visible page, after rotation. Also `height`                                                                                               |
| `page.label`                  | The page number that viewers show, such as `iv`. `updatePdf()` changes it                                                                                  |
| `page.rotation` ✎             | `0`, `90`, `180` or `270`                                                                                                                                  |
| `page.background`             | A canvas behind the page content, such as for a letterhead                                                                                                 |
| `redact(page, area, options)` | [Remove everything](documents.md#redact-black-out-names-and-numbers) in an area permanently. Options: `fill`, `text`, `font`, `fontSize`, `color`, `align` |
| `page.cropBox` ✎              | The visible part. Also `mediaBox`, `bleedBox`, `trimBox` and `artBox`, all with `y` going up                                                               |
| `page.matrix`                 | Converts positions into the coordinates of the PDF file                                                                                                    |

### Drawing

You can draw on pages, `page.background`, groups and stamps (`PdfStamp`). The type for all of them is `Canvas`. Guide:
[Drawing](drawing.md). All details: [Drawing](https://vimutti77.github.io/kradat/api/drawing.html)

|                                                           | What it draws                                                                                                     |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `drawText(canvas, { text, x, y }, options)`               | A text. Options: [see below](#options-for-text). Instead of `text`, you can pass the `layout` from `layoutText()` |
| `drawTable(canvas, { rows, x, y }, options)`              | A table. Options: [see below](#options-for-tables)                                                                |
| `drawRectangle(canvas, { x, y, width, height }, options)` | A rectangle. Options: `radius` for rounded corners                                                                |
| `drawEllipse(canvas, { x, y, radius }, options)`          | A circle around `x` and `y`, or an ellipse with `radiusX` and `radiusY` instead                                   |
| `drawLine(canvas, { from, to }, options)`                 | A line. Both ends have an `x` and a `y`                                                                           |
| `drawPath(canvas, path, options)`                         | The path of an SVG. Options: `x`, `y`, `scale`, `fillRule`                                                        |
| `drawImage(canvas, { image, x, y }, options)`             | The bytes of an image, or a `PdfImage`. Options: `width`, `height`, `fit`                                         |
| `drawStamp(canvas, { stamp, x, y }, options)`             | A stamp from `createStamp()`. Options: as for images                                                              |
| `drawPage(canvas, { page, x, y }, options)`               | The content of another page. Options: as for images                                                               |
| `drawGroup(canvas, options, draw)`                        | Several things together. Options: `x`, `y`, `scale`, `transform`, `clip`, `clipRule`, `mask`, `isolate`, `layer`  |
| `layoutText(canvas, text, options)`                       | Nothing. It measures a text                                                                                       |

These options work for more than one of them:

| Option                                                                     | For                                                                              |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `opacity`, `blend`                                                         | Everything except tables                                                         |
| `tag`, `alt`                                                               | Everything, in documents with [tags](accessibility.md). A table has only a `tag` |
| `rotate`                                                                   | Everything except lines and tables. In degrees, clockwise around `x` and `y`     |
| `fill`                                                                     | Rectangles, ellipses and paths. A color, gradient or pattern                     |
| `stroke`, `strokeWidth`, `dash`, `dashOffset`, `cap`, `join`, `miterLimit` | Rectangles, ellipses, paths and lines                                            |

For options that a table does not have, draw the table in a `drawGroup()`.

A color is `"#f00"`, `"#ff0000"`, `{ gray }`, `{ rgb }` or `{ cmyk }`, with numbers from 0 to 1.

`fill`, `stroke` and the `color` of text can also be a [gradient](drawing.md#gradients): `{ linear, angle }` or
`{ radial, to }`. `linear` and `radial` are lists of colors, or of `{ color, at, opacity }`, where `at` is the position
from 0 to 1.

- `angle` is in degrees, clockwise from the top. It defaults to 180, which is down
- `to` is `"sides"` or `"corners"`, and defaults to `"sides"`
- `focus` is the place where a `radial` gradient starts: `{ x, y }`, from -1 for the left or the top to 1 for the right
  or the bottom

A [pattern](drawing.md#patterns) is `{ pattern, width, height, x, y }`: a drawing that repeats. `pattern` is a function
that gets a canvas to draw on, as in `drawGroup()`.

### Options for text

| Option                       | What it does                                                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `baseline`                   | With `true`, `y` is the baseline of the first line, and not its top                                                                        |
| `font`                       | A `Font`, the name of a standard font, or a list of them. Defaults to `"Helvetica"`                                                        |
| `fontSize`                   | In points. Defaults to 12                                                                                                                  |
| `color`                      | A color or a gradient. Defaults to black                                                                                                   |
| `width`                      | The width at which lines break                                                                                                             |
| `height`, `maxLines`         | The space for the text. The part that does not fit comes back as `rest`                                                                    |
| `ellipsis`                   | End the text with "…" if it does not fit                                                                                                   |
| `align`                      | `left`, `center`, `right` or `justify`. With a `width`, `rtl` text defaults to `right`                                                     |
| `direction`                  | `ltr` or `rtl`. By default, the first letter of each paragraph decides                                                                     |
| `lineHeight`                 | The distance between lines, as a multiple of the font size                                                                                 |
| `letterSpacing`              | Space to add between letters, in points                                                                                                    |
| `underline`, `strikethrough` | Lines under and through the text                                                                                                           |
| `outline`                    | A line around the letters, with the options for lines. With `hollow`, only the line                                                        |
| `rise`                       | How far to move the text up, in points                                                                                                     |
| `features`                   | OpenType features of the font, such as `{ tnum: true }` for digits of the same width                                                       |
| `link`                       | Makes the text a link to `{ url }`, or to `{ page }` with `x`, `y`, `fit` or `zoom`                                                        |
| `linkStyle`                  | How links look: `"auto"` for blue and underlined, `false` for the look of the other text, or your own look, such as `{ color, underline }` |

A text can be a list, with `{ text, … }` for parts that look different. These parts can have `font`, `fontSize`,
`color`, `underline`, `strikethrough`, `letterSpacing`, `outline`, `rise`, `features` and `link`.

`drawText()` and `layoutText()` return the `width`, `height`, `lines` and `rest` of the text. A line has its `text`,
`x`, `y`, `width`, `height` and `baseline`, and its `fragments`, which are the parts with the same look.

### Options for tables

| Option                        | What it does                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `width`                       | The width of the table. Defaults to what the cells need, up to the right side of the page                                |
| `height`                      | The space for the table. Rows that do not fit come back as `rest`                                                        |
| `columns`                     | For each column a `width`, a `tag`, and [how its cells look](#cells-of-a-table)                                          |
| `head`                        | The header rows, which are repeated on each page                                                                         |
| `headStyle`                   | The look of the head. It is bold, unless you set a `font` for it or for the table                                        |
| `foot`                        | The rows at the end, such as a total. They appear once                                                                   |
| `footStyle`                   | The look of the foot. It is bold, like the head                                                                          |
| `repeatFoot`                  | Whether the foot is repeated at the end of each page. Defaults to `false`                                                |
| `padding`                     | The space around the content of a cell, as a number or as `{ x, y }`. Defaults to `{ x: 6, y: 4 }`                       |
| `verticalAlign`               | The position of the content in rows that are higher than it: `top`, which is the default, `middle` or `bottom`           |
| `minHeight`                   | The minimum height of each row. Defaults to one line of text                                                             |
| `stripe`                      | The color of every other row, or a gradient                                                                              |
| `lines`                       | `grid`, `rows`, `head` for a single line below the head, or `false`. Defaults to `grid`                                  |
| `stroke`, `strokeWidth`       | The color and the width of the lines. Defaults to `#ccc` and 0.5                                                         |
| `splitRows`                   | Whether to split rows at the end of a page. Defaults to `false`, which only splits rows that are too high for a page     |
| `tag`                         | The tag [for screen readers](accessibility.md#tables). Defaults to `Table`                                               |
| `font`, `fontSize`, `color` … | The look of the text in all cells, including `lineHeight`, `direction` and `linkStyle`, [as for text](#options-for-text) |

`drawTable()` returns the `width` and `height` of the table, its `columns` with `x` and `width`, its `rows` with `y` and
`height`, and the `rest`.

### Cells of a table

A cell is a text, a number, `null` for an empty one, or an object:

| Option                                     | What it does                                                                                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`                                     | A text as for `drawText()`, or a number                                                                                                       |
| `draw`                                     | `(cell, width) => …` draws the content of the cell. The row becomes as high as the drawing                                                    |
| `colSpan`, `rowSpan`                       | The number of columns and rows that the cell covers                                                                                           |
| `link`                                     | Makes the text a link                                                                                                                         |
| `tag`                                      | `TH` or `TD`, for screen readers                                                                                                              |
| `align`, `verticalAlign`                   | The position of the text. `align` defaults to `left`, or to `right` for right-to-left text. `verticalAlign` defaults to `top`                 |
| `fill`                                     | The color of the area, or a gradient                                                                                                          |
| `minHeight`                                | The minimum height of its row                                                                                                                 |
| `lines`                                    | [Which sides have a line](drawing.md#lines-and-totals), as `true`, `false`, or `{ top, right, bottom, left }`. Defaults to those of the table |
| `font`, `fontSize`, `color`, `underline` … | The look of the text, [as for parts of a text](#options-for-text)                                                                             |

`columns`, `headStyle` and `footStyle` also take the options from `align` on.

### Reading text

Guide: [Reading text](reading-text.md). All details: [Reading](https://vimutti77.github.io/kradat/api/reading.html)

|                                 | What it does                                                                                                            |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `extractText(page, options)`    | Extract the text of a page: a `PageText`. Option: `detectColumns`                                                       |
| `findText(pdf, query, options)` | Find a text or a regular expression on all pages, on one `page`, or in a `PageText`. Options: `matchCase`, `wholeWords` |
| `extractTextIn(text, area)`     | The text of a `PageText` in a box, or in a match                                                                        |

A match has a `text`, a `box`, and `quads` with one part for each line. If you search a document or a page, it also has
the `page`.

With [`detectColumns: false`](reading-text.md#columns-and-tables), all text at the same height is one line, as in a table.

A `PageText` has:

|              | What it is                                                                                        |
| ------------ | ------------------------------------------------------------------------------------------------- |
| `text.text`  | All text of the page                                                                              |
| `text.lines` | The lines. Each has `text`, `box`, `quad`, and `spans`, which also have `fontName` and `fontSize` |

A `box` has `x`, `y`, `width` and `height`. A `quad` has four corners, for rotated text.

### Reading images

`extractImages(page)` returns a list of `PageImage`. Guide: [Images](reading-text.md#images)

|                             | What it is                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------- |
| `saveImage(image, options)` | A file with `data`, a `type` such as `image/png`, and an `extension` such as `png` |
| `image.width`               | In pixels. Also `height`                                                           |
| `image.box`                 | The position on the page. Also `quad`, with the corners                            |
| `image.ref`                 | The same in every place that shows this image                                      |

The file is a JPEG or a PNG that looks like the image on the page. If Kradat cannot read an image, there is [an error
during development](documents.md#errors-in-development-and-production). In production, there is a warning, and you get `undefined`,
or the file as it is in the document. `maxPixels` changes [how large images can be](reading-text.md#images).

`saveImage(image, { keepOriginal: true })` returns JPEG and JPEG 2000 files [exactly as they are in the
document](reading-text.md#the-original-files). Transparency is then in a second file, `mask`. If `isInverted` is `true`,
other programs show the file as a negative.

`attachColorProfile` sets how much of the [color profile](reading-text.md#color-profiles) the file contains: `"full"`,
which is the default, `"compact"` or `false`.

The first corner of the `quad` is the top left corner of the image itself, even if the image is rotated. The others
follow clockwise.

### Annotations

Annotations lie on top of a page, such as links and comments. Each is a `PdfAnnotation`. Links are a `PdfLink`, and
marked text is a `PdfTextMarkup`. The `type` tells them apart, also in TypeScript: `target` is only available after a
check such as `annotation.type === "Link"`. Guide: [Links and comments](annotations.md). All details:
[Annotations](https://vimutti77.github.io/kradat/api/annotations.html)

|                                                                  | What it does                                                                                                                            |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `getAnnotations(page)`                                           | All annotations of the page                                                                                                             |
| `addLink(page, { area, target }, options)`                       | Add a link to `{ url }`, or to `{ page }` with `x`, `y`, `fit` and `zoom`. Options: `contents`, `tag`                                   |
| `addMarkup(page, area, options)`                                 | Highlight text. Options: `style`, `color`                                                                                               |
| `addNote(page, { contents, x, y }, options)`                     | Add an icon that opens a text. Options: `color`                                                                                         |
| `addFileAnnotation(page, { name, data, x, y }, options)`         | Add a file as a paper clip. Options: `color`, and `mimeType`, `description` and others as for [attachments](#attachments)               |
| `addTextBoxAnnotation(page, { text, x, y }, options)`            | Add a text on the page. Options: `width`, `height`, `padding`, `fill`, `stroke`, `strokeWidth`, and those for [text](#options-for-text) |
| `addLineAnnotation(page, { from, to }, options)`                 | Add a line. Options: `start` and `end`, such as arrows, `stroke`, `strokeWidth`, `dash`, and a `fill` for these ends                    |
| `addRectangleAnnotation(page, { x, y, width, height }, options)` | Add a rectangle. Options: `stroke`, `strokeWidth`, `dash`, `fill`                                                                       |
| `addEllipseAnnotation(page, { x, y, radius }, options)`          | Add a circle or an ellipse around `x` and `y`, with a `radius`, or `radiusX` and `radiusY`. Options as for a rectangle                  |
| `addPolyLineAnnotation(page, points, options)`                   | Add a line that goes through all these points. Options as for `addLineAnnotation()`                                                     |
| `addPolygonAnnotation(page, points, options)`                    | Add an area with these corners. Options as for a rectangle                                                                              |
| `addInkAnnotation(page, lines, options)`                         | Add lines that somebody drew, each as a list of points                                                                                  |
| `addStampAnnotation(page, { stamp, x, y }, options)`             | Add a stamp from `createStamp()`. Options: `width`, `height`, `fit`                                                                     |
| `flattenAnnotations(page)`                                       | Turn them into page content, except links and files. Returns those that Kradat cannot draw                                              |

All comments also take `author` and `opacity`, and all except text boxes take `contents`. In documents with
[tags](accessibility.md), `tag` is the tag that the comment belongs to.

|                                       | What it is                                                                                                     |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `annotation.type`                     | The type, such as `Link`, `Highlight`, `StrikeOut` or `Stamp`. A note is `Text`, and a text box is `FreeText`  |
| `annotation.contents` ✎               | The text of a comment, or of a text box                                                                        |
| `annotation.author` ✎                 | Who wrote it                                                                                                   |
| `annotation.visible` ✎                | Whether viewers show it                                                                                        |
| `annotation.box`                      | The position on its `page`. For rectangles and ellipses, this leaves out the outer half of their line          |
| `annotation.quads`                    | The marked areas, one for each line of text. So you can pass an annotation to `extractTextIn()` and `redact()` |
| `annotation.created`                  | Also `modified`                                                                                                |
| `annotation.color`                    | The color of a note, a mark, or the text of a text box                                                         |
| `annotation.stroke`                   | The color of a line, or of the line around a shape. `fill` is the color of the area                            |
| `annotation.replies`                  | The replies to a comment. `replyTo` is the comment that a reply belongs to                                     |
| `addReply(annotation, text, options)` | Add a reply. Options: `author`                                                                                 |
| `annotation.file`                     | Its `name` and `data`. Only for files                                                                          |
| `annotation.target` ✎                 | What it opens: `{ url }`, or a place with its `page`. Only for links                                           |
| `removeAnnotation(page, annotation)`  | Remove it                                                                                                      |
| `flattenAnnotation(page, annotation)` | Turn it into page content. Returns `false` if Kradat cannot draw it                                            |

## Form

The form contains the fields of a document. Guide: [Forms](forms.md). All details:
[Forms](https://vimutti77.github.io/kradat/api/forms.html)

|                            | What it does                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getFields(pdf)`           | All fields, on all pages                                                                                                                                                  |
| `fillForm(pdf, values)`    | Fill in several fields by their names. `null` clears one, and `undefined` leaves it as it is                                                                              |
| `getFormValues(pdf)`       | The values of all fields, by their names, with `null` where nothing is chosen                                                                                             |
| `setFormFonts(pdf, fonts)` | Set the fonts for letters that the font of a field does not have                                                                                                          |
| `getField(pdf, name)`      | A field of any type, or `undefined`                                                                                                                                       |
| `getTextField(pdf, name)`  | A field of this type. Throws an error if there is none. Also `getCheckbox()`, `getRadioGroup()`, `getDropdown()`, `getListBox()`, `getButton()` and `getSignatureField()` |
| `flattenForm(pdf)`         | Turn all fields into page content                                                                                                                                         |
| `parseFdf(file)`           | Read what a [button](forms.md#receive-submitted-forms) sent. Returns the `values` for `fillForm()`                                                                        |

### Fields

|                            | What it is                                                               |
| -------------------------- | ------------------------------------------------------------------------ |
| `field.value` ✎            | The value. [It depends on the type](forms.md#field-types)                |
| `field.name`               | The full name, such as `address.city`                                    |
| `field.type`               | `text`, `checkbox`, `radio`, `dropdown`, `list`, `button` or `signature` |
| `field.label` ✎            | The name that people see                                                 |
| `field.readOnly` ✎         | Whether viewers prevent changes                                          |
| `field.required` ✎         | Whether it has to be filled in                                           |
| `field.places`             | All places of the field, each with a `page` and a `box`                  |
| `flattenField(pdf, field)` | Turn it into page content                                                |
| `removeField(pdf, field)`  | Remove it                                                                |

Each kind of field has its own type, and some have more properties:

| Type                | What else it has                                                                  |
| ------------------- | --------------------------------------------------------------------------------- |
| `PdfTextField`      | `multiline`, `maxLength`, `comb`                                                  |
| `PdfCheckbox`       | Nothing                                                                           |
| `PdfRadioGroup`     | `options`: a list, each with a `value`. `places` has the positions of the buttons |
| `PdfDropdown`       | `options`: a list, each with a `value` and a `label`. Also `editable`             |
| `PdfListBox`        | `options`: as for dropdowns. Also `multiple`                                      |
| `PdfButton`         | `text` ✎: the text on the button                                                  |
| `PdfSignatureField` | `isSigned`: whether somebody signed in this field                                 |

### Change a field

`updateField(field, changes)` changes the properties with ✎, and more. You can only choose the others, such as `maxLength` or
`options`, when you add the field. TypeScript only allows the changes that fit the type of the field:

|                        | For                        | What it can be                                                                                                                               |
| ---------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `value`                | Text fields, dropdowns     | A text, or the `value` of an option                                                                                                          |
|                        | Check boxes                | `true` or `false`                                                                                                                            |
|                        | Radio groups               | The `value` of an option                                                                                                                     |
|                        | List boxes                 | The `value` of an option, or a list with several                                                                                             |
| `label`                | All                        | A string. With `null`, viewers show the name of the field                                                                                    |
| `readOnly`, `required` | All                        | `true` or `false`                                                                                                                            |
| `font`                 | All with text, and buttons | [A font](#options-for-text), or a list of them                                                                                               |
| `fontSize`             | All but signature fields   | In points, or `"auto"` for the largest size that fits                                                                                        |
| `color`                | All but signature fields   | [A color](#drawing). For checkboxes and radio groups, the color of the mark                                                                  |
| `align`                | All with text              | `"left"`, `"center"` or `"right"`                                                                                                            |
| `text`                 | Buttons                    | The text on the button                                                                                                                       |
| `action`               | Buttons                    | [What it does](#adding-fields). With `null`, nothing                                                                                         |
| `stamp`                | Buttons, signature fields  | A stamp from `createStamp()`. A button shows it instead of the text, and a signature field shows it before somebody signs. `null` removes it |

With `value: null`, a field is empty, and a checkbox is not checked. You cannot read the look of a field, because files
can store it in many ways.

### Adding fields

|                                                                           | What it adds                                                                                                                                                                                            |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `addTextField(pdf, { name, page, x, y, width, height }, options)`         | A field for text. Options: `value`, `multiline`, `password`, `maxLength`, `comb`                                                                                                                        |
| `addCheckbox(pdf, { name, page, x, y, width, height }, options)`          | A check box. Options: `value`, `mark`                                                                                                                                                                   |
| `addRadioGroup(pdf, { name, options }, options)`                          | Radio buttons that belong together. Options: `value`, `mark`                                                                                                                                            |
| `addDropdown(pdf, { name, options, page, x, y, width, height }, options)` | A list that opens. Options: `value`, `editable`                                                                                                                                                         |
| `addListBox(pdf, { name, options, page, x, y, width, height }, options)`  | A list that is always open. Options: `value`, `multiple`                                                                                                                                                |
| `addButton(pdf, { name, page, x, y, width, height }, options)`            | A button. Options: `text`, `action`, `print`                                                                                                                                                            |
| `addSignatureField(pdf, { name, page }, options)`                         | A field to sign in. Options: `x`, `y`, `width` and `height`. Without them, the field is not visible                                                                                                     |
| `addFieldPlace(field, { page, x, y, width, height }, options)`            | [Another place](forms.md#show-one-field-in-several-places) for a field. Returns the place. For a radio group, also pass the `value` of one of the buttons. Options: `fontSize`, `color`, `align`, `tag` |

These options work for more than one of them:

| Option                                                           | For                                                                                                                           |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `label`                                                          | All. The name that people see                                                                                                 |
| `readOnly`, `fontSize`, `color`, `fill`, `stroke`, `strokeWidth` | All but signature fields                                                                                                      |
| `required`                                                       | All but signature fields and buttons                                                                                          |
| `font`                                                           | Text fields, dropdowns, list boxes and buttons                                                                                |
| `align`                                                          | Text fields, dropdowns and list boxes                                                                                         |
| `tag`                                                            | All, in documents with [tags](accessibility.md). The tag that the field belongs to. For a radio group, set it for each option |

- The first `options` are the choices. For dropdowns and lists, each is a string or `{ value, label }`. For a radio
  group, each has a `value` and a place: `page`, `x`, `y`, `width` and `height`
- A `mark` is `check`, `cross`, `circle`, `square`, `diamond` or `star`
- An `action` is `{ url }`, or a place such as `{ page, y }`, as for links. It can also be
  `{ type: "SubmitForm", url, format, fields }`, `{ type: "ResetForm", fields }` or `{ type: "Print" }`. [What they
  do](forms.md#add-a-button)

## Fonts, images and measures

All details: [Fonts](https://vimutti77.github.io/kradat/api/fonts.html), and [Drawing](https://vimutti77.github.io/kradat/api/drawing.html) for images

|                                  | What it does                                                                                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `loadFont(file, options)`        | [Read a font file](drawing.md#fonts): TTF, OTF, TTC or WOFF. Options: `face` in a TTC file, `subset`                                           |
| `getStandardFont(name)`          | One of the 14 standard fonts                                                                                                                   |
| `findMissingLetters(font, text)` | The letters of a text that the font does not have                                                                                              |
| `font.name`                      | The name, such as `NotoSans-Bold`                                                                                                              |
| `font.metrics`                   | `ascent`, `descent`, `lineGap`, `capHeight` and `xHeight`, in 1/1000 of the font size                                                          |
| `font.bytes`                     | The font file. Also `subset`                                                                                                                   |
| `loadImage(file)`                | Load a JPEG or PNG file once, to draw it several times. A `PdfImage` has a `width` and a `height` in pixels, and `dpi` if the file contains it |
| `mm(10)`, `inch(1)`              | Convert millimeters and inches into points                                                                                                     |
| `Matrix`                         | For `transform` of a group: `translate()`, `scale()`, `rotate()`, `andThen()`, `inverse`, `apply()`, `applyToBox()`                            |

The [standard fonts](drawing.md#standard-fonts) are `Helvetica`, `Helvetica-Bold`, `Helvetica-Oblique`,
`Helvetica-BoldOblique`, `Times-Roman`, `Times-Bold`, `Times-Italic`, `Times-BoldItalic`, `Courier`,
`Courier-Bold`, `Courier-Oblique`, `Courier-BoldOblique`, `Symbol` and `ZapfDingbats`.

## Errors

Kradat throws a `PdfError` for everything that your code or a file can cause. Its `code` tells you what happened. All
details: [Errors](https://vimutti77.github.io/kradat/api/errors.html)

| `code`           | What happened                                                                                                                                       |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invalid-file`   | The bytes are not a file of this type, or are too damaged to read                                                                                   |
| `password`       | The file needs a password, or the password is wrong. Some files need it only for [their attachments](documents.md#files-with-encrypted-attachments) |
| `unsupported`    | Something that Kradat, the platform or PDF files cannot do                                                                                          |
| `missing-glyph`  | The fonts do not have all letters of a text                                                                                                         |
| `invalid-use`    | The call is not possible now, or not with these arguments                                                                                           |
| `standard`       | The document does not follow a [standard](#standards)                                                                                               |
| `tags`           | A [tag](accessibility.md) is in a place where the standard does not allow it                                                                        |
| `foreign-object` | Something belongs to another document, or to another page                                                                                           |
| `too-large`      | Something is larger than allowed, such as unpacked data                                                                                             |
| `network`        | A server did not answer as expected                                                                                                                 |

If you use `switch` with a `code`, add a `default`, because a new version can have more codes. The same is true for the
`problems` of a signature, and for other values that say what Kradat found.

Errors with the code `missing-glyph`, and errors with the code `unsupported` for letters that need a plugin, have the
letters as their `text`.

[In production, some errors are only warnings](documents.md#errors-in-development-and-production): these two, `standard`, `tags`,
links in comments, most wrong values, and all errors of `saveImage()`. `loadPdf()`, `createPdf()`, `mergePdfs()` and
`extractPages()` have two options for this:

- `onError(error)` decides about these errors: throw the error, or continue
- `onWarning(warning)` gets the warnings. Without it, they go to the console

## Signing

Guide: [Signatures](signatures.md). All details: [Signing](https://vimutti77.github.io/kradat/api/signing.html)

|                                                        | What it does                                                                                                                                                                                                                 |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sign(pdf, signer, options)`                           | Sign the document, and get the bytes of the file. Options: `field`, `reason`, `location`, `contact`, `date`, `timestamp`, [`level`](signatures.md#long-term-signatures), `allowedChanges`, `fetch`, and those of `savePdf()` |
| `timestampPdf(pdf, timestamp, options)`                | Add a timestamp, which proves that the document existed at this time, and get the bytes of the file. Options: those of `savePdf()`                                                                                           |
| `extendSignatures(file, trustedCertificates, options)` | Keep signatures [valid for years](signatures.md#long-term-signatures). Options: `timestamp`, `level`, `date`, `password`, `fetch`, `onWarning`                                                                               |
| `loadP12(file, password)`                              | Make a signer from a `.p12` or `.pfx` file                                                                                                                                                                                   |
| `createSigner({ key, certificates })`                  | Make a signer from a key of Web Crypto, or from its bytes                                                                                                                                                                    |
| `parseCertificates(file)`                              | Read the certificates in a file                                                                                                                                                                                              |

A `Certificate` has `name`, `issuerName`, `validFrom`, `validTo`, `serialNumber` and `bytes`.
`isSameCertificate(one, other)` compares two of them. A `Signer` has `certificates`, an `algorithm` and `sign(data)`, so
you can also write your own.

These functions and `checkSignatures()` are the only asynchronous functions of Kradat. `parseCertificates()` and
`isSameCertificate()` are synchronous.

### Checking signatures

`checkSignatures(file, options)` returns a list of all signatures, the oldest one first. The options are:

- `password`, if the file has one
- [`trustedCertificates` and `date`](signatures.md#check-who-signed), to check who signed
- [`checkRevocation` and `fetch`](signatures.md#revoked-certificates), to check whether a certificate was revoked

Each signature has:

|                                 | What it is                                                                                                                                                      |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `isIntact`                      | Whether the signature has no `problems`. This does not prove [that the name is true](signatures.md#check-who-signed)                                            |
| `problems`                      | [What is wrong](signatures.md#problems-of-a-signature): `changed`, `later-changes`, `damaged`, `wrong-certificate`, `weak`, `unsupported`                       |
| `isTrusted`                     | Whether the certificate is confirmed by one of the `trustedCertificates`, and is not revoked, and the signature has no `problems`                               |
| `trustProblem`                  | [Why the certificate is not trusted](signatures.md#check-who-signed): `unknown`, `expired`, `revoked`, `revocation-unknown`, `wrong-use`, `weak`, `unsupported` |
| `revocation`                    | [What authorities say](signatures.md#revoked-certificates) about the certificate: `good`, `revoked` or `unknown`                                                |
| `certificate`                   | The certificate of the signer                                                                                                                                   |
| `certificates`                  | All certificates in the signature                                                                                                                               |
| `date`                          | The date, according to the signer's computer                                                                                                                    |
| `timestamp`                     | The timestamp of a server, which confirms the date. It also has the eight properties above                                                                      |
| `type`                          | `signature`, or `timestamp` for a timestamp of the whole document                                                                                               |
| `field`                         | The name of its field                                                                                                                                           |
| `reason`, `location`, `contact` | Information from the signer                                                                                                                                     |
| `allowedChanges`                | `nothing`, `forms` or `comments`, if the signer set it                                                                                                          |
| `laterChanges`                  | [What was changed after it](signatures.md#changes-after-signing). The `type` is `signature`, `timestamp`, `field`, `comment`, `page`, `info` or `other`         |
| `signedFile`                    | The file as it was signed                                                                                                                                       |

## Standards

Guides: [PDF/A](pdf-a.md) and [PDF/UA](accessibility.md#check-a-document-for-pdfua). All details: [Standards](https://vimutti77.github.io/kradat/api/standards.html)

|                                      | What it does                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `setTargetStandards(pdf, standards)` | Make `savePdf()` add what the standards require, and check the rest. After that, `pdf.standards` lists the standards that the file follows |

`standards` is a list with one version of PDF/A, `PDF/UA-1`, or both. The versions of PDF/A are `PDF/A-2a`, `PDF/A-2b`,
`PDF/A-2u`, `PDF/A-3a`, `PDF/A-3b` and `PDF/A-3u`. `PDF/UA-1` also needs `pdf.info.title` and `pdf.language`.

## Plugins

`loadPdf()` and `createPdf()` take a list of `plugins`. All details: [Plugins](https://vimutti77.github.io/kradat/api/plugins.html)

- [`@kradat/plugin-harfbuzz`](../packages/plugin-harfbuzz/README.md) adds Arabic, Khmer, Burmese, the scripts of India
  and others: `await harfbuzz()`
- [`@kradat/plugin-thai-break`](../packages/plugin-thai-break/README.md) improves line breaks in Thai:
  `thaiBreak(options)`. The option `words` adds words that stay in one piece
- [`@kradat/plugin-webp`](../packages/plugin-webp/README.md) draws WebP images: `await webp(options)`. The options are the
  `quality` of photos, from 1 to 100, and `lossless`, which keeps every pixel

Your own plugin is an object with a `name`, and any of these:

|                      | What it does                                                            |
| -------------------- | ----------------------------------------------------------------------- |
| `findWords(text)`    | Split text into words, for languages without spaces between them        |
| `createShaper(font)` | Turn text into glyphs, for writing systems that Kradat does not support |
| `script`             | The letters that these two are for, such as `/\p{Script=Thai}/u`        |
| `imageDecoder`       | Read other image formats, with `canDecode(file)` and `decode(file)`     |

`decode(file)` returns the `width`, the `height`, and one of these:

- **`rgba`**: the pixels. The document contains them without any loss.
- **`jpeg`**: a JPEG file, which the document contains as it is. `alpha` can add transparency. Use this for photos, because pixels
  take many times more space.

`colorProfile` and `orientation` are optional: the ICC color profile, and how to rotate the image, as in Exif data.

If your package draws, report wrong values with `reportError(canvas, error)`. This is an error during development, and a
warning in production. For something that is not a mistake, but can look a little different, use
`reportWarning(canvas, error)`, which is always a warning. Both have the option `outcome`, a text for the end of the
warning that says what happened instead, such as `". It is left out"`.

## SVG files

Guide: [SVG files](drawing.md#svg-files)

|                                           | What it does                                                                                                   |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `drawSvg(canvas, { svg, x, y }, options)` | Draw an SVG file, or the result of `loadSvg()`. Returns the box that it takes on the page, before any `rotate` |
| `loadSvg(file)`                           | Load a file once, to draw it several times. An `Svg` has a `width` and a `height`, in points                   |

The options are the same as for images, including `alt` and `tag`. In addition, there are `font`, `fonts` with the names
that the file uses, and `color` for icons without their own color.

## Variable fonts

A variable font has many looks in one file. Guide: [Variable fonts](drawing.md#variable-fonts)

|                                          | What it does                                                                                                                           |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `extractStaticFont(file, axes, options)` | Extract one look as a font file, as in `loadFont(extractStaticFont(file, { wght: 700 }))`. Option: `face` in a TTC file                |
| `extractFontAxes(file, options)`         | The axes of the font, which define what you can change: a list with `tag`, `name`, `min`, `default` and `max` for each. Option: `face` |

## WOFF2 fonts

Guide: [WOFF2 fonts](drawing.md#woff2-fonts)

|                         | What it does                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------ |
| `decompressWoff2(file)` | Turn a WOFF2 file into one for `loadFont()`, as in `loadFont(decompressWoff2(file))` |

## The objects of a file

Use these for everything that the functions above do not cover. You need to know the structure of PDF files (ISO 32000).
All details: [Objects of a file](https://vimutti77.github.io/kradat/api/objects.html)

|               | What it is                                                                                                                                    |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `pdf.catalog` | The dictionary at the root of the document                                                                                                    |
| `pdf.objects` | All objects: `add()`, `get()`, `set()`, `remove()`, `ref()`, `refOf()`, `numbers()`, `trailer`                                                |
| `page.dict`   | The object of a page. Attachments, layers, bookmarks, annotations and fields have a `dict` as well                                            |
| `page.ref`    | The reference to it. Layers, stamps and annotations have a `ref` as well                                                                      |
| `PdfDict`     | A dictionary: `get()`, `set()`, `has()`, `delete()`, and `name()`, `text()`, `number()`, `dict()`, `array()` and others for one kind of value |
| `PdfName`     | A name, from `PdfName.of("Page")`                                                                                                             |
| `PdfString`   | A string, from `PdfString.ofText()` or `PdfString.ofDate()`. Read it with `text` or `date`                                                    |
| `PdfStream`   | A `dict` with `data`. `decodeStream(stream, options)` unpacks it. Option: `maxSize`, in bytes                                                 |
| `PdfRef`      | A reference. Its `value` is the object                                                                                                        |

For null, booleans, numbers and arrays, Kradat uses the values of JavaScript.

## Types

There are also types for what functions take, so that you can use them in your own functions. The types of options are
named after their function, such as `LoadPdfOptions`, `SavePdfOptions`, `AddPageOptions`, `DrawRectangleOptions` and
`AddTextFieldOptions`. The other types are named after what they describe, such as `PlacedText`, `PlacedImage`, `Box`,
`NamedFile` and `PlacedField`.
