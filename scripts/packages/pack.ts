/**
 * Makes the packages as they are published: `bun run pack`
 *
 * They go into the folder "output/packages". What is the same for all of them is only once in the repository,
 * so this adds the license, the links and the versions of the other packages.
 *
 * "notes.md" is what the changelog says about the version, for the release on GitHub.
 */

import { Glob } from "bun";
import { cp, mkdir, rm } from "node:fs/promises";
import { dirname, join, posix } from "node:path";

const root = join(import.meta.dir, "../..");
const output = join(root, "output/packages");

interface Manifest {
  name: string;
  version: string;
  private?: boolean;
  scripts?: unknown;
  devDependencies?: unknown;
  repository: { url: string; directory: string };
  /** Also `package.json`, which is no code */
  exports: Record<string, string | { types: string; default: string }>;
  /** Files that bundlers for browsers replace, in the sources and in what is published */
  browser?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

/** Those without a version are not published. */
export const packages: Manifest[] = (
  await Promise.all(
    [...new Glob("packages/*/package.json").scanSync(root)].map(
      file => Bun.file(join(root, file)).json() as Promise<Manifest>,
    ),
  )
)
  .filter(({ version }) => version)
  .sort((a, b) => a.name.localeCompare(b.name));

const versions = new Set(packages.map(({ version }) => version));

if (versions.size !== 1) {
  throw new Error(`All packages need the same version, not ${[...versions].join(" and ")}`);
}

export const [version] = versions;

export const tarballOf = ({ name }: Manifest): string =>
  join(output, `${name.replace("@", "").replace("/", "-")}-${version}.tgz`);

/** Links that work outside of the repository, with the documentation of the same version. */
function withFullLinks(text: string, { url }: Manifest["repository"], directory: string): string {
  const repository = url.replace(/^git\+|\.git$/g, "");

  return text.replace(
    /(\]\(|src=")(?!https?:|#)([^)"]+)/g,
    (_, start: string, link: string) =>
      `${start}${repository}/${start === "](" ? "blob" : "raw"}/v${version}/${posix.join(directory, link)}`,
  );
}

async function pack(manifest: Manifest): Promise<void> {
  const { name, repository } = manifest;
  const source = join(root, repository.directory);
  const target = join(output, name);

  await mkdir(target, { recursive: true });

  for (const file of new Glob("**/*.{js,js.map,d.ts}").scanSync(join(source, "dist"))) {
    await mkdir(dirname(join(target, "dist", file)), { recursive: true });
    await cp(join(source, "dist", file), join(target, "dist", file));
  }

  await cp(join(root, "LICENSE.md"), join(target, "LICENSE.md"));

  if (await Bun.file(join(source, "NOTICE")).exists()) {
    await cp(join(source, "NOTICE"), join(target, "NOTICE"));
  }

  // That of the library is the one of the repository
  const directory = name === "kradat" ? "." : repository.directory;
  const readme = await Bun.file(join(root, directory, "README.md")).text();

  await Bun.write(join(target, "README.md"), withFullLinks(readme, repository, directory));

  const { private: _, scripts, devDependencies, browser = {}, ...published } = manifest;
  const replaced = Object.entries(browser).filter(([file]) => !file.startsWith("./src/"));
  const own = replaced.length > 0 ? { browser: Object.fromEntries(replaced) } : {};
  const text = JSON.stringify({ ...published, ...own }, undefined, 2).replaceAll(
    '"workspace:^"',
    `"^${version}"`,
  );

  await Bun.write(join(target, "package.json"), `${text}\n`);
  await run(["bun", "pm", "pack", "--quiet", "--filename", tarballOf(manifest)], target);
}

async function writeNotes(): Promise<void> {
  const changelog = await Bun.file(join(root, "CHANGELOG.md")).text();
  const section = changelog.split(/^## /m).find(text => text.startsWith(`${version}\n`));

  if (!section) {
    throw new Error(`CHANGELOG.md says nothing about version ${version}`);
  }

  const notes = section.slice(version.length).trim();

  await Bun.write(
    join(output, "notes.md"),
    `${withFullLinks(notes, packages[0].repository, ".")}\n`,
  );
}

async function run(command: string[], cwd: string): Promise<void> {
  const { exited, stdout, stderr } = Bun.spawn(command, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [code, ...texts] = await Promise.all([
    exited,
    new Response(stdout).text(),
    new Response(stderr).text(),
  ]);

  if (code !== 0) {
    throw new Error(`${command.join(" ")}\n${texts.join("\n")}`);
  }
}

await rm(output, { recursive: true, force: true });
await writeNotes();
// Files of an older build would be published as well
await Promise.all(
  packages.map(({ repository }) =>
    rm(join(root, repository.directory, "dist"), { recursive: true, force: true }),
  ),
);
await run(["bun", "run", "build"], root);
await Promise.all(packages.map(pack));

for (const manifest of packages) {
  const file = tarballOf(manifest);

  console.log(`${file.slice(root.length + 1)}  ${Math.round(Bun.file(file).size / 1024)} KB`);
}
