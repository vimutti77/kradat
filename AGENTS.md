# Kradat

A PDF library in TypeScript: read, edit, create, fill, sign. Bun, Node.js and browsers count equally.

## Commands

Bun is the only tool to install.

```sh
bun install
bun run typecheck       # bun check
bun run lint            # bun lint && bun fmt --check
bun run lint:fix
bun run test            # on Bun; add a part of a file name to run only those
bun run test:node       # the same tests on Node.js
bun run build
bun run test:packages   # the packages as they are published, also in the browsers of this computer
bun run bench           # how long Kradat and other libraries take. Add --lib kradat for only Kradat,
                        # and --against HEAD to see what a change does
bun run site            # the documentation as web pages, in output/site
bun run sponsors        # puts the names and logos of sponsors into README.md. Takes the GitHub CLI
```

`bun lint` runs the script of that name. For the linter itself with other flags, use
`bun lint --no-script`.

## Structure

```
packages/
  kradat/            the library. fixtures/jpeg2000/make.ts makes images for its tests, with OpenJPEG
    src/
      syntax/      bytes ↔ objects: reader, filters, cross-references, encryption, writer
      fonts/       font files, encodings, embedding
      plugins/     what other packages can add
      graphics/    page content, colors, images
      text/        extraction and search
      annotations/ links, comments, and where they lead to
      forms/       fields: reading, filling, adding, flattening
      document/    PDF, pages, metadata, bookmarks, attachments, layers
      index.ts     the public API, and nothing else
  plugin-harfbuzz/   writes Arabic, Khmer, the scripts of India and others
  plugin-thai-break/ finds more Thai words than the platform
  sign/              digital signatures. fixtures/make.sh makes the keys for its tests, and
                     make-signed.ts the signed files
  standards/         the rules of standards that documents can follow: PDF/A and PDF/UA
  svg/               draws SVG files
  variable-fonts/    makes a font file with one look of a variable font
  woff2/             reads WOFF2 fonts, with our own Brotli for browsers
  test-utils/        helpers for tests, not published
  benchmark/         measures Kradat and other libraries, not published. Its readme has the results
docs/              for the people who use Kradat. roadmap.md is for us too
scripts/
  packages/        makes the packages that are published, and tries them
  site/            makes the web pages of README.md and docs/, with the title of each for search engines, and the
                   reference of all methods and options from the types and the comments of the code
  sponsors/        writes the part of README.md about sponsors, as their tiers on GitHub promise
```

A folder of `kradat/src` imports only from itself and from the folders above it in this list. Only
types can come from anywhere (`import type`).
`packages/test-utils/src/structure.test.ts` checks this and the other rules for imports:

- Published code imports nothing from `node:` and nothing that its `package.json` does not list.
  What Node.js and Bun do better comes from `process.getBuiltinModule`, with our own code for browsers:
  `syntax/zlib.ts`, `syntax/crypto.ts`, and `brotli.ts` of `woff2`.
- Relative imports stay in their package. Other packages are imported by name.

## The API

Objects are data, and functions do things: `page.rotation = 90`, but `drawText(page, "Hi", { x: 50, y: 50 })`. Bundlers
leave out functions that an app does not use, but not methods. `structure.test.ts` checks that for reading pages.

Most of the API is older than this, and still has methods. They are changed all at once, after the open pull requests.
Until then, this is for what is new.

Where something new belongs. Take the first that fits:

1. Kradat has to call it itself, such as to shape letters: a **plugin**. Each document gets its own, in `plugins`.
2. It says something about one object, needs no options, and does not bring in the code of another feature: a **property**.
3. Everything else: a **function**.

Rules for all of them:

- Callers see no methods, and no `new`. Only basic values have methods, as `Map` and `Array` do: `Matrix`, `PdfDict`,
  `PdfName`, `PdfString`, `PdfStream`, `PdfRef` and `ObjectStore`. `PdfError` is a class because of `instanceof`. Ask
  before adding to this list. What callers write themselves, such as a plugin or a `Signer`, can have functions.
- Parameters: what it is done to, then the main value, then the options, and a callback at the very end.
  `drawText(page, "Hi", options)`, `drawGroup(page, options, draw)`.
- This is not functional programming. A function changes the document that it gets, and does not give a changed copy. It
  gives what is new or what was found: `addPage()` the page, `drawText()` the layout with the `rest`. Only `create`,
  `merge` and `extract` make another document. So call it "tree-shakeable functions" in the documentation, not
  "functional", which promises that nothing is changed.
