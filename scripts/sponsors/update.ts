/**
 * Puts the sponsors into README.md: `bun run sponsors`
 *
 * It takes the GitHub CLI, logged in as the one who gets the money. Nobody else can see how much it is.
 *
 * A logo is the picture of the profile. To show another one, replace the file in "docs/images/sponsors". It stays
 * for as long as the sponsor does.
 */

import { mkdir, rm } from "node:fs/promises";
import { join, parse } from "node:path";

import { LOGO_FROM, NAME_FROM, type Sponsor, withSponsors } from "./section.ts";

const root = join(import.meta.dir, "../..");
const folder = "docs/images/sponsors";
const maintainer = "vimutti77";

// Without includePrivate, those who do not want to be seen are not in the list
const QUERY = `query($endCursor: String) {
  viewer {
    login
    sponsorshipsAsMaintainer(
      first: 100, after: $endCursor, activeOnly: true, includePrivate: false,
      orderBy: { field: CREATED_AT, direction: ASC }
    ) {
      pageInfo { hasNextPage endCursor }
      nodes {
        tier { monthlyPriceInDollars isOneTime }
        sponsorEntity {
          ... on Actor { login avatarUrl(size: 256) }
          ... on User { name }
          ... on Organization { name }
        }
      }
    }
  }
}`;

interface Answer {
  data: {
    viewer: {
      login: string;
      sponsorshipsAsMaintainer: {
        nodes: {
          tier: { monthlyPriceInDollars: number; isOneTime: boolean } | null;
          sponsorEntity: { login: string; avatarUrl: string; name: string | null } | null;
        }[];
      };
    };
  };
}

async function askGitHub(): Promise<Answer[]> {
  const { exited, stdout, stderr } = Bun.spawn(
    ["gh", "api", "graphql", "--paginate", "--slurp", "-f", `query=${QUERY}`],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const [code, text, problem] = await Promise.all([
    exited,
    new Response(stdout).text(),
    new Response(stderr).text(),
  ]);

  if (code !== 0) {
    throw new Error(`GitHub does not tell who the sponsors are:\n${problem}`);
  }

  return JSON.parse(text) as Answer[];
}

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** The site shows nothing from other sites, so the pictures have to be in the repository. */
async function download(login: string, url: string): Promise<{ path: string; data: ArrayBuffer }> {
  const response = await fetch(url);
  const extension = EXTENSIONS[response.headers.get("content-type") ?? ""];

  if (!response.ok || !extension) {
    throw new Error(`The picture of ${login} cannot be downloaded: ${response.status} ${url}`);
  }

  return { path: `${folder}/${login}.${extension}`, data: await response.arrayBuffer() };
}

const answers = await askGitHub();

if (answers.some(({ data }) => data.viewer.login !== maintainer)) {
  throw new Error(`Log in as ${maintainer} with "gh auth login"`);
}

const logos = new Map(
  [...new Bun.Glob(`${folder}/*`).scanSync(root)].map(file => [
    parse(file).name,
    file.replaceAll("\\", "/"),
  ]),
);
const sponsors: Sponsor[] = [];
const downloads: ReturnType<typeof download>[] = [];

for (const { tier, sponsorEntity } of answers.flatMap(
  ({ data }) => data.viewer.sponsorshipsAsMaintainer.nodes,
)) {
  if (!sponsorEntity) {
    continue;
  }

  const { login, avatarUrl, name } = sponsorEntity;

  if (!tier) {
    console.warn(`GitHub does not tell how much ${login} gives, so README.md leaves them out`);
    continue;
  }

  // The promises are for those who give something each month
  if (!tier.isOneTime) {
    sponsors.push({ login, name: name || login, amount: tier.monthlyPriceInDollars });

    if (tier.monthlyPriceInDollars >= LOGO_FROM && !logos.has(login)) {
      downloads.push(download(login, avatarUrl));
    }
  }
}

const pictures = await Promise.all(downloads);

for (const { path } of pictures) {
  logos.set(parse(path).name, path);
}

for (const sponsor of sponsors) {
  if (sponsor.amount >= LOGO_FROM) {
    sponsor.logo = logos.get(sponsor.login);
    logos.delete(sponsor.login);
  }
}

const readme = Bun.file(join(root, "README.md"));
const text = withSponsors(await readme.text(), sponsors);

// Nothing changes before all of it is there
if (pictures.length > 0) {
  await mkdir(join(root, folder), { recursive: true });
}

await Promise.all(pictures.map(({ path, data }) => Bun.write(join(root, path), data)));
await Bun.write(readme, text);

// Those of sponsors who have left
for (const path of logos.values()) {
  await rm(join(root, path));
  console.log(`${path}  removed`);
}

const withLogo = sponsors.filter(({ logo }) => logo).length;
const withName = sponsors.filter(({ logo, amount }) => !logo && amount >= NAME_FROM).length;

console.log(`README.md  ${withLogo} logos, ${withName} names`);
