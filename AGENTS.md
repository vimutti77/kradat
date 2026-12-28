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
```

`bun lint` runs the script of that name. For the linter itself with other flags, use
`bun lint --no-script`.

## Structure

```
packages/
  kradat/            the library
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
  test-utils/        helpers for tests, not published
docs/              for the people who use Kradat. roadmap.md is for us too
scripts/
  packages/        makes the packages that are published, and tries them
```

A folder of `kradat/src` imports only from itself and from the folders above it in this list. Only
types can come from anywhere (`import type`).
`packages/test-utils/src/structure.test.ts` checks this and the other rules for imports:

- Published code imports nothing from `node:` and nothing that its `package.json` does not list.
- Relative imports stay in their package. Other packages are imported by name.

## Before you start

- [docs/roadmap.md](docs/roadmap.md) says what comes next. Tick off what is done.

## Release

All packages have the same version. Only a person can publish, because npm asks for a second factor.

1. Set the `version` in the `package.json` of each package, and commit it.
2. `bun run test:packages` puts the packages into `output/packages`.
3. `npm publish ./output/packages/kradat-0.1.0.tgz`, and then the others, which need it.
4. Tag the commit as `v0.1.0` and push both. The links in the published readmes lead to that tag.

In the repository, all packages are `private`, so that none of them is published without its readme and license.

## Rules

- As few dependencies as possible. Ask before adding one.
- Every bug gets a test that fails without the fix. Say in a comment what went wrong, if the
  test does not show it.
- Tests import from `bun:test`. On Node.js, `scripts/test-expect.ts` stands in for it, so a
  matcher has to exist there too.
- Reading is lenient: damaged files are normal, and other viewers open them. Writing is strict.
- Errors that a caller can cause are a `PdfError` with a code.
- Comments say why, or name the part of ISO 32000-1 that asks for something.
- What changes in the API changes in `docs/` too. `docs.test.ts` runs every example there.
- Do not copy code from other libraries. Write from the specifications.