- Names are a verb and a noun, because there is no `page.` in front that would explain them. Only words that say
  everything stay alone, such as `sign` and `redact`, and the units `mm` and `inch`.
- There is one way to do a thing. No method next to a function, and no second name.
- Nothing is global: no `extend()`, and importing something changes nothing.
- Functions are synchronous, unless they have to wait for the network or Web Crypto.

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

Which package it belongs to:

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

The documentation also shows `import * as pdf from "kradat"`: editors suggest all functions after `pdf.` then, and
bundlers leave out as much as with names.

## Before you start

- [docs/roadmap.md](docs/roadmap.md) says what comes next. Tick off what is done.
- Before you propose a decision, such as a name, a default, or what happens in a special case, always study how others do
  it: other PDF libraries, viewers such as Acrobat and browsers, and the web platform. Read what they say today, and do not
  rely on memory. Say with the options who does it which way, with links, and why Kradat should do the same or not. If you
  found nothing, say that. This is about how it works and what it is called: their code is not for us, see the rules.

## Solving a problem

1. Find the cause first, and say it in one sentence. What cannot be said yet cannot be solved yet.
2. Solve the cause, so that the problem cannot happen anymore. A limit, a timeout, a retry, a special case or a guess
   only makes it rare. Look for a way without them first.
3. Ask about your own solution: with what input is it still wrong? The logic of the code answers that. Tests and
   real files that pass do not.
4. If there is such an input, it is a decision, so ask before you go on. Say what the input is, what happens then, and
   what a way without it would cost. If it stays, it is not silent: the code reports it, a test shows it, and a
   comment says why.
5. If the solution needs a fix itself, go back to 1, and do not mend it.

Limits that a format has, or that only stop damaged files from going on forever, need no question, only a comment.

## Before you say it is done

- `typecheck`, `lint`, `test` and `test:node` pass. While you work, run only the tests of what you change.
- So does `site` if the API or `docs/` changed, and `test:packages` if the build or code for one platform did.
- Say what you did not check, and what failed.

## Commits and pull requests

- Titles begin with `feat:`, `fix:`, `docs:`, `perf:`, `refactor:`, `test:`, `chore:` or `ci:`, and go on in lower
  case, such as `feat: read WOFF2 fonts`.
- A pull request says what somebody may want to decide, such as names, defaults and looks, also if it is only a fix.
- What a review asks for goes into the same pull request.
- Ask before you merge, push a tag or publish. A tag puts the packages on npm: [RELEASING.md](RELEASING.md) says how
  to make a release.
- The repository is public: no private paths, mail addresses or private files, also not in tests.

## Rules

- As few dependencies as possible. Ask before adding one.
- Every bug gets a test that fails without the fix. Say in a comment what went wrong, if the
  test does not show it.
- Tests import from `bun:test`. On Node.js, `scripts/test-expect.ts` stands in for it, so a
  matcher has to exist there too.
- Reading is lenient: damaged files are normal, and other viewers open them. Writing is strict.
- Errors that a caller can cause are a `PdfError` with a code.
- Production does not stop if Kradat can go on, such as without a letter that no font has, or an image that it cannot
  read, or with black instead of a color that is none. Give such a `PdfError` to `report()` of the `DrawingContext`, or
  the message to `reportValue()`, and then go on. It is an error with `NODE_ENV`
  `development` or `test`, and a warning in the console otherwise. If the caller has `onError`, that decides instead.
  What is no mistake, but can look a little different, goes to `warn()`: that is a warning in development too.
- Comments say why, or name the part of ISO 32000-1 that asks for something.
- What changes in the API changes in `docs/` too. `docs.test.ts` runs every example there.
- Names in the API: options and properties are written as in JavaScript and on the web, such as `url` and `fillRule`. Values
  that are written into the file as they are have the name of the PDF standard, such as `tag: "H1"`,
  `type: "SubmitForm"` and `blend: "Multiply"`. Values that Kradat translates are words of CSS or plain ones, such as
  `color: "#fff"` and `align: "left"`. Page labels are `LowerRoman`, although the file only has `r` for that.
- Everything public has a comment, which the web site shows: `bun run site` says what has none. `@param` is for
  what the comment does not explain. Options say what happens without them, as "Defaults to …" if they have a value.
- Do not copy code from other libraries. Write from the specifications.
