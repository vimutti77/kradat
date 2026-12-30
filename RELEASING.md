# Making a release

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
`npm publish ./output/packages/<name>.tgz`. npm asks that person for a second factor.

A new trusted publisher is void if it has published nothing
[within 2 days](https://docs.npmjs.com/trusted-publishers), so set it right before the tag. This takes npm 11.15 or later:

```sh
npx npm@latest trust github <name> --file release.yml --repo vimutti77/kradat --allow-publish
```

In the repository, all packages are `private`, so that none of them is published without its readme and license.
