/** What README.md says about sponsors. It takes nothing from Bun, so that its tests run on Node.js too. */

export interface Sponsor {
  login: string;
  /** What they call themselves. Anyone can write anything there */
  name: string;
  /** In US dollars per month */
  amount: number;
  /** The file of their logo in the repository, if they get one */
  logo?: string;
}

/** What https://github.com/sponsors/vimutti77 promises, in US dollars per month. */
export const NAME_FROM = 25;
export const LOGO_FROM = 100;

const START = "<!-- sponsors, written by `bun run sponsors` -->";
const END = "<!-- end of sponsors -->";

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const escapeMarkdown = (text: string): string =>
  oneLine(text).replace(/[\\`*_[\]()<>&~|]/g, String.raw`\$&`);

const escapeAttribute = (text: string): string =>
  oneLine(text)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

const profileOf = ({ login }: Sponsor): string => `https://github.com/${login}`;

function sectionOf(sponsors: Sponsor[]): string {
  // As HTML, because the links of pictures in Markdown do not work on npm
  const logos = sponsors
    .filter(({ logo }) => logo)
    .map(
      sponsor =>
        `<a href="${profileOf(sponsor)}"><img src="${sponsor.logo}" alt="${escapeAttribute(sponsor.name)}" height="64"></a>`,
    );
  const names = sponsors
    .filter(({ logo, amount }) => !logo && amount >= NAME_FROM)
    .map(sponsor => `[${escapeMarkdown(sponsor.name)}](${profileOf(sponsor)})`);

  if (logos.length + names.length === 0) {
    return "";
  }

  const parts = [
    "## Sponsors",
    "Thanks to all who help Kradat to go on. [You can too](https://github.com/sponsors/vimutti77).",
    logos.join("\n"),
    names.join(",\n"),
  ];

  return `\n${parts.filter(Boolean).join("\n\n")}\n\n`;
}

/** The readme with these sponsors, in place of those that it had. Without any, there is no heading either. */
export function withSponsors(readme: string, sponsors: Sponsor[]): string {
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);

  if (start < 0 || end < start) {
    throw new Error(`README.md has no place for sponsors, between "${START}" and "${END}"`);
  }

  return `${readme.slice(0, start + START.length)}\n${sectionOf(sponsors)}${readme.slice(end)}`;
}
