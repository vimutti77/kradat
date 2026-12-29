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

## Before you start

- [docs/roadmap.md](docs/roadmap.md) says what comes next. Tick off what is done.
- Before you propose a decision, such as a name, a default, or what happens in a special case, always study how others do
  it: other PDF libraries, viewers such as Acrobat and browsers, and the web platform. Read what they say today, and do not
  rely on memory. Say with the options who does it which way, with links, and why Kradat should do the same or not. If you
  found nothing, say that. This is about how it works and what it is called: their code is not for us, see the rules.

## Release

All packages have the same version. A tag publishes them: `.github/workflows/release.yml` runs all tests, puts
the packages on npm, and makes the release on GitHub.

1. Set the `version` in the `package.json` of each package, and say in `CHANGELOG.md` what is new.
   `bun run sponsors` brings the sponsors in the readme up to date.
2. Try it with `bun run test:packages`, commit it, and push it.
3. Tag the commit, such as `git tag v0.2.0`, and push the tag. If a job fails for reasons of its own, run it again.

After that, `.github/workflows/site.yml` puts the documentation of that version on
https://vimutti77.github.io/kradat/. To do so in between, run it by hand: `gh workflow run site.yml`.

npm takes the packages from this workflow without a password, because it is their trusted publisher there. For
a new package, that can only be set after a person has published it once, with
`npm publish ./output/packages/<name>.tgz`.

In the repository, all packages are `private`, so that none of them is published without its readme and license.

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
