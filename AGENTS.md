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
bun run test:site       # after that, runs its examples and its search in the browsers of this computer
bun run sponsors        # puts the names and logos of sponsors into README.md. Takes the GitHub CLI
```

`bun lint` runs the script of that name. For the linter itself with other flags, use
`bun lint --no-script`.

## Structure

```
packages/
  kradat/            the library. fixtures/ has files for its tests: images from OpenJPEG, keys and signed files
                     from OpenSSL, and WOFF2 fonts from Google's program. The scripts there make them again
    src/
      syntax/      bytes ↔ objects: reader, filters, cross-references, encryption, writer
      fonts/       font files, encodings, embedding. variable/ makes a font file with one look of a variable
                   font, and woff2/ reads WOFF2 fonts, with our own Brotli for browsers
      plugins/     what other packages can add
      graphics/    page content, colors, images
      svg/         draws SVG files
      text/        extraction and search
      annotations/ links, comments, and where they lead to
      forms/       fields: reading, filling, adding, flattening
      document/    PDF, pages, metadata, bookmarks, attachments, layers
      standards/   the rules of standards that documents can follow: PDF/A and PDF/UA
      signatures/  makes and checks digital signatures
      index.ts     the public API, and nothing else
  plugin-harfbuzz/   writes Arabic, Khmer, the scripts of India and others
  plugin-thai-break/ finds more Thai words than the platform
  plugin-webp/       draws WebP images, with our own decoder. fixtures/ has files from Google's encoder, and the script
                     that makes them again
  test-utils/        helpers for tests, not published
  benchmark/         measures Kradat and other libraries, not published. Its readme has the results
docs/              for the people who use Kradat. roadmap.md is for us too
scripts/
  packages/        makes the packages that are published, and tries them
  site/            makes the web pages of README.md and docs/, with the title of each for search engines, and the
                   reference of all functions and options from the types and the comments of the code.
                   examples/ lets people change and run the examples there. What they make is drawn with PDF.js,
                   also when the pages are made. page.ts is for all pages: the search, the contents, and copying
                   code. buttons.ts has the icons, and share.ts draws the pictures for links to the pages
  sponsors/        writes the part of README.md about sponsors, as their tiers on GitHub promise
  wasm/            our own code in AssemblyScript, which becomes WebAssembly: flate.as.ts is the compression for browsers,
                   and webp/ reads WebP images and writes JPEG files. After a change there, `bun scripts/wasm/build.ts`
                   compiles it into `syntax/flate-wasm.generated.ts` and `plugin-webp/src/webp.generated.ts`
