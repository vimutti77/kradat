/**
 * Makes the images of the tests with OpenJPEG 2.5, one for each way to code them. Run it with the
 * folder of its programs: `bun packages/kradat/fixtures/jpeg2000/make.ts <folder>`.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HEIGHT, pictureOf, sampleAt, WIDTH } from "./picture";

const program = join(process.argv[2] ?? "", "opj_compress");
const folder = mkdtempSync(join(tmpdir(), "jpeg2000-"));

process.on("exit", () => rmSync(folder, { recursive: true }));

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const input = (name: string, ...parts: Uint8Array[]): string => {
  const path = join(folder, name);

  writeFileSync(path, Buffer.concat(parts));

  return path;
};

const size = `${WIDTH} ${HEIGHT}`;
const gray = pictureOf(WIDTH, HEIGHT, 1);
const color = input("color.ppm", text(`P6\n${size}\n255\n`), pictureOf(WIDTH, HEIGHT, 3));
const plain = input("gray.pgm", text(`P5\n${size}\n255\n`), gray);
const deep = input(
  "deep.pgm",
  text(`P5\n${size}\n65535\n`),
  // The second byte is another number, so that all 16 bits count
  Uint8Array.from({ length: gray.length * 2 }, (_, i) => gray[i >> 1] ^ ((i & 1) * 0x5a)),
);
const thin = input("thin.pgm", text("P5\n1 9\n255\n"), pictureOf(1, 9, 1));
const inks = input(
  "inks.raw",
  ...[0, 1, 2, 3].map(component =>
    Uint8Array.from({ length: WIDTH * HEIGHT }, (_, i) =>
      sampleAt(i % WIDTH, Math.floor(i / WIDTH), component),
    ),
  ),
);
// OpenJPEG loses the last row of colors if the size is odd
const video = input(
  "video.raw",
  pictureOf(WIDTH - 1, HEIGHT - 1, 1),
  ...[1, 2].map(component =>
    Uint8Array.from({ length: ((WIDTH - 1) * (HEIGHT - 1)) / 4 }, (_, i) =>
      sampleAt((i % (WIDTH >> 1)) * 2, Math.floor(i / (WIDTH >> 1)) * 2, component),
    ),
  ),
);

const fixtures: Array<[name: string, input: string, options: string]> = [
  ["styles.jp2", color, "-M 63 -n 4"],
  ["bypass.j2k", plain, "-M 1 -b 16,16"],
  ["layers.j2k", plain, "-M 1 -r 40,10,4,1 -b 32,32"],
  ["causal.j2k", plain, "-M 40 -n 1 -b 64,8"],
  ["tiles-rpcl.j2k", color, "-p RPCL -t 20,17 -d 13,7 -T 5,3 -n 3 -c [16,16],[8,8] -SOP -EPH"],
  ["precincts-pcrl.j2k", color, "-p PCRL -n 3 -c [16,8],[8,8]"],
  ["precincts-cprl.j2k", color, "-p CPRL -n 3 -c [16,16] -TP C -mct 0"],
  ["layers-rlcp.j2k", color, "-p RLCP -n 3 -r 20,5,1"],
  ["orders.j2k", color, "-n 3 -r 20,5,1 -POC T1=0,0,3,2,3,RLCP/T1=2,0,3,3,3,PCRL"],
  ["region.j2k", plain, "-ROI c=0,U=7 -n 3"],
  ["loss.jp2", color, "-I -n 4"],
  ["loss-tiles.j2k", plain, "-I -t 20,17 -d 3,5 -n 3"],
  ["deep.j2k", deep, "-n 3"],
  ["thin.j2k", thin, "-d 3,1 -n 3"],
  ["inks.j2k", inks, `-F ${WIDTH},${HEIGHT},4,8,u -mct 0 -n 3`],
  ["video.j2k", video, `-F ${WIDTH - 1},${HEIGHT - 1},3,8,u@1x1:2x2:2x2 -mct 0 -n 3`],
  ["video-offset.j2k", video, `-F ${WIDTH - 1},${HEIGHT - 1},3,8,u@1x1:2x2:2x2 -mct 0 -n 3 -d 6,4`],
];

for (const [name, source, options] of fixtures) {
  const target = join(import.meta.dir, name);
  const { exitCode, stdout, stderr } = Bun.spawnSync([
    program,
    ...["-i", source, "-o", target],
    ...options.split(" "),
  ]);

  if (exitCode !== 0) {
    throw new Error(`${name}: ${stdout.toString()}${stderr.toString()}`);
  }

  console.log(name, readFileSync(target).length);
}
