# Changelog

What is new in each version, for all packages. They always have the same version. Until version 1.0, the API can
still change, and this says what you have to change then.

## Unreleased

### Security

**If your app checks signatures** with a `date`: `checkSignatures()` trusted certificates that had expired or were revoked, if the
`date` was invalid. For example, `new Date(undefined)` is an invalid date, which can come from an empty column of a database. Now an
invalid `date` is always an error, also in production. This applies to all functions for signatures.

`checkSignatures()` also did not report some changes that were made after a signature. Check files again if you accepted them because
of `isIntact`. These changes are now in `laterChanges`, and the signature has the problem `later-changes`:

- **New signature fields that people can see**, if the signature has `allowedChanges: "forms"` or `"comments"`. Such a field can cover the
  signed text.
- **Changes after a later signature:** the `allowedChanges` of the first signature now count for all later versions.
- **Files that programs read in different ways:** if the part after the signature is damaged, other programs can show something else than
  Kradat. This is a change with the `type` `other`.

**If your app uses `redact()`** and changes pages before that: if you changed the `rotation` or the `cropBox` of a page after `findText()`,
the matches were at the wrong place. `redact()` removed something else, and the text that you wanted to remove was still in the file. Now
the matches stay at the right place, also for `addMarkup()`, `addLink()` and `extractTextIn()`. The same applies to the areas of lines,
images, comments and form fields that you read before.

**If your app opens files of others:** damaged files could keep Kradat busy for a long time, if they contain thousands of texts or streams
without an end. For example, `loadPdf()` needed half a minute for a file of 300 KB. Now the time only grows with the size of the
file. `parseFdf()` had the same problem. So had files with thousands of objects that are not where the file says.

### Added