```

A folder of `kradat/src` imports only from itself and from the folders above it in this list. Only
types can come from anywhere (`import type`).
`packages/test-utils/src/structure.test.ts` checks this, the rules for functions, and the other rules for imports:

- Published code imports nothing from `node:` and nothing that its `package.json` does not list.
  What Node.js and Bun do better comes from `process.getBuiltinModule`, with our own code for browsers:
  `syntax/zlib.ts`, `syntax/crypto.ts` and `fonts/woff2/brotli.ts`.
- What only one platform lacks does not make the others larger. Its data is a file of its own, and `browser` in `package.json`
  replaces this file for bundlers, such as `fonts/big5.generated.ts` for Node.js, which becomes `fonts/big5-none.ts`.
  `scripts/build-big5.ts` makes the data. Only bundlers know `browser`, so the code has to work with both files.
- Relative imports stay in their package. Other packages are imported by name.

## The API

Objects say what there is, and functions do things: `page.rotation` is read, and `updatePage(page, { rotation: 90 })` changes
it. Bundlers leave out functions that an app does not use, but not methods and setters.

Read [API-DESIGN.md](API-DESIGN.md) before you propose or add anything to the API: names, parameters, and where it
belongs.

## Before you start

[docs/roadmap.md](docs/roadmap.md) says what comes next. Tick off what is done.

## Decisions

A decision is a name, a default, or what happens in a special case.

1. Look first if a rule here or in [API-DESIGN.md](API-DESIGN.md) already answers it. Then do that, and name the rule in
   the pull request instead of asking.
2. If no rule does, always study how others do it: other PDF libraries, viewers such as Acrobat and browsers, and the web
   platform. Read what they say today, and do not rely on memory. If you found nothing, say that. This is about how it
   works and what it is called: their code is not for us, see the rules.
3. Always ask what no rule answers, also if it is small. Ask as soon as the options are ready, several questions together
   if they are ready together. Do not decide it alone and only mention it in the pull request, and do not keep it for the
   end of the work. Say with the options who does it which way, with links, what you recommend and why, and the rule that
   would answer it the next time. Go on with everything that does not depend on the answer.
4. Write the answer down as that rule, in the same pull request, and not only as this one case. If no rule fits, say so.

Do nothing silently. Say in the pull request and in your answer what you did without being asked, changed on the way,
left out or decided alone, also if it is small.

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
- So does `site` if the API or `docs/` changed, `test:site` if `scripts/site/` did, and `test:packages` if the
  build or code for one platform did.
- Say what you did not check, and what failed.

## Commits and pull requests

- Titles begin with `feat:`, `fix:`, `docs:`, `perf:`, `refactor:`, `test:`, `chore:` or `ci:`, and go on in lower
  case, such as `feat: read WOFF2 fonts`.
- A pull request says what somebody may want to decide, such as names, defaults and looks, also if it is only a fix.
- What a review asks for goes into the same pull request.
- After the merge, remove the worktree that you made for it and its local branch, with `git worktree remove` and
  `git branch -d`. Look first for changes without a commit, and for files in `output/` that somebody may still want: git
  does not keep those. If the folder is still there afterwards, such as with an empty `node_modules`, delete it too.
- Ask before you merge, push a tag or publish. A tag puts the packages on npm: [RELEASING.md](RELEASING.md) says how
  to make a release.
- The repository is public: no private paths, mail addresses or private files, also not in tests.

## Writing the documentation

These rules are for everything that users read: `README.md`, `docs/`, the readmes of the plugins, the texts of the site,
new entries of `CHANGELOG.md`, the comments of everything public, and the messages of errors and warnings. Most readers
search for one answer, and English is not their first language.

- **Known words first, then the explanation.** Use the word that developers search for, such as "bundler", "alternative
  text", "redact" or "baseline", and explain it in the same sentence if it is not obvious. A description without the word
  cannot be found, such as "tools that make one file of your app". The same goes for lists and tables of features:
  "Redaction", "Incremental saves".
- **One idea per sentence.** Split a sentence of more than about 25 words, or with a second "and", "but" or "so".
- **Name the thing.** Write "it", "that", "one" or "those" only if the sentence has a single thing that this can be.
- **Say who does it:** Kradat, the viewer, the browser, or "you". Write "Kradat removes the form", not "the form goes".
- **The condition or the goal comes first**, and then what to do: "To keep the original file, use `keepOriginal`."
- **Begin each page with what it covers**, before the first heading: "This guide shows how to …".
- **Headings say what the reader wants to do or look up**, in words that people search for: "Extract text", "Reading
  order". They have to make sense in the menu and in search results, without the text around them. Other sites link to
  headings, so choose well the first time, and list renamed ones in the pull request.
- **Three or more cases are a list.** Each item begins with its case in bold if it has more than one sentence. Options
  and values are a table.
- **Mistakes always read the same:** "If …, there is [an error during
  development](docs/documents.md#errors-in-development-and-production). In production, there is a warning, and …".
- **Simple English:** short and common words, the present tense, no idioms, no contractions, and no "simply". Do
  not call a task "easy".
- **Changing only the words** leaves facts and examples as they are. If the old text can mean two things, look at the
  code, and do not guess.

Some words have one that says it better:

| Instead of                         | Write                              |
| ---------------------------------- | ---------------------------------- |
| a function "gives" something       | returns                            |
| write the file anew                | write a new file                   |
| take out, take away, gone for good | remove, permanently                |
| go on, goes on on the next page    | continue                           |
| behind the file                    | at the end of the file             |
| words for a picture                | alternative text                   |
| a value that cannot be, or is none | an invalid value, or a wrong value |
| no reason to stop                  | a warning in production            |
| vouch for somebody, who it was     | confirm a certificate, who signed  |
| make it a part of the page         | turn it into page content          |

Errors and warnings need a few more rules:

- **The message says what is wrong, with the name and the value.** If the caller knows an option by its name, use that:
  "The strokeWidth of a line cannot be -1".
- **The next sentence says how to fix it**, if that is not obvious: "This is not a stamp. Create one with createStamp()".
- **The outcome says what Kradat does in production**, and begins with "Kradat" if Kradat does it: ". Kradat uses black
  instead", ". Kradat ignores it", ". Kradat keeps the old value". `report()` gets it apart from the message.
- **The same problem always has the same words:**
  - "The … cannot be …", or "The … has to be …, and cannot be …"
  - "This is not a …"
  - "The … was removed from the document"
  - "The … belongs to another document"
- **No period at the end**, because the outcome follows.

`docs.test.ts` checks that pages begin with what they cover, and finds the words that are always wrong, also in messages.
`bun run site` finds them in comments. The rules follow the guides of [Google](https://developers.google.com/style/highlights),
[Microsoft](https://learn.microsoft.com/en-us/style-guide/top-10-tips-style-voice) and
[Digital.gov](https://digital.gov/guides/plain-language/writing/clear-short), and those of
[Google](https://developers.google.com/tech-writing/error-messages) and
[Microsoft](https://learn.microsoft.com/en-us/windows/win32/uxguide/mess-error) for error messages. Look there for what
is not here, and add the answer to this list.

## Rules

- The packages on npm have as few dependencies as possible. For `devDependencies`, a library can be better than code of
  our own. Ask before adding one, for both.
- Every bug gets a test that fails without the fix. Say in a comment what went wrong, if the
  test does not show it.
- Tests import from `bun:test`. On Node.js, `scripts/test-expect.ts` stands in for it, so a
  matcher has to exist there too.
- Reading is lenient: damaged files are normal, and other viewers open them. Writing is strict.
- Where viewers do something else than the standard says, do what most of them show. If there is no majority, do what
  loses nothing.
- Errors that a caller can cause are a `PdfError` with a code.
- Production does not stop if Kradat can go on, such as without a letter that no font has, or an image that it cannot
  read, or with black instead of a color that is none. Give such a `PdfError` to `report()` of the `DrawingContext`, or
  the message to `reportValue()`, and then go on. It is an error with `NODE_ENV`
  `development` or `test`, and a warning in the console otherwise. If the caller has `onError`, that decides instead.
  What is no mistake, but can look a little different, goes to `warn()`: that is a warning in development too.
  Warnings go to the `onWarning` of the caller, or to the console, and never to `onError`.
- Comments say why, or name the part of ISO 32000-1 that asks for something.
- What changes in the API changes in `docs/` too. `docs.test.ts` runs every example there.
- People can change and run an example on the site if it begins with ` ```ts try `. With `try=page,logo`, it takes
  `pdf`, `page` and `logo` for granted. `scripts/site/examples/program.ts` lists these words. Take it for examples that
  show something, and need no font file or key.
- Icons on the site are for buttons and for the links to the next page, beside their words. Only the buttons that copy
  code and close something, and the search on phones, have no words, but an `aria-label`. Pages in the menu, headings and texts have no icons, and no emoji: words say it better,
  and GitHub shows the same files. Logos of others are there only as their owners allow it: read their rules first.
- Everything public has a comment, which the web site shows: `bun run site` says what has none. `@param` is for
  what the comment does not explain. Options say what happens without them, as "Defaults to …" if they have a value.
- Do not copy code from other libraries. Write from the specifications.
- WebAssembly is for work that takes long in browsers. It belongs in `kradat` if we have written it, if it is small, and if
  JavaScript does the same on pages that forbid WebAssembly. Everything else with WebAssembly is a plugin. The compiler is
  no dependency: the script that needs it loads one exact version.
