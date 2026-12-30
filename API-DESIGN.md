# How the API is designed

Read this before you propose or add anything that people can import. `packages/test-utils/src/structure.test.ts` checks
the rules that a program can check.

Objects are data, and functions do things: `page.rotation = 90`, but `drawText(page, "Hi", { x: 50, y: 50 })`. Bundlers
leave out functions that an app does not use, but not methods.

## Where something new belongs

Take the first that fits:

1. Kradat has to call it itself, such as to shape letters: a **plugin**. Each document gets its own, in `plugins`.
2. It says something about one object, needs no options, and does not bring in the code of another feature: a **property**.
3. Everything else: a **function**.

## Rules for all of them

- Callers see no methods, and no `new`. Only basic values have methods, as `Map` and `Array` do: `Matrix`, `PdfDict`,
  `PdfName`, `PdfString`, `PdfStream`, `PdfRef` and `ObjectStore`. `PdfError` is a class because of `instanceof`. Ask
  before adding to this list. What callers write themselves, such as a plugin or a `Signer`, can have functions.
- Parameters: what it is done to, then the main value, then the options, and a callback at the very end.
  `drawText(page, "Hi", options)`, `drawGroup(page, options, draw)`.
- This is not functional programming. A function changes the document that it gets, and does not give a changed copy. It
  gives what is new or what was found: `addPage()` the page, `drawText()` the layout with the `rest`. Only `createPdf`,
  `loadPdf`, `mergePdfs` and `extractPages` make another document. So call it "tree-shakeable functions" in the
  documentation, not "functional", which promises that nothing is changed.
- Names are a verb and a noun, because there is no `page.` in front that would explain them. Only words that say
  everything stay alone, such as `sign` and `redact`, and the units `mm` and `inch`.
- There is one way to do a thing. No method next to a function, and no second name.
- Nothing is global: no `extend()`, and importing something changes nothing.
- Functions are synchronous, unless they have to wait for the network or Web Crypto.

The documentation also shows `import * as pdf from "kradat"`: editors suggest all functions after `pdf.` then, and
bundlers leave out as much as with names.

## Names

| Verb            | For                                            | Such as                                  |
| --------------- | ---------------------------------------------- | ---------------------------------------- |
| `create`        | Something new                                  | `createPdf()`, `createStamp(pdf, size)`  |
| `load`, `save`  | From bytes to something to work with, and back | `loadPdf(file)`, `savePdf(pdf)`          |
| `get`           | What is there, to go on with it                | `getField(pdf, name)`                    |
| `read`          | What is there, as plain data                   | `readText(page)`, `readImages(page)`     |
| `find`          | Search                                         | `findText(pdf, query)`                   |
| `add`, `remove` | Parts of the document                          | `addPage(pdf)`, `removeField(field)`     |
| `set`           | Several values, or what cannot be read again   | `setFieldStyle(field, style)`            |
| `draw`          | On a page, a group or a stamp                  | `drawTable(page, rows, options)`         |
| `flatten`       | Make it a part of the page                     | `flattenForm(pdf)`, `flattenLayers(pdf)` |
| `is`            | Yes or no                                      | `isSameCertificate(one, other)`          |

What lies on top of a page is an annotation, as in PDF files, such as a comment or a link. `addNote()`, `addMarkup()` and
`addLink()` say enough. The others end with it, because they would be mistaken for drawings: `addLineAnnotation()`.

Options and properties are written as in JavaScript and on the web, such as `url` and `fillRule`. Values that are
written into the file as they are have the name of the PDF standard, such as `tag: "H1"`, `type: "SubmitForm"` and
`blend: "Multiply"`. Values that Kradat translates are words of CSS or plain ones, such as `color: "#fff"` and
`align: "left"`. Page labels are `LowerRoman`, although the file only has `r` for that.

## Which package it belongs to

| What it is                                                                    | Package                 |
| ----------------------------------------------------------------------------- | ----------------------- |
| A function for many apps                                                      | `kradat`                |
| A function with a dependency, for a special topic, or of over 50 KB with gzip | `@kradat/<name>`        |
| A plugin, always                                                              | `@kradat/plugin-<name>` |

So nobody installs what they do not use, and `kradat` has no dependencies.

A special topic is one that nothing else in `kradat` needs, such as signing. Annotations stay in `kradat`, although many
apps never add one: form fields, bookmarks, `redact()` and copied pages need their code. That not everybody uses something
is no reason for a package, because bundlers leave out functions. If in doubt, it stays in `kradat`: it can still get a
package of its own when it grows.

What only our own packages need from `kradat`, such as `Binary` and `readPath`, belongs to `kradat/internal`, and not to
`index.ts`. It is not in the documentation and can change at any time, so our packages ask for exactly the same version
of `kradat` as their own. Plugins do not use it, because others who write one cannot either.

## Behind the functions

- What functions need of an object is a member with `@internal`, which the published types do not have. So a public
  function does not name it in its parameters: `(text: PageText)`, and not `({ glyphLines }: PageText)`.
- What every app has, such as `PdfDocument`, `PdfPage` and `savePdf()`, imports no code of a feature. The feature
  leaves there what has to be done, as fields do with `form.redraw`. The tests say if code for reading, comments or
  form fields comes into an app that only makes documents.
- Classes are only exported as types, unless callers need them for `instanceof` or to make a basic value.