- **WebP images:** the new package `@kradat/plugin-webp` draws WebP images in browsers, Node.js and Bun:
  `createPdf({ plugins: [await webp()] })`. Photos become JPEG files in the document, with a `quality` of 80 if you do not choose
  another one. With `lossless: true`, every pixel stays exactly as it is. See [WebP images](docs/drawing.md#webp-images).
- **Plugins for images:** `decode()` can return a `jpeg` file instead of pixels, with the transparency in `alpha`. It can also return
  the `colorProfile` and the `orientation` of the image.
- **SVG files:** `drawSvg()` also draws embedded images that a plugin can read, such as WebP images.
- **Checking signatures:** in `laterChanges`, a change with the type `signature` has the `page` if the signature field is new and people can see it.

### Changed

- **Faster in browsers:** Kradat now compresses and decompresses data with WebAssembly. Before, it used JavaScript. In Chrome,
  drawing a PNG image takes about 40 % less time, and saving, merging and filling in forms take 15 to 30 % less. In Node.js and Bun,
  nothing changes, because Kradat uses their own compression. The code for browsers is 5 KB larger, compressed with gzip.
- **Content Security Policy (CSP):** if your page has one, add `'wasm-unsafe-eval'` to `script-src` for the faster compression.
  Without it, Kradat uses JavaScript as before, and the browser reports one violation. See
  [Content Security Policy](docs/performance.md#content-security-policy-csp).
- **SVG files look more like in browsers:** `drawSvg()` now draws the background color of the file, colors with `oklch()`, `lab()`, `color()`
  and `light-dark()`, and lines that keep their width in a scaled drawing (`vector-effect`). Before, the background was missing, the
  colors were black, and the lines were as wide as the drawing was scaled. If you do not want the background, remove it from the file.
- **Style rules for `@media print`** now apply to SVG files, and rules for `@media screen` no longer do. This is what browsers do when they
  print the file.
- **New warnings for SVG files:** `drawSvg()` now names more parts of a file that it cannot draw, such as lengths with `calc()`,
  `clip-path: circle()`, colors with `color-mix()`, and style rules with selectors that Kradat does not support. Kradat left them
  out without a warning, or drew them in black. [SVG files](docs/drawing.md#svg-files) lists all of them.

- **Signature fields on a page after `allowedChanges`:** if the first signature has `allowedChanges: "forms"` or `"comments"`, a new signature field
  that people can see is now an error during development. In production, there is a warning, and the first signature is no longer
  valid. Add the fields for all signatures before the first one. See [Sign more than once](docs/signatures.md#sign-more-than-once).

- **Passwords with `aes-128` or `rc4-128`:** these algorithms only support the letters of Western European languages. If a password has others, such as Thai or Chinese ones,
  `protectPdf()` now throws an error, also in production. Other programs could not open such a file. With `aes-256`, which is the default,
  all letters work. Kradat can still open the files that it made before.

- **Documents without pages and empty names** are now errors during development: `savePdf()` for a document without pages, which most
  viewers cannot open, and `""` as the name of a layer or an attachment, or as the title of a bookmark. In production, there is a
  warning.

- **Files that end too early**, such as after an interrupted upload: a PNG or SVG file without its end is now an error during development. In
  production, there is a warning, and Kradat draws the part that is there. For a JPEG file, it is always a warning, because some programs
  only forget to write the end. Kradat drew all these files without a warning.

- **Areas without a size:** if the `width` or the `height` of an area is 0, `redact()` now throws an error, also in production. It removed
  nothing, and did not say so.

- **New warning for form fields:** if the font in the file does not have all letters of the new text, Kradat uses another font for the field.
  This is now a warning. To choose the font, use [`setFormFonts()`](docs/forms.md#fill-in-non-latin-text).

- **Stamps that contain themselves:** if you draw a stamp on itself, there is now an error during development. In production, there is a warning, and
  Kradat leaves it out. No viewer could show such a stamp.

- **New warning for emoji:** if a font has several colors for a letter, there is a warning, because Kradat draws the letter in one color.

### Fixed

**Drawing**

- **Cells over several rows** no longer cover the repeated `foot` of a table that continues on the next page.
- **`rest.rows` of a table:** if you pass `rest.rows` to the next page instead of `rest`, Kradat draws the rows as a new table with the
  options that you pass. If a row was higher than the page, a loop that waited for the end of the table never ended.
- **Pages that are drawn several times:** `drawPage()` now shows a page as it is at that moment. If you changed its `cropBox` between two
  drawings, the second one still showed the old area. If the page got new links or form fields, there was no warning that they do not come along.
- **Fonts with colored pictures:** some fonts for emoji have no outlines, only pictures. Kradat drew nothing for such a letter. Now the next font in
  the list is used, or the letter counts as [missing](docs/drawing.md#letters-that-are-missing). If the font has no outlines at all, the
  error of `loadFont()` says so.
- **Text after a raised part** is at the right height again. If a part with a `rise` had an outline or an `opacity` too, all text after it was
  also raised. The same happened in some Thai fonts, which raise the signs above other signs.
- **Tables with a `width` and a title over all columns:** if only the title has text in the columns without a fixed width, these columns are
  now equally wide. The table was an error during development, and incomplete in production.
- **Soft hyphens:** a line that ends with a hyphen no longer is wider than the `width`. Columns of tables are wide enough for the hyphens too.
- **Numbers in brackets from right to left:** in a line or a cell without Hebrew or Arabic letters, `(1,234.50)` is now also correct in the
  text that programs copy and search. They read `)1,234.50(`.
- **Emoji that are made of several ones**, such as a family, are one emoji again if you extract the text.
- **Lines without a length** with round or square ends are now dots in all viewers, as in SVG. Chrome and Firefox did not show them.
- **Color profiles of images:** Kradat only embeds profiles that PDF allows. Some images have a profile for the conversion between two
  devices.

**SVG files**

- **Clips and masks** no longer cut off parts of a `<symbol>` or of an `<svg>` inside the file, if it has a `viewBox`, a position or a size.
- **Clips, masks and gradients** that depend on the size of a group no longer count a `<symbol>` in this group that is not drawn there.
- **`<use>` with `x` and `y`** moves its clip and its mask too.
- **`opacity` on a part of a text**, such as a `<tspan>`, now has an effect.
- **SVG files inside of SVG files** (`<image>`) now have the size that they have in most browsers. Before, a file without a `viewBox`
  was often too small.

**Signatures, tags and copied pages**

- **Changes after `sign()`:** if you continue with the same document, such as to fill in the next field, the signature now stays valid. Before, a
  letter that the embedded font did not have yet changed this font in the signed part of the file. This was an error during development. In
  production, the signature was no longer valid.
- **Tags after `movePage()`:** if you moved a page and then copied pages with `addPagesFrom()` or `extractPages()`, the copies had no
  tags, or those of another page. Screen readers did not read them, or read them in the wrong order.
- **Tags of new content on pages with drawings:** a drawing on the page, such as a group with an `opacity` or a page of another file, can have
  its own numbers for tags. New content got the same numbers. In Firefox, a screen reader could read a part of the drawing as the new
  heading.
- **`redact()` with a label:** the text after the removed area no longer loses its tag. This happened if the area had an image, or was in a
  group with an `opacity`.
- **Documents that lose their last tagged content:** if you remove the last page with tags or redact its text, a document that you loaded
  still has its tags. Before, `pdf.tags` was `undefined` afterwards, and new content had no tags.
- **Tags that get new text:** if you remove the text of a tag with `redact()` or `removePage()` and then draw new text into this tag, the
  tag keeps its place. If you saved the document in between, screen readers read the new text last.
- **New text on a page that lost all of its content** keeps its tag. It could lose the tag if you saved the document in between, and
  then removed another page or comment.
- **Pages that are copied in their own document:** if you call `addPagesFrom(pdf, pdf)`, the copies use the images, fonts and layers of
  the original pages. Before, the file had all of them twice. The attachments and the bookmarks to other pages no longer come along again.
- **Pages that are copied one by one:** there is no longer a warning about links to a page that you copied before, and bookmarks
  lead to this page too. Each layer comes along only once, unless you change it in between. Before, new text in the source was
  enough for a second layer with the same name.
- **Links to removed pages:** `extractPages()` and `addPagesFrom()` now have the same warning about them as `savePdf()`. If a link leads to
  the name of a place, the warning now comes each time that you save the document, and not only the first time.
- **Names of places on removed pages** are also removed if you save with `incremental: true`.
- **Radio buttons on several pages:** if you copy a page without the chosen button, the warning names the field of the copy. It named the
  original field, which still has its value.
- **Bookmarks that do something else** than open a page, such as open another file or print, still do that after you copy the
  pages. The copies did nothing.
- **Page labels of merged files:** some files say in several parts that their pages count from 1. After `mergePdfs()`, the
  labels are now 1 to 5, and not 1, 2, 3, 1, 2.
- **Warnings that say how to fix a problem:** the one about attachments now keeps their description and relationship:
  `addAttachment(pdf, file, file)`. The one about changes that a signature does not allow no longer advises `allowedChanges` for a
  second signature, which cannot have this option.

**Reading text**

- **Spaces in short lines:** lines such as `A or B` and `5 x 10` keep their spaces, if the file has gaps instead of space characters. In
  titles with a gap between all letters, there are still no spaces.
- **Justified columns** with wide gaps between the words are read column by column in more cases. Kradat read them row by row.
- **Brackets in text from right to left** are at the right place, and have the right direction. `(12)` was `)12(`.
- **Korean and Hong Kong characters in Node.js:** files without a table for their text lost some characters, such as 똠, 咗 and 嘅. Browsers
  and Bun read them already. The package for Node.js and Bun is 17 KB larger, compressed with gzip. Bundles for browsers stay as they are.
- **Spaces inside of words** in Telugu, Kannada, Marathi and others: if the file says what a part of the text is, Kradat no longer
  adds spaces to it. `findText()` did not find such words.

**Other changes**

- **Attachments from old programs:** `getAttachments()` also finds the data if the file only has it for one system, such as `DOS`. The
  attachment was empty.
- **Texts with escape characters**, such as lines that somebody copied from a terminal: titles, form fields and comments no longer lose the
  text between two of these characters. Kradat now leaves the characters out.
- **Texts that begin with `ï»¿`** keep these characters.
- **`setInfoEntry()` with a value of `getInfoEntry()`** keeps the entry as it was. `Trapped` had a type that PDF does not allow, and dates were wrong in
  the XMP metadata.
- **Another annotation as options**, such as `addNote(page, note, annotation)`, also passes on its `author`.
- **Check boxes:** in some files, only the drawing of the checked state has the box. This box now stays if you change the field.
- **Text fields with several lines:** if somebody opens the file again and changes a letter, the lines stay where they are. With an embedded
  font, they moved up or down.
- **Adding pages to two documents in turn:** the list of layers has each heading once. It had some headings twice.
- **PDF/UA:** if you remove the title or the language of a document, it no longer follows PDF/UA. This is an error during development. In
  production, there is a warning, and the file does not say anymore that it follows the standard. Kradat did not notice it.
- **PDF/A:** Kradat now finds invisible text that the font has no glyphs for, colors with more than 32 inks, and color profiles that are damaged
  or for other colors. The number -2147483648 is allowed.
- **Checking signatures:** `checkSignatures()` finds the right signature if a damaged file has two fields with the same name. It said that
  the file was damaged. A signature with thousands of nested parts no longer causes a `RangeError`.
- **Removing a comment from a signed file** is also allowed if the tags of the document have names, as some programs write them.
- **Metadata without a password:** `protectPdf()` with `plainMetadata: true` now adds metadata (XMP) that search engines can read, if the
  document has none. The option had no effect in most documents that Kradat made. With `rc4-128`, which does not support this option,
  there is an error during development, and a warning in production.
- **Fonts with `subset: false`:** letters that look the same stay different in the text that programs copy and search. In some Arabic fonts,
  `ي` became `ی`. In Tamil, the order of some signs was wrong.
- **Removing the first signature** with `removeField()` also removes its `allowedChanges`. If these were `nothing`, nobody could sign the document
  anymore.
- **Numbers and `NaN` as options:** a number in place of a text, such as `author: 5`, is now written as a text. In place of a list or an object,
  Kradat ignores the number. `NaN` is ignored everywhere. All of this is an error during development, and a warning in production. Some of
  these values caused a `TypeError`, or a file that Kradat could not save.
- **Messages about wrong names:** the one for an attachment with a number as its name no longer says that the document already has this file.
- **Wrong arguments:** if you pass `undefined` or a name instead of a field, an annotation, a bookmark, a layer or a page, the message now
  says what is wrong. It was a `TypeError` about the code of Kradat, for example if `getField()` found nothing.
- **Files with an old protection** (RC4) that say that their metadata is not encrypted: Kradat now reads the metadata. Viewers do not
  use this entry in such files.
- **Plugins for images:** if two documents drew the same bytes with different plugins, both documents got the image of the first plugin.

## 0.6.0

This version changes no names, but there are new defaults and new errors. See "Changed".

**Install this version if your app does one of these:** it gives away single pages of a document, removes text with `redact()`, sets a
password with `protectPdf()`, checks signatures, or opens files of others. "Security" explains each case.

### Added

- **Signing:** `sign()` and `timestampPdf()` have the options `incremental` and `objectStreams`, as `savePdf()` does.
- **Copying pages:** `extractPages()` keeps the settings for viewing and printing, and the color profile that print shops and PDF/A
  need. To leave them out, use `keepViewerPreferences: false` and `keepOutputIntents: false`.
- **Private data of programs:** with `keepPieceInfo: true`, `extractPages()`, `addPagesFrom()` and `mergePdfs()` copy `PieceInfo`, as
  they always did until version 0.5.0. See below for the new default.

### Changed

- **Changes that a signature does not allow** are now an error during development when you save or sign the document. In production, there
  is a warning, and Kradat saves the changes. Before, only `checkSignatures()` found out. For example, if you fill in a form
  after somebody has signed it, the first signature needs `allowedChanges: "forms"`.
- **The first signature:** `sign()` and `timestampPdf()` now write a new file if the document has no signature yet, as
  `savePdf()` does. Before, they added the signature at the end of the original file, so removed pages were still in the signed file. To
  keep the original file, use `incremental: true`.
- **Removed parts that are still in the file:** if you save with `incremental: true`, or if the document has a signature, there is a warning
  for removed pages, annotations, attachments, form fields and bookmarks.
- **Private data of programs** (`PieceInfo`) is no longer copied with a page. Programs such as Illustrator keep their own version of the
  page there, which can contain what was removed from the page.
- **Names of places:** after `removePage()`, the names of places on this page are no longer in the file. Programs often make these names from
  headings.
- **Files with encrypted attachments:** if only the attachments of a file are encrypted, `loadPdf()` opens it without a password. Reading,
  adding or copying an attachment without the password is an error with the code `password`.
- **TypeScript:** the `name` and `params` of `decodeStream(stream).imageFilter` are read-only, as all other results are.
- **Messages:** the messages of errors and warnings are easier to understand. They name the option and its value, say how to fix the problem, and say
  what Kradat does instead in production. If your app compares the text of a message, compare the `code` of the `PdfError` instead.
  The codes are the same as before.

### Security

**If your app gives away single pages of a document**, with `extractPages()`, `addPagesFrom()`, `drawPage()` or `removePage()`,
install this version. Version 0.5.0 did not fix everything. The new file could still contain parts of the other pages, although
no viewer shows them:

- **Images, drawings and names of layers**, if all pages of the file share one list of images and fonts. Files from jsPDF and some
  other programs have such a list. In every version until 0.5.0, each page came with the images of all pages. `removePage()` still keeps
  all layers in the list that viewers show, with their names.
- **Words of tags**, such as alternative text, if a link, a bookmark or another tag leads to the tag of a removed page.
- **Names of other parts of the document**, such as the customers in a file for printing (PDF/VT), and titles of articles.

**If your app sets a new password** with `protectPdf()`: some files say that their metadata is not encrypted. Kradat kept this for
the new password too, so everybody could read the metadata, such as the title. Now `protectPdf()` encrypts it, unless you set
`plainMetadata`.

**If your app uses `redact()`** on files of others: some files show the same comment on several pages. `redact()` removed it only from the
page with the area, so its text was still in the file. Now `redact()` removes the comment from all pages.

`redact()` also left text in files with mistakes that Firefox or Chrome correct. `extractText()` and `findText()` did not find this text
either:

- **Too many or missing values** in front of an operator of the page content, or two operators without a space between them.
- **Text after an inline image**, which is an image inside the page content, if no space follows the data of the image.

**If your app checks signatures** with `checkSignatures()`: somebody could list an annotation of a signed page a second time, so that it covers
another one. Kradat did not report this. Now it is a change of the page.

**If your app opens files of others:** Kradat could take minutes to read metadata (XMP) with thousands of comments or tags that do not
end. Now the time only grows with the size of the metadata.

### Fixed

- **Values were lost when flattening:** some files leave it to the viewer to draw the form. If one field of such a form had a letter that
  its font does not have, `flattenForm()`, `flattenField()` and `flattenPdf()` used the old look of all fields, which is often empty.
  Now they draw every value. A letter without a font is an error during development, as in other text. In production, there is a
  warning, and the field shows a box instead of the letter.
- **`setFormFonts()`** now also draws the fields that Kradat could not draw before, because of letters that no font had.
- **Merging forms:** with `mergeFields`, there is a warning if viewers have to draw the form because a font lacks letters of a value. A place
  that already shows the value keeps its look.
- **Formatted text in a field** keeps its formatting if you change another field of a form that viewers draw.
- **The background of a field** no longer gets one more drawing around it with each change. After about 40 changes, Chrome did not show the
  background anymore.
- **Links to a tag of the page** (`/SD`) work in copied pages. Viewers did nothing.
- **Removing bookmarks:** `removeBookmark()` and `addBookmark(pdf, title, { before })` did nothing in rare cases, which is new in
  0.5.0. It happened after the same bookmark was removed twice, or if the file does not say which bookmark comes before each one.
  Later bookmarks were not removed, and new ones were lost.
- **Removed pages:** if a damaged file has the same form field on several pages, removing all of these pages now removes the field too.
  The field stayed in the file, with its value.
- **Merging forms:** with `mergeFields`, fields of a group keep their names, such as `customer.name`, if you add the pages of a
  document one by one. Kradat renamed them to `customer (2).name` if the form sets a font for all fields, as most forms from
  Acrobat do.
- **Annotations and fields on two pages:** some damaged files use one annotation or one field on several pages. If you removed or flattened it
  on one page, it was missing on the other pages too. Now each page keeps its own.
- **Drawing after an error:** if a drawing function throws an error, the page stays as it was. The page kept a part of the drawing, or an
  empty content stream. This includes everything that you draw in a `drawGroup()`, with its tags and links.
- **Hidden layers in files with an incomplete list of resources:** `flattenLayers()` now removes their content, if the list of a form or a font
  does not name the layers. Chrome uses the list of the page then, and Kradat now does the same.
- **Control characters in metadata:** titles from word processors can contain characters that XML does not allow. Other programs could
  not read the metadata (XMP) with such a title. Kradat now leaves these characters out.
- **Dates in metadata** without a time zone are in UTC. They depended on the time zone of the computer.
- **Metadata without prefixes** in its names is now read.
- **Attachments with the same key:** some damaged files have several attachments with one key. `getAttachments()` returned only the first
  one, and the others were lost after a change.
- **Compressed images** with 10, 12 or 20 bits for each pixel, and a PNG predictor, have the right colors.
- **Damaged images** that say that they have very long rows no longer cause a `RangeError`.
- **Tables for screen readers:** `removePage()` corrects the tags of a table that continues on another page. Each row still has the same
  number of cells, and no cell names a header that was removed. `extractPages()` already did most of this.
- **Tagged images:** if you copy the same page twice, the tags of both pages lead to their own image. The tag of the second page led to the
  image of the first one.
- **Pages without a size:** if a damaged file has a page without a `MediaBox`, the page stays as large as viewers show it after
  `movePage()` or `addPagesFrom()`. It could get the size of another page.
- **Invalid colors:** a color that contains itself, or a `BigInt`, is now a `PdfError` as other invalid colors are. It was a `TypeError`,
  also in production.
- **Alignment of copied fields:** text at the left stays there if you copy a field into a form that aligns all of its text at the
  center or at the right.
- **Buttons that hide a field:** if a field is in several places and a button hides one of them, the button of a copied page now
  hides the same place. In 0.5.0, it hid all places. Before 0.5.0, it hid none.
- **Actions when a page opens** still find the fields and annotations of the page after you copy it.
- **`stamp: null`** shows the text of a button again. The button was empty. While a button shows a drawing, `button.text` is
  `""`, as before.
- **Screen readers** read the new text of a button, also if the button showed a drawing before.
- **Links with a page number:** if you add that page later, the link opens the new page immediately. Before, it did so only after
  you saved the document. A link to another file keeps its page number, also if a link in this document shares the same place.
- **Bookmarks in files without a count:** the number of visible bookmarks is correct after you add or remove one. A closed bookmark
  stays closed if you remove bookmarks below it.
- **Page boxes:** `bleedBox`, `trimBox` and `artBox` end at the `mediaBox`, as `cropBox` does. So `updatePage()` accepts every
  box that you read from a page.
- **Pages of signed files:** `updatePage()` changes nothing if the page already has this rotation or this box. The signature reported a
  changed page.
- **Rotation in damaged files:** a rotation that is not a multiple of 90 degrees, such as 45, counts as 0, as in Chrome and Firefox.
  Kradat rounded it, so new content was at another place than in the viewer.
- **Removing a comment from a signed file** is allowed if the signature allows comments, also if the document has tags. The
  missing tag of the comment counted as a change that no signature allows.
- **Fields on pages with large units:** plans and maps can use a larger unit than the point. On such pages, the font size and the borders
  of fields are now as large as you say. They were larger, by the same factor as the unit.
- **Buttons with a picture and a text** keep both if you change the text color, the font or the size of the button. The picture was
  lost.
- **Boxes of check boxes and radio buttons:** in some files, only the drawing of the field has the box. This box now stays if you
  change the color or the size, and if you add the field at another place.
- **New fields in a group** no longer take a value, a maximum length or an alignment from the group. For example, a new field could show
  the value of the other fields.
- **Fonts of forms:** if you add several fields with the same font, the form lists the font once. It listed the font again with the names
  `Helv2`, `Helv3` and so on.
- **Copied fields without a text style** look the same in the new document. They took the text style of the form that they were added to.
- **Layers that are only printed**, with `visible: false` and `print: true`, are now also printed by Firefox.
- **Copied layers** keep the headings above them in the list of the viewer, and the groups in which only one layer can be visible. They
  are also visible, locked and printed in the same cases as before.
- **Links and bookmarks with several actions:** if you change the `target`, the actions after the first one stay. If you remove the
  `target` of a bookmark, Kradat removes all actions, and there is a warning.
- **Text boxes without a border:** `updateAnnotation()` no longer adds a border if the file does not mention one.
- **`updateXmpProperties()`** no longer accepts the namespaces that Kradat writes itself with another prefix. The title in the metadata
  could be different from the title of the document. The error now names the function to use instead.
- **New warning:** if a new `target` replaces an action that a `target` cannot describe, such as a link to another PDF file, there is
  a warning.
- **Correction for 0.5.0:** this page said that apps that read annotations are smaller. Only apps that read form fields are.

## 0.5.0

Properties are for reading now, and functions change what they say, so that there is one way for everything before version 1.0.
TypeScript shows nearly all of the places that you have to change.

**If your app gives away single pages of a document**, with `extractPages()`, `addPagesFrom()` or `removePage()`, get this version.
From 0.2.0 to 0.4.0, form fields and comments of the other pages could still be in the file, with what they say, although
nobody saw them. It happened if something on the pages that you kept leads to them in the file: a button that another program made,
which empties or hides such a field, or an answer to such a comment. Buttons of Kradat know fields by their names, so
they took nothing along.

### What you have to change

- Properties are only for reading. What they say is [changed with a function](docs/api.md#change-what-is-there), one for each kind of
  object, by the same names:

  | Before                                       | Now                                                                            |
  | -------------------------------------------- | ------------------------------------------------------------------------------ |
  | `pdf.language = "en"`                        | `updatePdf(pdf, { language: "en" })`, also `direction` and `pageLabels`        |
  | `pdf.info.title = "Bill"`                    | `updateInfo(pdf, { title: "Bill" })`                                           |
  | `page.rotation = 90`                         | `updatePage(page, { rotation: 90 })`                                           |
  | `bookmark.bold = true`                       | `updateBookmark(bookmark, { bold: true })`                                     |
  | `layer.visible = false`                      | `updateLayer(layer, { visible: false })`                                       |
  | `annotation.contents = "Done"`               | `updateAnnotation(annotation, { contents: "Done" })`                           |
  | `field.value = "Mali"`, `button.text = "Go"` | `updateField(field, { value: "Mali" })`, `updateField(button, { text: "Go" })` |
  | `setBookmarkTarget(bookmark, target)`        | `updateBookmark(bookmark, { target })`                                         |
  | `setLinkTarget(annotation, target)`          | `updateAnnotation(annotation, { target })`                                     |
  | `setFieldStyle(field, { fontSize, color })`  | `updateField(field, { fontSize, color })`                                      |
  | `setButtonAction(button, action)`            | `updateField(button, { action })`. Without one, it is `action: null`           |
  | `setFieldStamp(field, stamp)`                | `updateField(field, { stamp })`                                                |
  | `setXmpProperties(pdf, properties)`          | `updateXmpProperties(pdf, properties)`                                         |

  What you do not name stays as it is, and so does what is `undefined`. `null` takes something away, such as `{ title: null }`, which was
  `undefined` before. TypeScript shows all of the places. Without it, setting a property is a `TypeError` in modules, and does nothing
  in scripts without `"use strict"`.

- Where a bookmark or a link leads to is its `target`, for writing and for reading:

  | Before                                       | Now                                                |
  | -------------------------------------------- | -------------------------------------------------- |
  | `addBookmark(pdf, "One", { page, y })`       | `addBookmark(pdf, "One", { target: { page, y } })` |
  | `addBookmark(pdf, "Web", { url })`           | `addBookmark(pdf, "Web", { target: { url } })`     |
  | `bookmark.destination?.page`, `bookmark.url` | `bookmark.target?.page`, `bookmark.target?.url`    |
  | `annotation.destination`, `annotation.url`   | `annotation.target`                                |

- `setInfoEntry(pdf, { name, value: null })` takes an entry away. With `undefined`, it did.
- `matrix.then(next)` is `matrix.andThen(next)`. Because of the old name, `await` took a `Matrix` for a promise, so an async
  function that gives `page.matrix` never came to an end.
- `font.metrics` has only what [the documentation](docs/api.md#fonts-images-and-measures) tells about: `ascent`, `descent`, `lineGap`, `capHeight`
  and `xHeight`. The others were for the file that Kradat writes: `bbox`, `italicAngle`, `stemV` and `fixedPitch`.
- In `fillForm()`, `undefined` leaves a field as it is, and `null` clears it. Both cleared it. So `getFormValues()` gives `null` where
  nothing is chosen, which also stays in JSON.
- `parseFdf(file)` gives an object with the `values`, so that there can be more of the file later. They have `null` where nothing is
  chosen, too:

  | Before                          | Now                                    |
  | ------------------------------- | -------------------------------------- |
  | `fillForm(pdf, parseFdf(file))` | `fillForm(pdf, parseFdf(file).values)` |

- For TypeScript, `annotation.type` is one of the kinds that PDF files have, and not any text. So `annotation.type === "Link"` tells that
  it is a `PdfLink`, and only one of these has a `target` to change. `getAnnotations()` gives a list of `AnyAnnotation`, which fits
  where a list of `PdfAnnotation` was.
- `annotation.color` is the color of a sign, a mark or a text. Lines and shapes have a `stroke` and a `fill`, as the functions that add
  them. For a text box, it was the color of the area, which is `fill` now.
- `annotation.box` of a rectangle or an ellipse is what it was drawn around, without the outer half of its line.
- What `drawGroup(page, options, draw)` gives to `draw` is a `Canvas` for TypeScript, and not a page. Comments, links and form fields
  do not go into a group: they were beside it. Use the `page` for them.
- A page of another document has the error code `foreign-object` everywhere, and what was removed has `invalid-use`. For form fields, it
  was the other way round.
- `field.signature` of a signature field is `field.isSigned`, which is `true` or `false`, as `pdf.isSigned` is. The object is
  `field.dict.dict("V")`. What it says is in the result of `checkSignatures()`.
- `getXmpProperties()` gives a list for a property that is one, such as `["Doe, Jane", "Roe"]` for authors. It was one text,
  `"Doe, Jane, Roe"`. For a text in several languages, it is that of the default one, and not all of them with commas.
  `updateXmpProperties()` takes lists as well.
- The style of a fragment of text has its fonts in `font`, as the options have, and not in `fonts`. So `fragment.style` can be
  used as options again.
- `sign()` of a `Signer` can give an `ArrayBuffer`, as Web Crypto does. If you call the `sign()` of one yourself, put
  `new Uint8Array(…)` around the result.
- For TypeScript, what `checkSignatures()`, `addPagesFrom()` and `extractFontAxes()` give is read-only, as all other results are, and the
  `layer` of `drawGroup()` is a `PdfLayer`. A stamp or a page looked right there as well.
- If a bookmark or a link has both a `url` and a `page`, it leads nowhere, and Kradat tells you. It was one of them. With both a `fit`
  and a `zoom`, neither counts.
- `findText()` finds more: words that go on in the next line behind a hyphen, also with a regular expression, addresses that go on
  behind a sign, and words in Thai, Chinese, Japanese and Korean. So `redact()` with what it gives takes more out, which was left
  before.
- A text where a number, `true` or `false` belongs does not count, and Kradat tells you. `visible: "false"` was visible, and
  `width: "20"` made a wrong file. The same goes for `NaN` as a number, and a cell of a table does not say "NaN" anymore.
- A value that is no text is the same everywhere: a number is written, and `NaN` or `{}` is not. `drawText()` wrote "NaN", and the title of a
  bookmark was empty for `5`. In `updateXmpProperties()`, a wrong value stays as it was, and does not stop the program in
  production.
- `addMarkup()`, `addLink()` and `extractTextIn()` do not take what `findText()` has found on another page: that is an error, also in
  production. They took the same place on the wrong page.
- `fillForm()` fills in nothing if one of the values cannot be. The fields before it were filled in.
- A text box shows its new text if you change its `contents`, as people see it then in all viewers. The file only had the new
  text, and viewers went on to show the old one.

### New

- `updatePdf()`, `updateInfo()`, `updatePage()`, `updateBookmark()`, `updateLayer()`, `updateAnnotation()` and `updateField()` change
  several values at once. All of them are looked at first: during development, nothing changes if one is wrong.
- `null` takes away what could only be replaced: the `cropBox`, `bleedBox`, `trimBox` and `artBox` of a page, the `color` and the `target`
  of a bookmark, and the `contents` and the `author` of a comment.
- `updateField(button, { stamp: null })` takes a drawing away, so that a button shows its text again. A field for a signature
  is empty then.
- `annotation.target` is there for all annotations of `getAnnotations()`. TypeScript only knew where they lead to for what `addLink()`
  gives.
- Apps that read form fields, but do not change them, are smaller. To load a file, read its fields and save it, a browser gets 107 KB
  instead of 135 (gzip).
- [The reference](https://vimutti77.github.io/kradat/api/) says for each name what happens without it, and what `null` does. The names of
  options lead to it.
- `extractPages()` goes on with the `plugins`, `onError`, `onWarning`, `autoTag` and `linkStyle` of the document that the pages
  come from. It has these options now, and so has `mergePdfs()`.
- `extractPages()` keeps the `direction` of the document, so that viewers show the pages of a book in Arabic side by side in the
  right order. `mergePdfs()` does it if all documents have the same one. If not, there is a warning, and also if they have no tags
  and not the same `language`.
- Attachments, and fields that are on no page, come along with `addPagesFrom()` and `extractPages()` also if you list all pages, such
  as to turn their order around.
- The `data` of an image file can be given to `new Blob()` in TypeScript without a copy.

### Fixed

- Kradat tells you about more that did nothing, or something else, without a word:
  - functions that draw and are `async`, as for `drawGroup()`, cells and patterns: what they drew later was outside of the group
  - a `layer` that is none, such as a stamp: everyone could see what should be hidden
  - a `target` for what is no link, and a place of a bookmark without its `page`
  - the size of a signature field that is not in the options, where it belongs: nobody could see the field
  - a plugin without `await`, a function that makes one but was not called, plugins that are not in a list, and those that are
    `async` where they cannot be
  - a signature that goes with its page or its form, as in `removePage()`, `flattenPdf()` and `redact()`
  - a `transform` that is no `Matrix`, a `maxLength` that is no length, and `comb` for a field with several lines
  - changes to a field, a bookmark, a comment, a layer or a page that was removed
  - `savePdf()` if it breaks the signatures of the document, because all of it is written anew
  - links and buttons that lead to a page that is left out by `extractPages()` or `addPagesFrom()`, and attachments and signatures
    that do not come along
  - links, buttons and bookmarks that lead to a page that was removed, when the document is saved
  - form fields, comments and links that `drawPage()` leaves out
  - keywords with a comma, which are several ones in the file, and places that files cannot say for pages that are turned
- Apps with `exactOptionalPropertyTypes`, but without `skipLibCheck`, do not get errors in the types of Kradat anymore.
- `fillForm()` with `FormData`, a `Map` or a list did nothing. It is an error now that says what to do.
- A button with a new `text` has that for screen readers too, if they said the old one.
- A text box that you add without a size grows with its text. It could be too small for the end of it, and then viewers do not show it.
- What was read can be written back, and changes nothing. `fillForm(pdf, getFormValues(pdf))` was an error for values that are none
  of the options, longer than the field allows, or in letters that no font has. For a text box, the same `contents` as before lost its
  look, and `setXmpProperties()` lost the history of a file. It also leaves a value as it is with `undefined` now, as `fillForm()` does.
- Parts of XMP metadata that are written as attributes, as Adobe does it, are not taken for empty texts, and addresses in
  `rdf:resource` are found.
- If you change where a link leads to, screen readers do not say the old address anymore.
- `addBookmark()` does not put a bookmark in front of one of another document.
- The color and the size of the sign of a check box or a radio button change what people see. Only viewers that draw it themselves took
  notice.
- The color of a field that is at several places changes at all of them, and their sizes and sides stay. All places took them from the
  first one.
- A new field is on the left and can be filled in, if you do not say something else. It was as the form or the group in the file said, and
  `align: "left"` did nothing then.
- A text box of a file keeps the size and the color that people saw if its text changes. Other programs often leave another one in the
  file, which it had then.
- Keywords that are no texts, such as `null`, are told, and the old ones stay. They were written as an empty text.
- The `rest` of a text with an `ellipsis` does not begin with an empty line.
- `drawSvg()` takes `fonts` with a name such as "script", which was an error.
- A plugin whose `script` has the flag `g` or `y` shaped only every second text.
- PDF/A allows lists in the metadata that programs have added, and Kradat says in the file what they are.
- Kradat says so if something is lost because a page or a bookmark was removed before: comments and links on such a page,
  links and bookmarks that lead to it, and bookmarks below a removed one. That was silent. These are errors in development, and
  warnings in production. Drawings on such a page are always only a warning, because `drawPage()` can still draw the page.
- `addAttachment(other, attachment)` puts a file of one document into another. It said that the file has no bytes.
- What is drawn with a tag on a page that was removed leaves no empty tag in the document anymore.
- Radio buttons on several pages keep their values if one of the pages is removed or left out, as in `removePage()` and
  `extractPages()`. The values of the first ones were given to those that stayed, so "blue" became "green". If the chosen button
  itself goes, the group has no value anymore, and there is a warning.
- Radio buttons on a page that was removed do not count anymore when documents are merged with `mergeFields`. Two groups
  became one, although one of them had lost a button.
- A form field that a damaged file has on two pages stays when one of them is removed.
- A field is not lost anymore if one of its places gets a name of its own in its dictionary.
- `extractPages()` and `addPagesFrom()` do not take form fields and comments along from pages that are left out, see above. A button
  that empties or hides such a field knows it by its name now.
- Comments of a page that was removed are not in the file anymore if an answer on another page led to them.
- An annotation that a file has on two pages is on both of them in the copy as well.
- Links that have the number of a page, as some programs write them, lead to the same page after others were added, moved or
  removed, and in a copy.
- Links that do more than one thing keep the rest of it when pages are copied, also if the place has a name.
- Radio buttons keep their numbers in line with their values when some of them are removed. Viewers sent another value than the
  one that people had chosen.
- Options with the same `value`, but another `label`, are shown as they were chosen.
- A new text or color for a button of a file does not change others that share these colors in the file.
- What a field has from the group above it can be taken away, such as its `value` or `readOnly`. It came back from there.
- Forms that are in the old XFA format too lose it with each change, and not only with a new value. Some viewers show only that
  format, so nobody saw the change.
- `text` and `stamp` for one button stop the program only in development.
- `direction` can be changed if a damaged file has something else in its place.
- Bookmarks of files that do not say how many are below them can be opened and closed.
- A `cropBox` without an area or beside the `mediaBox`, and a `zoom` of 0 or less, are told.
- `false` or an empty text where only `null` takes something away is told. It did nothing.
- Several authors stay several ones in the metadata if you write back what `pdf.info.author` says.

### Changed

- If you put a wrong value into the `rest` of a text, such as a color that is none, you hear of it when that part is drawn,
  and not for each page before.

### Faster

Much of this took four times as long for twice as many, and does not anymore.

- Dividing a document into its pages with `extractPages()` or `addPagesFrom()`. For 2000 pages with three links to named
  places each, it took 3 seconds, and takes less than 0.1 now. The same goes for form fields, and for page labels. Bookmarks take about
  a tenth of the time.
- Long texts that go on over many pages, above all with parts that look different. 80,000 words took about 2 seconds, and
  take less than half a second now.
- Adding many fields with names such as `rows.r1.name`: 4000 took more than a second, and take an eighth of that now.
- Removing the pages of a form one by one, choosing many options of a list, and removing a comment with a long chain of
  answers.
- Setting many properties of XMP metadata at once, and changing bookmarks of files that do not say what is in front of them.

## 0.4.0

What was still named or done differently from everything else of its kind is alike now, so that version 1.0 does not have to
change it. Most of it is a new name. TypeScript shows nearly all of the places, and Kradat tells you about the old names of
options. Merging, tables and PNG files are faster, too.

### What you have to change

- The size of text is `fontSize` everywhere, as in CSS. It was `size` when you write text, but `fontSize` in what
  `extractText()` gives. This goes for `drawText()`, `layoutText()`, `drawTable()` and its cells, `addTextBoxAnnotation()`,
  `redact()`, form fields, `setFieldStyle()` and `addFieldPlace()`:

  | Before                                         | Now                                                |
  | ---------------------------------------------- | -------------------------------------------------- |
  | `drawText(page, { text, x, y }, { size: 24 })` | `drawText(page, { text, x, y }, { fontSize: 24 })` |

  `addPage(pdf, { size: "a4" })` stays. TypeScript does not see the old name in options that come in a variable, so Kradat
  tells you about it: as an error in development, and as a warning in production.

- No function begins with `read` anymore. `parse` gives all of a file as data, `extract` a part of a page or a file, and `get`
  what can also be changed. What the functions do is the same:

  | Before               | Now                   |
  | -------------------- | --------------------- |
  | `readText()`         | `extractText()`       |
  | `getTextIn()`        | `extractTextIn()`     |
  | `readImages()`       | `extractImages()`     |
  | `readAxes()`         | `extractFontAxes()`   |
  | `readFdf()`          | `parseFdf()`          |
  | `readCertificates()` | `parseCertificates()` |
  | `readFormValues()`   | `getFormValues()`     |
  | `ReadTextOptions`    | `ExtractTextOptions`  |

- These are different, so that everything of a kind works in the same way:

  | Before                                                    | Now                                                                                       |
  | --------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
  | `addTimestamp(pdf, server)`                               | `timestampPdf(pdf, server)`                                                               |
  | `setTargetStandards(pdf, standards, { title, language })` | `pdf.info.title = title`, `pdf.language = language`, `setTargetStandards(pdf, standards)` |
  | `setBookmark(bookmark, { bold, italic, color })`          | `bookmark.bold = bold`, `bookmark.italic = italic`, `bookmark.color = color`              |
  | `setBookmark(bookmark, { page, y })` or `{ url }`         | `setBookmarkTarget(bookmark, { page, y })` or `{ url }`                                   |
  | `addPagesFrom(pdf, other, { bookmarks: false })`          | `addPagesFrom(pdf, other, { keepBookmarks: false })`                                      |
  | `if (removeAttachment(pdf, name))`                        | `if (getAttachment(pdf, name))`, and then `removeAttachment(pdf, name)`                   |

- The `options` of a radio group are objects with a `value`, as those of dropdowns and list boxes, and as `addRadioGroup()`
  takes them. They were texts: `group.options.map(({ value }) => value)` gives these.
- What is only a copy is read-only for TypeScript, such as `page.mediaBox`, `annotation.box`, `pdf.info.keywords` and
  `field.options`. Code like `page.mediaBox.width = 100` did nothing. Set all of it instead:
  `page.mediaBox = { ...page.mediaBox, width: 100 }`. If you need a list that you can change, make one: `[...pdf.info.keywords]`.
- `pdf.objects` has only what [the documentation](docs/api.md#the-objects-of-a-file) tells about. The types also had functions
  that only Kradat needs, such as `rebase()` and `tidy()`. Get a `PdfRef` from `pdf.objects.ref()`, and not with `new`.
- `addXmp()` and `saveSignedPdf()` are gone. `setTargetStandards()` and `setXmpProperties()` add XMP metadata, and `sign()` takes
  a `Signer` of your own. If you need one of them for something else, please
  [write an issue](https://github.com/vimutti77/kradat/issues).

### New

- `getLayers()`, `getBookmarks()`, `getAttachments()`, `annotation.file` and `field.places` give the same objects each time, as
  `getFields()` and `getAnnotations()` do. So `getLayers(pdf).includes(layer)` works.
- `mergePdfs()` and `extractPages()` warn if form fields or attachments get another name, because theirs is taken.

### Fixed

- The name of a file in place of its bytes, as in `loadPdf("a.pdf")`, is an error that says so, with the code `invalid-use`.
  It said that the file is damaged, with the code `invalid-file`.
- A `Promise` in place of bytes is an error too. `addAttachment()` made an empty file of it, and nobody heard of it.
- `createSigner()` does not repeat a private key in its error anymore, if the key is a text and not its bytes. If your app did
  that with an older version, the key can be in its logs. It takes the bytes of a key in an `ArrayBuffer` now, too.
- `extractStaticFont()` changed the font file that it was given, if that is an `ArrayBuffer`. Then other looks of the same file
  could be wrong.
- `checkSignatures()` and `extendSignatures()` could see changes that were made to the file while they wait.
- Whoever changed the `metrics` of a standard font changed them for all documents, so that lines were higher or lower there. That
  is an error now.
- A title in several languages lost the other ones if `pdf.info.title` was set to what it is already.

### Faster

- Merging many files of the same form, whose fields need other names in each. 400 files with 50 fields took 3 seconds, and
  take half a second now.
- Merging other files takes about a quarter less time, and changing one about a third. Line endings in Thai are found
  faster too.
- PNG files with an alpha channel, such as screenshots, take about a third to half less time on Bun, and a tenth to a
  quarter less on Node.js and in browsers. The same goes for redacting a part of a PNG file. The files are the same as
  before.
- `extractTextIn()` for many areas of a page, such as the cells of a table: 500 areas take a fifth of the time or less.
- Merging many files whose attachments have the same name, such as invoices with `factur-x.xml`. 2000 of them took more than
  a second, and take a seventh of that now.
- Reading and changing `pdf.info` in files with much XMP metadata, such as those of design programs. It is read once now, and
  not again for each value.
- Tables with an embedded font, and redacting a part of a JPEG file.

## 0.3.0

`kradat` has everything now, also signatures, PDF/A and PDF/UA, SVG files, variable fonts and WOFF2. Only the plugins are
packages of their own. So there is one thing to install, and `k.` shows all functions. Apps do not get larger: bundlers
leave out what they do not use. Without a bundler, browsers load all of it, which is 355 KB with gzip now.

### What you have to change

- Remove `@kradat/sign`, `@kradat/standards`, `@kradat/svg`, `@kradat/variable-fonts` and `@kradat/woff2`. There will be no
  new versions of them. Import from `kradat` what you have from them. With `import * as k from "kradat"`,
  they are `k.sign`, `k.drawSvg` and so on:

  | Before                                                      | Now                                           |
  | ----------------------------------------------------------- | --------------------------------------------- |
  | `import { readP12, sign } from "@kradat/sign"`              | `import { loadP12, sign } from "kradat"`      |
  | `import { verifyStandards } from "@kradat/standards"`       | `import { setTargetStandards } from "kradat"` |
  | `import { drawSvg } from "@kradat/svg"`                     | `import { drawSvg } from "kradat"`            |
  | `import { createStaticFont } from "@kradat/variable-fonts"` | `import { extractStaticFont } from "kradat"`  |
  | `import { readWoff2 } from "@kradat/woff2"`                 | `import { decompressWoff2 } from "kradat"`    |

- Some functions have a new name, which says better what they give. All others are called as before, except for
  `verifyStandards()`:

  | Before                             | Now                            | Why                                                                             |
  | ---------------------------------- | ------------------------------ | ------------------------------------------------------------------------------- |
  | `readWoff2()`                      | `decompressWoff2()`            | It gives another font file                                                      |
  | `createStaticFont()`               | `extractStaticFont()`          | It gives a font file too, with a part of what was in the first                  |
  | `readP12()`                        | `loadP12()`                    | It gives something that signs                                                   |
  | `readXmpProperties()`              | `getXmpProperties()`           | There is `setXmpProperties()`                                                   |
  | `setFieldLook()`                   | `setFieldStamp()`              | It shows a stamp. `setFieldStyle()` is for the text                             |
  | `addListField()`, `getListField()` | `addListBox()`, `getListBox()` | That is what others call it. The types are `PdfListBox` and `AddListBoxOptions` |
  | The type `PdfPushButton`           | `PdfButton`                    | It is what `getButton()` gives                                                  |

- `verifyStandards()` is `setTargetStandards()`, which you can call at any time, and not only when everything is drawn.
  `savePdf()` does the rest, and `pdf.standards` tells after that which standards the document follows:

  ```ts
  // Before
  const passed = verifyStandards(pdf, ["PDF/A-3u"]);
  const bytes = savePdf(pdf);

  // Now
  setTargetStandards(pdf, ["PDF/A-3u"]);

  const bytes = savePdf(pdf);
  const passed = pdf.standards;
  ```

  A standard that the document does not follow yet stays the target. It was forgotten before, until the next call.

- `kradat/internal` is gone. It was only for these packages.

## 0.2.0

What was a method is a function now, so that apps load only what they use. New are tables, tags for screen readers,
PDF/A and PDF/UA, SVG files, gradients, buttons in forms, images out of documents, blacking out for good, and
signatures that can be checked for years. Four packages are new: `@kradat/standards`, `@kradat/svg`,
`@kradat/variable-fonts` and `@kradat/woff2`.

### What you have to change

- All packages need Node.js 22 or later. Node.js 20 has not had any security fixes since April 2026.
- All methods are functions, which you import from `kradat`. Bundlers leave out those that an app does not use, so an app
  that only writes text loads 117 KB with gzip, and not the 227 KB of all of it. What was in front of the dot comes first:
  `pdf.addPagesFrom(other)` is `addPagesFrom(pdf, other)`. With `import * as k from "kradat"`, editors still suggest all
  of them after the dot. Properties are what they were, such as `page.rotation = 90`. These have a new name as well:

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
  | `field.setLook(stamp)` of a signature                                | `setFieldLook(field, stamp)`                                                                                           |
  | `Font.load(file)`, `Font.standard(name)`                             | `loadFont(file)`, `getStandardFont(name)`                                                                              |
  | `font.supports(text)`                                                | `findMissingLetters(font, text).length === 0`                                                                          |
  | `font.missing(text)`                                                 | `findMissingLetters(font, text)`                                                                                       |
  | `PdfImage.load(file)`                                                | `loadImage(file)`                                                                                                      |
  | `certificate.equals(other)` of `@kradat/sign`                        | `isSameCertificate(certificate, other)`                                                                                |

- Options are only what can be left out. What a function needs comes before them. If that is one thing, it is given as it
  is, such as `addLayer(pdf, "Notes")`. If it is more, it is an object with a name for each:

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

- `annotation.type` and the `style` of `addMarkup()` have the names of PDF files, as attachments do: `Highlight`,
  `Underline`, `StrikeOut`, `Squiggly`, `Link` and `Stamp` instead of the same with a small first letter, `Text` instead of
  `note`, and `FreeText` instead of `textBox`.
- `blend` and the `fit` of links and bookmarks have the names of PDF files as well: `Multiply` instead of `multiply`,
  `ColorDodge` instead of `color-dodge`, `Fit` instead of `page`, and `FitH` instead of `width`. The `fit` of images stays
  as it is.
- `onError` takes the place of the options `missing` and `onMissing` of `createPdf()` and `loadPdf()`. It gets a `PdfError`
  with the `code`, the `message`, and the letters as its `text`. Throw it instead of `missing: "throw"`, and do not throw it
  instead of `missing: "box"`. A single text has no option `missing` anymore. Without `onError`, letters that no font has
  are what they were: an error during development, and a box with a warning in production.
- Wrong values for drawings, comments, pages and form fields, such as the color `#red`, an `opacity` of 2, the page size
  `A4`, or an image that is damaged, are no longer an error in production, but
  [a warning](docs/documents.md#errors-in-development-and-production), and something else takes their place. In a part of a text, that
  is the look of what is around it. Throw them in `onError` if they have to stop your program.
- A word that an option does not know, such as `align: "middle"`, is an error during development, and a warning in
  production, which goes on as without the option. Some of them did nothing, or something else, without saying so, and
  others stopped your program.
- Only `undefined` means that something is not given. `null` is a wrong value now, and so is `""` where no text belongs,
  such as `color: ""`. Before, `x: null` drew something at the left side of the page, `title: null` stopped your program,
  and most others did nothing, all without a word. Now it is an error during development, and a warning in production. For
  data with `null` in it, write `color: customer.color ?? undefined`. Only the values of `fillForm()` can be `null`, which
  clears a field. A place or size that is a text, such as `x: "50"`, is no number, so the drawing is left out.
- Some values that Kradat cannot go on without are an error in production too: the `data` of `addAttachment()` that is no
  file, which was attached as an empty one, the `value` of a checkbox that is not `true` or `false`, and texts or lists that
  signatures, forms and `mergePdfs()` need.
- `addAttachment()` with a name that is taken does not replace the file anymore, so that nothing gets lost without anybody
  asking for it. That is an error during development, and the new file has another name in production, with a warning. To
  replace a file, use `removeAttachment()` first. For the name of a new form field, it is the same.
- `getAttachment()` and `removeAttachment()` take the `name` that the attachment has. Some programs keep files under another
  one, so that Kradat did not find them, or `addAttachment()` replaced a file with another name.
- `protectPdf()` is an error if it protects nothing, such as without a password and `permissions`, or if a password is there
  but empty or undefined. Everyone could open such a document, and with an empty `ownerPassword` also do everything with
  it, whatever the `userPassword` was.
- `protectPdf()` does not take `permissions` or an `algorithm` that it does not know. Before, a wrong spelling such as
  `printing: false` allowed what you wanted to forbid.

### New

Documents and pages:

- [PDF/A](docs/pdf-a.md), for documents that are kept for years, and for invoices with XML such as Factur-X. The new
  package `@kradat/standards` makes them with `verifyStandards(pdf, ["PDF/A-3u"])`, and says what is not allowed.
  `PDF/A-2b` and `PDF/A-3b` are for files where nobody knows the letters, such as scans.
- [Tags for screen readers](docs/accessibility.md). `createPdf({ tagged: true })` makes documents that have them, and `tag`
  and `alt` say what a drawing is. There are also tags for tables of contents and footnotes.
- [PDF/UA](docs/accessibility.md#check-a-document-for-pdfua), the standard for documents that everyone can read. With `PDF/UA-1`,
  `verifyStandards()` says what is missing, such as the label of a form field.
- What is drawn on a file that has tags gets one too, so that screen readers find it.
  `loadPdf(file, { autoTag: false })` leaves that to you.
- Pages [take their tags along](docs/accessibility.md#merge-and-split) when they are copied, merged and moved. Use
  `keepTags: false` for `mergePdfs()` and `extractPages()` if nobody needs them. If only some of the files have tags, there
  is a warning about the pages without any.
- [Numbers of pages](docs/documents.md#number-the-pages) such as "iv" or "A-3", for viewers. Merged pages keep those that
  they had, or go on with the others with `continuePageLabels: true`. If you add a page, the others keep theirs, or go up
  by one with `shiftPageLabels: true`.
- `redact()` [takes names and numbers out](docs/documents.md#redact-black-out-names-and-numbers) of pages for good: text, lines, the
  pixels of pictures, comments, links and form fields. With `text: "[Name]"`, it says what was there, for screen readers
  too. It also takes [what somebody has marked](docs/documents.md#let-somebody-check-it-first), such as in Acrobat, and
  covers it as the mark says.
- `flattenLayers(pdf)` [removes hidden layers](docs/drawing.md#remove-hidden-layers) from the file for good, all of them or
  only some.
- Links and bookmarks can fit [all kinds of parts](docs/documents.md#bookmarks) of a page into the window, such as an area
  with `FitR`. Bookmarks of other programs that do so no longer show the whole page after documents were merged.
- `onWarning` gets the warnings of `createPdf()`, `loadPdf()`, `mergePdfs()` and `extractPages()`, such as for your log.
  `onError` only gets what is an error during development, so that you can throw all of it.

Drawing and reading:

- [`drawTable()`](docs/drawing.md#tables) draws tables, also over several pages, with cells over several columns and rows,
  pictures in them, a `foot` for totals, and lines for each side of a cell. Screen readers know what the cells are.
- SVG files, with the new package `@kradat/svg`: `drawSvg(page, { svg: file, x: 40, y: 40 }, { width: 200 })`.
- [Bold, narrow and other looks of variable fonts](docs/drawing.md#variable-fonts), such as most of Google Fonts,
  with the new package `@kradat/variable-fonts`: `loadFont(createStaticFont(file, { wght: 700 }))`.
- WOFF2 fonts, with the new package `@kradat/woff2`: `loadFont(readWoff2(file))`.
- Shapes, lines and text can have [gradients](docs/drawing.md#gradients), such as `fill: { linear: ["#06c", "#0cf"] }`, or
  `radial`. Their colors can have an `opacity`, so that something can fade out.
- Shapes can be full of [a drawing that is repeated](docs/drawing.md#patterns): `fill: { pattern, width, height }`.
- Letters can have a line around them, with `outline`.
- Groups have a `mask`, which shows some parts of them more than others. With `isolate`, what is in them does not mix with
  what is behind them.
- A text, or a part of it, can have a [`link`](docs/annotations.md#add-links), also on a stamp. `linkStyle` says how links
  look.
- `loadImage(file).dpi` says how many pixels per inch an image has, to draw a [scan](docs/drawing.md#images) as large as the
  paper was.
- [`readImages(page)`](docs/reading-text.md#images) gets the images out of a document, as JPEG and PNG files that look as on
  the page. It reads scans of all kinds, also those with JBIG2, and makes PNG files of JPEG 2000 images as well, which few
  programs open. `keepOriginal: true` gives the JPEG and JPEG 2000 files of the document. If a part of an image is
  missing, there is a warning, and `maxPixels` allows larger ones.
- `readText(page, { detectColumns: false })` reads [row by row](docs/reading-text.md#columns-and-tables), for tables.

Comments, forms and signatures:

- Comments can be [lines, arrows, rectangles, ellipses, polygons and handwriting](docs/annotations.md#highlight-and-comment):
  `addLineAnnotation()` and others.
- Comments can have [answers](docs/annotations.md#read-change-and-remove) with `addReply()`, and `annotation.replies` has
  them. `addFileAnnotation()` puts a file on a page, and `annotation.file` reads one.
- [Buttons in forms](docs/forms.md#add-a-button) that send, empty or print a form, or open a page. `readFdf()` reads on the server
  what they send.
- A form field can be [at several places](docs/forms.md#show-one-field-in-several-places), with `addFieldPlace()`, such as the name
  of a customer on each page. With `mergeFields: true`, fields with the same name become one when documents are merged.
  Without it, they still get different names.
- `checkSignatures()` finds out if [somebody that you trust](docs/signatures.md#check-who-signed) vouches for who has
  signed, with the option `trustedCertificates`. `checkRevocation` says how to find out if they have
  [revoked the certificate](docs/signatures.md#revoked-certificates), and what nobody knows is not trusted.
- Signatures that can be [checked for years](docs/signatures.md#long-term-signatures), also after the
  certificates have expired: the `level` `B-LT` or `B-LTA` for `sign()`, and `extendSignatures()` for files that are signed
  already. `addTimestamp()` confirms when a document was there.

And a [reference](https://vimutti77.github.io/kradat/api/) of all functions and options, with their types and defaults.
Editors show the same.

### Faster and smaller

- `kradat` and `@kradat/sign` have no dependencies anymore. Encryption comes from Node.js and Bun, and browsers use code of
  Kradat.
- Much faster, above all for reading and writing text, and for files with PNG pictures.
- Documents with thousands of pages, form fields, attachments, links or comments do not take minutes anymore, and texts
  that go on over many pages neither. Merging 300 invoices that have an XML file each took 17 seconds, and takes 0.1 now.
- What documents have in common, such as a logo or a font, is in the file only once after merging them: 300 invoices with
  the same logo were 43 MB, and are 0.3 MB now.
- Reading the text of a page with a wide table no longer takes minutes. It took 19 seconds for 20 columns, and almost
  twice as long for each column more, and takes 0.02 now. Neither do pages with the same letter at thousands of places,
  and texts with thousands of lines, or of accents on one letter.
- Damaged pages, fonts and PNG files no longer take minutes or all memory, and damaged keys and pictures give a `PdfError`.
- Small files whose parts use each other many times no longer keep a server busy for years: rules about layers, bookmarks
  in several lists, form fields, and what was added after a signature. Each bookmark is only in the first list that has
  it.

### Fixed

Documents and pages:

- A file that says it is PDF/A does not say it anymore [when you change it](docs/pdf-a.md#existing-files) and it cannot
  be PDF/A, such as with a password or with Helvetica. If something else is new, there is a warning that nobody has checked
  it. PDF/A-1 files are saved without `objectStreams`, which they cannot have.
- Documents from `extractPages()` keep the `language`, and those from `mergePdfs()` do if all files have the same one, or if
  they have tags.
- A new title or author is no longer lost in files that have them in the trailer itself, when only the changes are saved.
- A date that is none, such as `new Date("")`, no longer stops production. It is left out with a warning.
- Files that are written anew have a page tree without damage, even if that of the original was damaged.
- Pages are found also if the page tree is damaged or lost, and form fields if the fields above them do not list them.
- Some protected files could not be opened anymore after they were saved, and some damaged ones could not be saved.
- Files with names that have no letters can be read again after they were saved.
- Pages with a `UserUnit`, such as large plans, have the size that viewers show, and what you draw on them does too.
- Attachments that get a new name because two merged documents have the same one show it in viewers, too.
- A link or a bookmark to a page of another document is an error at once, and not when the document is saved. Those to a
  place with a number like `NaN` no longer make it impossible to save the document in production.
- An address alone as a target, such as `addLink(page, { area, target: "https://…" })`, no longer stops production. There is
  no link then, and the error says how to write it. Neither does a URL with half of an emoji.
- To remove or flatten something twice does nothing the second time. A bookmark that was removed twice took others with it.
- `drawPage()` with a page of another document leaves hidden layers hidden.

Text:

- Much more text can be read: papers made with TeX, also with accents ("naïve", and not "na¨ıve") and old bitmap fonts,
  small capitals, old figures, bills from the printers of data centers, and fonts of Windows that are not in the file.
- Thai text from Office has its vowel "am": สำนักงาน, and not ส านักงาน.
- Text is not read anymore where a rule such as "layer A, and not layer B" hides it, or in a layer that is only for
  printing. `layer.visible` is right for such layers too.
- Letters with several accents, such as "Ṝ" and "ậ", are not missing anymore if the font has them with only one of the
  accents. "Ș" and "Ț" have a comma, and not a cedilla, if the font has one.
- Accents are on the letter also where a font divides it into several glyphs.
- Letters that a standard font such as Helvetica does not have were all written as the first of them in production, and over
  each other: "ССССССС" instead of "СУВОРОВ". Now each is written as itself, and many viewers can show it.
- Lines under a text no longer go on below the space where the text goes on in the next line.
- Going on with the `rest` of a text comes to an end, also if no page has space for even one line. There were new pages
  until no memory was left.
- A color such as `{ rgb: [1, 0] }`, which has too few parts, is told and does not damage the page.

Forms:

- Fields that are added with a value get it back when somebody empties the form.
- Fields for numbers show them as the form asks for it, such as "1,234.50" for the value "1234.5", or in red if they are
  less than zero. If you give them "1,234.50", the value is "1234.50" now, because viewers took it for 1.234.
- `fillForm()` also takes numbers for texts and options.
- The text of form fields is where Acrobat puts it, and as large. Before, there was less room for it, so that some texts of
  several lines went on in the next line earlier.
- The signs in check boxes are drawn, and do not need the font ZapfDingbats anymore.
- Viewers go on calculating the totals of a form after `mergePdfs()`, `addPagesFrom()` and `extractPages()`, from the fields
  of the same form. If that is not possible, there is a warning.
- If a page with buttons is copied twice, those that empty or hide fields change the ones on their own page. Buttons that
  hide fields also know their new names.
- Merging with a document that leaves it to the viewer how its form fields look no longer changes the look of all other
  fields. Kradat draws the fields of that document now.

Comments, and making them a part of the page:

- All annotations have `quads`, and not only marked text. So `getTextIn(text, annotation)` gives the words of a highlight
  over several lines, and not all in the box around them.
- A comment that is removed takes the answers to its answers along, and not only its own.
- `flattenPdf()` leaves form fields above the comments, as viewers show them, and draws the boxes around the check marks of
  files made with TCPDF.
- `flattenPdf()` gives [the comments that are left](docs/annotations.md#flatten-make-them-a-part-of-the-page), because nobody
  can say how they look.
- Flattening also draws text boxes, lines, shapes, arrows and handwriting of files that do not say how they look.
  Highlights like that are no longer drawn if they are hidden, and a color that does not exist is not an error anymore.
- Flattening comments leaves files on a page as they are, like links. Only their paper clip was left, and nobody could open
  the file anymore. It also no longer gives back answers that are gone with their comment.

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
