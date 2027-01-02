# How the API is designed

Read this before you propose or add anything that people can import. `packages/test-utils/src/structure.test.ts` checks
the rules that a program can check.

Objects say what there is, and functions do things: `page.rotation` is read, and `updatePage(page, { rotation: 90 })` changes
it, as `drawText(page, { text: "Hi", x: 50, y: 50 })` does. Nothing is set as a property, see
[Changing something](#changing-something). Bundlers leave out functions that an app does not use, but not methods and setters.

## Before you add something

Look for the function that is most like it, and do the same: the parameters, the names of the options, what it gives,
and what happens if something is wrong or missing. Say in the pull request where it differs, and why.

## Where something new belongs

Take the first that fits:

1. Kradat has to call it itself, such as to shape letters: a **plugin**. Each document gets its own, in `plugins`.
2. It says something about one object, needs no options, and does not bring in the code of another feature: a **property**, only
   for reading.
3. It changes what a property says: a name in the **function with `update`** for this kind of object, and no function of its own.
4. Everything else: a **function**.

## Rules for all of them

- Callers see no methods, and no `new`. Only basic values have methods, as `Map` and `Array` do: `Matrix`, `PdfDict`,
  `PdfName`, `PdfString`, `PdfStream`, `PdfRef` and `ObjectStore`. `PdfError` is a class because of `instanceof`. Ask
  before adding to this list. What callers write themselves, such as a plugin or a `Signer`, can have functions.
- What a function changes is one of its parameters. It is `removePage(pdf, page)`, because the document has one page less
  then. `removePage(page)` would change something that nobody sees in the call. So `add…` and `remove…` begin with the
  same: `addNote(page, …)` and `removeAnnotation(page, annotation)`. What only changes itself needs nothing else:
  `updateField(field, changes)`.
- Parameters: what it is done to, then what the function needs, then the options.
  `drawText(page, { text, x, y }, { fontSize })`. [More about them](#parameters-and-options).
- This is not functional programming. A function changes the document that it gets, and does not give a changed copy. It
  gives what is new or what was found: `addPage()` the page, `drawText()` the layout with the `rest`. Only `createPdf`,
  `loadPdf`, `mergePdfs` and `extractPages` make another document. So call it "tree-shakeable functions" in the
  documentation, not "functional", which promises that nothing is changed.
- Names are a verb and a noun, because there is no `page.` in front that would explain them. Only words that say
  everything stay alone, such as `sign` and `redact`, and the units `mm` and `inch`.
- There is one way to do a thing. No method next to a function, no second name, and no option for what another function sets
  already: the title and the language are no options of `setTargetStandards()`.
- Nobody has to remember to call a function last. What can only be known when everything is drawn is set at any time, and
  `savePdf()` does it, as for `setTargetStandards()`. What was reached is a property, such as `pdf.standards`.
- A document that is made of another one, as by `extractPages()`, goes on with its `plugins`, `onError` and the like, unless
  the options say something else.
- Nothing that callers get has a `then`: `await` takes it for a promise that never ends. So it is `matrix.andThen(next)`. The
  linter finds it.
- Nothing is global: no `extend()`, and importing something changes nothing.
- An image keeps every pixel exactly. Only if it has lost quality before, as a lossy WebP file has, and if a PDF file cannot contain
  it as it is, it may become a JPEG file, because pixels take many times more space. An option then keeps every pixel: `lossless`.
  `quality` is a whole number from 1 to 100, as in most programs for images, and its default is 80, as in sharp.
- A plugin gets its options before there is a document that could report something. So a wrong option of a plugin is always an
  error, in production too.
- Functions are synchronous, unless they have to wait for the network or Web Crypto.

All examples write `import * as k from "kradat"`, and `k.drawText(…)`: editors suggest all functions after `k.` then, and
bundlers leave out as much as with names. The name is `k` because `pdf` is what examples call a document. Plugins are
imported by name, such as `harfbuzz`. Texts, tables and error messages have the names alone: `drawText()`.

## Parameters and options

1. **What it is done to** is what changes: the document, a page, or one thing. For what is below something else, it is
   that: `addReply(comment, …)`, `addBookmark(bookmark, …)`. If what comes next belongs to another document, that is a
   `PdfError`.
2. **The main value** is everything that the function needs, and nothing else. One thing is given as it is:
   `addLayer(pdf, "Notes")`, `redact(page, area)`. Several are an object with a name for each:
   `drawText(page, { text, x, y })`, `addAttachment(pdf, { name, data })`.
3. **The options** are everything that can be left out, and nothing else. They are always an object, also if there is
   only one.

So no function has more than three parameters, except for a callback at the very end, as in
`drawGroup(page, options, draw)`. A `width` is a part of the main value of `drawRectangle()`, which needs it, and an
option of `drawText()`, which does not. `structure.test.ts` checks all of this.

- Things are given as objects. A name does as well where it says which one, as in `removeAttachment(pdf, "a.txt")`, where
  it is data, as the keys of `fillForm()`, or where the thing may not be there yet, as the `field` of `sign()`. To choose
  several pages, there are numbers: `extractPages(pdf, [0, 2])`. The first is always 0.
- `false` turns an option off: `linkStyle: false`. Not `"none"` or `"never"`, unless it is a word of the PDF standard,
  such as `style: "None"` for numbers of pages. `allowedChanges: "nothing"` does not turn anything off: it certifies the
  document.
- `keep…` is for what stays, instead of being left out or converted: `keepTags`, `keepPageLabels`. One that keeps an entry
  of the PDF file has the name of that entry, and each entry has its own: `keepPieceInfo`, `keepOutputIntents`. What nobody
  sees and what can contain more than the pages is left out by default. What decides how the pages look or print is kept.
- Every function that returns the bytes of a document has the options of `savePdf()`, with the same defaults: `sign()` and
  `timestampPdf()` too.
- The type of the options has the name of the function: `AddPageOptions` for `addPage()`. Types that several functions
  share say what they are, such as `PictureOptions`.
- An option that exists elsewhere has the same name, the same kind of value and the same default. One that does something
  is a verb and a noun: `splitRows`, `repeatFoot`, `mergeFields`.
- Every function that takes bytes takes `Uint8Array | ArrayBuffer`. What is neither, such as the name of a file or a
  `Promise`, is an error that says so. `given-files.test.ts` tries all of them. What callers write themselves can give both
  as well, such as `sign()` of a `Signer`.
- What callers draw with, as in `drawGroup(page, options, draw)`, cannot be `async`: it would draw later, and outside of the group.
  `runDraw()` calls all of them, and tells it. It gets a `Canvas`, also on a page, because comments and links do not go into a group.
- If a function has several forms, the usual one is the first: editors show that one to whoever begins to type.

## Reading and writing

- What can be read has the same name and form as what is written. Text is drawn with a `fontSize`, and has a `fontSize` when
  it is read.
- What can be read can be less than what was written, but not something else: `options` are objects with a `value` for all
  fields that have them. Where a field is, is only in its `places`, because a value can be at several of them, or on no page.
- Several texts are a list, and never one text with commas between them: nobody can take that apart again. Only `pdf.info.author` is one
  text, because a file has one entry for all authors. PDF/A-1 allows only a single entry in the metadata as well, and both have to be
  the same (ISO 19005-1, 6.7.3).
- What Kradat has no function for is in `dict`, and no other property gives an object of the PDF file. Otherwise, there could
  never be something better in its place. So it is `field.isSigned`, and the object is `field.dict.dict("V")`.
- What was read can be written back, and that changes nothing. So a value that is none of the `options` of a field stays, if the
  field has it already. `update.test.ts` tries it for all that can be changed. The other way round is no promise: an empty text field
  gives `""`, also if it was set to `null`.
- What says which kind something is, such as `annotation.type`, is a list of all that the standard has, and not also any text. Otherwise,
  TypeScript cannot tell the kinds apart. Damaged files can have something else there, as the comment says.
- Lists of kinds that no standard defines, such as the `code` of an error or the `problems` of a signature, can get more kinds in any
  version. The documentation tells callers to have a `default`.
- What is in the document is the same object each time that it is read, and the one that `add…` gave. So
  `getLayers(pdf).includes(layer)` says whether it is still there.
- What a function gives is an object if there can be more of it later, also with one part: `parseFdf(file).values`. A file has
  more than its values, such as comments.
- What is only a copy is `Readonly`, also each list. Otherwise `page.mediaBox.width = 100` looks right, and does nothing.
  `structure.test.ts` checks the properties, and the objects that functions give. Lists that functions give are new each
  time, so callers can sort them. What several documents share is frozen as well, such as `font.metrics`.

## Changing something

What can be read as a property is changed by the same name, with one function for each kind of object: `bookmark.bold`, and
`updateBookmark(bookmark, { bold: true })`. Properties cannot be set, because one way for all is easier to remember, a change can
have an effect on something else, several values can be looked at together, and apps that only read do not get the code that
writes.

- What is not named stays as it is, and so does what is `undefined`.
- What is named is replaced as a whole. Nothing is added to a list, and nothing is mixed into an object: nobody could take
  something out of it then. Whoever wants to add something gives the old ones too.
- `null` takes something away, where that can be. The comment of each name says what is there then. If it cannot be, such as for
  the `rotation` of a page, `null` is a wrong value.
- All values are looked at before the first one is changed. During development, a wrong one is an error, and nothing changes. In
  production, it stays as it was, which is told, and the others change.
- `changesOf()` does all of this. `update.test.ts` tries it for all of them, and says if something new is not in its lists.
- `add…` has the same names as options, with the same values: what `addBookmark(pdf, title, { target })` takes, `updateBookmark()`
  takes too.
- What is only for some of the kinds that a function takes is `never` for the others in TypeScript, and is told without it, such as
  the `align` of a check box, and the `target` of a note. `OnlyFor` does it.
- Two values that cannot be there together are told, and both stay as they were, such as a `text` and a `stamp` for one button.
- What cannot be read, because files have it in too many ways, such as the `fontSize` of a field, is changed there too.

What is no property is not a part of this. `set…` replaces all of what it names, as `setInfoEntry()`, `setFormFonts()` and
`setTargetStandards()` do. `updateXmpProperties()` leaves the properties that it does not name, so it is called like the others.

## What is wrong, missing, or there already

| What happens                                     | What the function does                                                  |
| ------------------------------------------------ | ----------------------------------------------------------------------- |
| A value is wrong: `align: "middle"`, NaN, `null` | `reportValue()`, and then it goes on as if the value was not given      |
| The same, but it would be dangerous to go on     | It throws a `PdfError`, in production too                               |
| `get…` finds nothing                             | It gives `undefined`. If it gives several: an empty list or object      |
| `get…` with a kind, such as `getTextField()`     | It throws, because it promises that kind                                |
| `add…` gets a name that is taken                 | An error in development. In production a warning, and a new name for it |
| `remove…` gets what is not there anymore         | Nothing. That is no mistake                                             |
| What was removed gets something, or is changed   | `reportValue()`, because it is lost. `warn()` if it can still be used   |
| Something else goes with it, such as a signature | `warn()`, because the caller did not ask for that                       |
| Something is of another document or page         | It throws, with the code `foreign-object`                               |
| A signature does not allow the change            | `report()`, when the document is saved or signed                        |
| What was removed is still in the file            | `warn()`, when the document is saved. `noteRemoval()` remembers it      |
| Only the password can read or write something    | It throws, with the code `password`                                     |

- Nothing is silent. If the result is not what the caller gave or what the file says, because something was left out,
  converted, guessed or stopped at a limit, there is a warning, or it is in what the function gives back.
- What nobody sees, and what was only there for something that was removed, goes with it, such as the names of places on a
  page. What people see stays, and a warning says that it does nothing anymore, such as a bookmark.
- What was redacted is nowhere in the file anymore, also not on another page that shows the same comment.
- Kradat only asks for a password if something is encrypted that the caller wants to read or write. So `loadPdf()` opens a file
  without one if only its attachments are encrypted.
- What viewers change on their own and nobody sees is no reason to say something, such as `/NeedAppearances` in a signed file.
  `checkSignatures()` only tells about changes that can matter to people.
- What makes `checkSignatures()` find a problem is a mistake, for all signatures. If the caller has chosen a file without
  valid signatures, with `incremental: false`, it is only a warning.
- What can cover signed content needs the permission of who signed it. So `forms` and `comments` do not allow new signature
  fields that people can see. What the first signature allows counts for all later versions.
- Reading is lenient, but not for changes after a signature: they need to have one meaning in all programs. If other programs can
  read something else there, `checkSignatures()` reports it as `other`, and does not guess.
- If an option gets another name, whoever still uses the old one is told, until version 1.0. TypeScript does not see it in
  options that come in a variable. `optionsOf()` knows the old names.
- Only `undefined` means that something is not given. `null` is a wrong value, and so is `""` where no text belongs, such
  as `link: ""`. Where the type has `null`, as for cells of tables, it is what the type says: in `fillForm()` and in
  [all functions with `update`](#changing-something), `null` takes something away, and `undefined` leaves it as it is.
- A name that people look for cannot be empty, such as that of a layer or an attachment, or the title of a bookmark:
  `nameFrom()` for new ones, and the kind `name` for changes. Copies of what a file has keep it, because that is no mistake of the
  caller.
- A file that viewers cannot open is a mistake, such as one without pages. If only Kradat could open it, it is always an error, such
  as with a password that the algorithm cannot write.
- A text is a wrong value where a number, `true` or `false`, a list or an object belongs: in JavaScript, `"false"` is true, and
  `"20" + 5` is `"205"`. `optionsOf()` tells it for the names in `NO_TEXTS`, and `missing.test.ts` finds those that are not there.
- So is a number where a list, an object or a function belongs, and NaN everywhere: `optionsOf()` tells it for the names in
  `OBJECTS`. Where only a text belongs, which are the names in `ONLY_TEXTS`, a number becomes one, and that is told.
- A number outside of a range with two ends, such as 0 to 1, becomes the nearest one. All other wrong numbers are as if
  they were not given. Both are told.
- If two values exclude each other, such as the `url` and the `page` of a `target`, none of them counts, and that is told.
- A function that changes several things looks at all values before it changes the first one. So `fillForm()` and `redact()` do
  all of it, or nothing.
- `drawSvg()` draws what browsers show, if PDF can say it. What it leaves out gets a `warn()` with its name, such as `calc()`. A
  page is paper: rules for `print` and for light colors count, and those for `screen` and dark colors do not.
- If a file can mean two things, a search finds both. The hyphen at the end of a line can belong to the word or not, so
  `findText()` finds "well-known" and "wellknown". Nobody would know what was not found, and `redact()` would leave it there.
- If a function needs the value, there is nothing to go on without. A place that is no number is left out, a
  list that is none is empty, and all of that is told. A text that is none is what people can read of it: 5 is "5", but `null`, NaN
  and `{}` are empty. For everything else, it is a `PdfError`.
- Every value that has to be one of several words is checked. TypeScript does not see what comes from data, and a wrong
  word must not get into the file.
- Values that say what is so anyway need no word, such as the `y` of a place that shows the whole page.
- It is dangerous to go on if the file is less safe than the caller thinks, or if data is lost: passwords, signatures,
  `redact()`, and the values of form fields. If there can be no other way, it is only a warning, such as for `savePdf()` after
  `redact()` in a document that is signed. It is also an error if there is no way to go on, such as with a page of
  another document.
- A new name is `a (2).txt`, as `addPagesFrom()` does it. So nothing is replaced, and `name` of the result says what it is
  called. Whoever wants to replace something removes it first. Layers can have the same name, which is only a label.

## Names

| Verb            | For                                            | Such as                                          |
| --------------- | ---------------------------------------------- | ------------------------------------------------ |
| `create`        | Something new                                  | `createPdf()`, `createStamp(pdf, size)`          |
| `load`, `save`  | From bytes to something to work with, and back | `loadPdf(file)`, `savePdf(pdf)`                  |
| `parse`         | All of a file, as data                         | `parseFdf(file)`                                 |
| `extract`       | A part of what is inside, apart from it        | `extractText(page)`, `extractPages(pdf, [0, 2])` |
| `get`           | What can be changed in the document            | `getField(pdf, name)`                            |
| `decompress`    | From a packed file to one for other functions  | `decompressWoff2(file)`                          |
| `find`          | Search                                         | `findText(pdf, query)`                           |
| `add`, `remove` | Parts of the document                          | `addPage(pdf)`, `removePage(pdf, page)`          |
| `update`        | What can be read, and stays if it is not named | `updatePage(page, { rotation: 90 })`             |
| `set`           | All of something that is no property           | `setFormFonts(pdf, fonts)`                       |
| `draw`          | On a page, a group or a stamp                  | `drawTable(page, { rows, x, y })`                |
| `flatten`       | Make it a part of the page                     | `flattenForm(pdf)`, `flattenLayers(pdf)`         |
| `is`            | Yes or no                                      | `isSameCertificate(one, other)`                  |

What a function gives decides its verb, and not how it works, because most of them go through bytes somewhere.
`structure.test.ts` checks this, but for what `extract` says:

- `load` and `create` give something to work with, and never the bytes of a file.
- `parse` gives only data: no file, and nothing that can do something. So it is `loadP12(file)`, because a `Signer` signs.
- `extract` leaves the source as it is, and what it gives has nothing to do with it anymore. So it is `extractText(page)`,
  because nobody can change the text of the page with it, and `extractStaticFont(file, axes)`, which gives another file.
- `get` has another function that begins with `add`, `update`, `set`, `remove` or `fill` and changes the same thing: `getField()`
  and `updateField()`, `getFormValues()` and `fillForm()`. Only `getStandardFont()` has none: it is in no document or file.
- `decompress` gives the bytes of a file. So it is `loadFont(decompressWoff2(file))`.
- `add` gives what was added, and `remove` gives nothing. What gives the file has a verb of its own, as `sign()` and
  `timestampPdf()`.

No function is called `read…`: in JavaScript, that opens a file, as `readFile()` does. Kradat only gets bytes.

What a function gives has the name of the function: `getButton()` and `addButton()` give a `PdfButton`. That name is what the
PDF standard or the web calls the thing, such as a list box or a dropdown, and not a word of our own.

A verb that is not in the table is for what none of these says, such as `sign()` and `mergePdfs()`. A new one is a
decision. All of this is for what callers see. Inside, `read` is for what takes bytes apart, such as `readPng()`.

What lies on top of a page is an annotation, as in PDF files, such as a comment or a link. `addNote()`, `addMarkup()` and
`addLink()` say enough. The others end with it, because they would be mistaken for drawings: `addLineAnnotation()`.

If the PDF standard and most libraries use the same word for something, that is its name, also if it needs an explanation:
`incremental`. The comment and the messages begin with what it does, such as "adds the changes at the end of the original file".

Options and properties are written as in JavaScript and on the web, such as `url`, `fillRule` and `fontSize`. Values that are
written into the file as they are have the name of the PDF standard, such as `tag: "H1"`, `type: "SubmitForm"` and
`blend: "Multiply"`. Values that Kradat translates are words of CSS or plain ones, such as `color: "#fff"` and
`align: "left"`. Page labels are `LowerRoman`, although the file only has `r` for that.

## Which package it belongs to

| What it is       | Package                 |
| ---------------- | ----------------------- |
| A function       | `kradat`                |
| A plugin, always | `@kradat/plugin-<name>` |

Every function belongs to `kradat`, also if it is large or for a special topic, such as signing. There is one thing to
install, and `k.` shows all of it. That not everybody uses something is no reason for a package, because bundlers leave out
functions. If one needs a dependency, ask first: `kradat` has none.

Bundlers only leave out what they know to do nothing else. That is not so for a constant that is calculated, such as
`new Set("a b".split(" "))`, so it would be in every app. In parts that most apps do not need, such as `svg/` and
`signatures/`, it is written as `/* @__PURE__ */ (() => new Set("a b".split(" ")))()`. `structure.test.ts` says which part has
one without the mark.

What large functions read is given to them, and they are not called by others that find out what a file is: `loadFont()`
does not read WOFF2 fonts, and its error says to use `loadFont(decompressWoff2(file))`. Otherwise, every app with a font
would have the code for them.

What only `kradat` itself needs, such as `Binary`, is not in `index.ts`. Plugins do not use it either, because others who
write one cannot.

## Behind the functions

- Every function begins with `optionsOf()` for its options, and for objects in them, which leaves out what is no value
  and tells it. Where going on is dangerous, it is `strictOptionsOf()`. For what a function needs, there are
  `toPoint()`, `toBox()`, `textFrom()`, `listFrom()` and `needKind()`, and for changes `changesOf()`.
  `missing.test.ts` tries `null` and `""` for all that callers can give, and says if something new is not in its lists.
- What functions need of an object is a member with `@internal`, which the published types do not have. So a public
  function does not name it in its parameters: `(text: PageText)`, and not `({ glyphLines }: PageText)`.
- What every app has, such as `PdfDocument`, `PdfPage` and `savePdf()`, imports no code of a feature. The feature
  leaves there what has to be done, as text boxes do with `annotation.redraw`. The tests say if code for reading, comments or
  form fields comes into an app that only makes documents.
- Classes are only exported as types, unless callers need them for `instanceof` or to make a basic value.
