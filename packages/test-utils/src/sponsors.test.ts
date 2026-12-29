/** Checks what `bun run sponsors` writes into README.md. */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { type Sponsor, withSponsors } from "../../../scripts/sponsors/section.ts";

const readme = readFileSync(join(process.cwd(), "README.md"), "utf8");
const empty = withSponsors(readme, []);

const badge: Sponsor = { login: "small", name: "Small", amount: 5 };
const named: Sponsor = { login: "ada", name: "Ada Lovelace", amount: 25 };
const shown: Sponsor = {
  login: "acme",
  name: 'Acme "PDF" <Ltd>',
  amount: 100,
  logo: "docs/images/sponsors/acme.png",
};

/** What is new in the readme with these sponsors. */
function added(sponsors: Sponsor[]): string {
  const text = withSponsors(empty, sponsors);
  const place = empty.indexOf("<!-- end of sponsors -->");

  expect(text.startsWith(empty.slice(0, place))).toBe(true);
  expect(text.endsWith(empty.slice(place))).toBe(true);

  return text.slice(place, text.length - (empty.length - place));
}

describe("sponsors in the readme", () => {
  it("shows names and logos as the tiers promise", () => {
    expect(added([badge, named, shown])).toBe(`
## Sponsors

Thanks to all who help Kradat to go on. [You can too](https://github.com/sponsors/vimutti77).

<a href="https://github.com/acme"><img src="docs/images/sponsors/acme.png" alt="Acme &quot;PDF&quot; &lt;Ltd&gt;" height="64"></a>

[Ada Lovelace](https://github.com/ada)

`);
  });

  it("has no heading without names and logos", () => {
    expect(added([])).toBe("");
    expect(added([badge])).toBe("");
  });

  it("replaces those of the last time", () => {
    const before = withSponsors(empty, [named, shown]);

    expect(withSponsors(before, [named, shown])).toBe(before);
    expect(withSponsors(before, [named])).toBe(withSponsors(empty, [named]));
    expect(withSponsors(before, [])).toBe(empty);
  });

  it("does not let a name add links or code", () => {
    const text = added([{ ...named, name: "x](https://example.com) <img src=y>\n\n# $& `z`" }]);

    expect(text).toContain(
      String.raw`[x\]\(https://example.com\) \<img src=y\> # $\& \`z\`](https://github.com/ada)`,
    );
  });

  it("needs a place in the readme", () => {
    expect(() => withSponsors("# Kradat\n", [named])).toThrow("no place for sponsors");
  });
});
