# Contributing

Thank you for helping. Bugs, questions and ideas are welcome as an [issue](https://github.com/vimutti77/kradat/issues).
Report vulnerabilities [privately](SECURITY.md) instead.

## Report a bug

What helps most is a few lines of code, what you expected, and the version of Kradat. If it happens with a certain file,
add one that everybody may see: issues are public, so take out names and numbers first.

## Change something

For something new, or a change of the API, open an issue first. It would be sad if you did the work, and it did not fit.

Install [Bun](https://bun.sh), and then:

```sh
bun install
bun run test
bun run test:node
bun run typecheck
bun run lint:fix
```

- [AGENTS.md](AGENTS.md) says how the code is organized and what the rules are, for people as well as for programs.
  [API-DESIGN.md](API-DESIGN.md) is about names and parameters.
- [Writing the documentation](AGENTS.md#writing-the-documentation) has the rules for texts that users read.
- Every bug gets a test that fails without the fix.
- What changes for users changes in `docs/` and [CHANGELOG.md](CHANGELOG.md) too. The tests run all examples of the
  documentation.
- Titles begin with `feat:`, `fix:`, `docs:` and so on, such as `fix: read fonts without a name`.

## Do not copy code

**Do not copy or translate code of other PDF libraries**, whatever their license is. Write it from the specifications, such
as ISO 32000. Kradat has [a license](LICENSE.md) that lets everybody use it in every product, and we can only promise that
for code that we know the origin of. To look at what other libraries and viewers do is fine, and to say so in the pull
request helps.

It is the same for fonts, images and PDF files in tests: make them yourself, or say where they come from, and that they
may be here.

With a pull request, you agree that your work gets the license of Kradat, [Apache-2.0](LICENSE.md).
