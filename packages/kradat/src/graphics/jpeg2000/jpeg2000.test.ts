import { bytesOf } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { HEIGHT, sampleAt, WIDTH } from "../../../fixtures/jpeg2000/picture";
import { type DecodedImage, decodeJpeg2000 } from "./jpeg2000";

const load = (name: string): Uint8Array =>
  Uint8Array.from(readFileSync(`packages/kradat/fixtures/jpeg2000/${name}`));

const u16 = (...values: number[]): number[] => values.flatMap(value => [value >> 8, value & 255]);
const u32 = (value: number): number[] => u16(value >>> 16, value & 0xffff);
const box = (kind: string, data: Iterable<number>): number[] => {
  const all = [...data];

  return [...u32(all.length + 8), ...bytesOf(kind), ...all];
};

const RGB = box("colr", [1, 0, 0, ...u32(16)]);
const GRAY = box("colr", [1, 0, 0, ...u32(17)]);

/** A JP2 file with some boxes in its header */
const jp2 = (codestream: Uint8Array, ...header: number[][]): Uint8Array =>
  Uint8Array.from([
    ...box("jP  ", [0x0d, 0x0a, 0x87, 0x0a]),
    ...box("ftyp", [...bytesOf("jp2 "), ...u32(0), ...bytesOf("jp2 ")]),
    ...box("jp2h", header.flat()),
    ...box("jp2c", codestream),
  ]);

/** What channels are: their number, kind and color */
const definitions = (...entries: Array<[channel: number, kind: number, color: number]>): number[] =>
  box("cdef", [...u16(entries.length), ...entries.flatMap(entry => u16(...entry))]);

/** How different the numbers are from those of the picture at most, with some bits less */
function differenceOf({ width, samples }: DecodedImage, components: number, shift = 0): number {
  let most = 0;

  for (const [i, sample] of samples.entries()) {
    const pixel = Math.floor(i / components);
    const right = sampleAt(pixel % width, Math.floor(pixel / width), i % components);

    most = Math.max(most, Math.abs((sample >> shift) - right));
  }

  return most;
}

/** The numbers of the picture in one place */
const partsAt = (x: number, y: number, count = 4): number[] =>
  Array.from({ length: count }, (_, i) => sampleAt(x, y, i));

/** The numbers of a pixel, and the opacity behind them if there is one */
function pixelOf({ width, height, samples, opacity }: DecodedImage, x: number, y: number) {
  const components = samples.length / (width * height);
  const at = y * width + x;

  return [
    ...samples.subarray(at * components, (at + 1) * components),
    ...(opacity ? [opacity[at]] : []),
  ];
}

/** In how many places the color of a file is not the right one */
function wrongIn(file: Uint8Array, rightOf: (parts: number[], x: number, y: number) => number[]) {
  const image = decodeJpeg2000(file);
  let count = 0;

  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const right = rightOf(partsAt(x, y), x, y);

      count += right.join() === pixelOf(image, x, y).join() ? 0 : 1;
    }
  }

  return count;
}

/** The color that a file has in one place */
const colorAt = (file: Uint8Array, x: number, y: number): number[] =>
  pixelOf(decodeJpeg2000(file), x, y);

describe("JPEG 2000 images", () => {
  // The files are from OpenJPEG. Each has other ways to code the same picture
  const EXACT: Array<[name: string, what: string, components: number]> = [
    ["styles.jp2", "all that parts can be coded with", 3],
    ["bypass.j2k", "bits as they are", 1],
    ["layers.j2k", "the same in many layers", 1],
    ["causal.j2k", "rows that do not look at the next ones, in a single size", 1],
    ["tiles-rpcl.j2k", "tiles and precincts that begin before the image", 3],
    ["precincts-pcrl.j2k", "small precincts by their place", 3],
    ["precincts-cprl.j2k", "small precincts by their color, in parts", 3],
    ["layers-rlcp.j2k", "layers by their size", 3],
    ["orders.j2k", "two orders", 3],
    ["region.j2k", "a part that is more important", 1],
    ["inks.j2k", "four components", 4],
  ];

  for (const [name, what, components] of EXACT) {
    it(`are read exactly if nothing is lost: ${name} with ${what}`, () => {
      const image = decodeJpeg2000(load(name), components);

      expect([image.width, image.height, image.bits]).toEqual([WIDTH, HEIGHT, 8]);
      expect(image.colors).toBeUndefined();
      expect(image.samples).toHaveLength(WIDTH * HEIGHT * components);
      expect(differenceOf(image, components)).toBe(0);
    });
  }

  it("are almost the same if something is lost", () => {
    expect(differenceOf(decodeJpeg2000(load("loss.jp2"), 3), 3)).toBe(2);
    expect(differenceOf(decodeJpeg2000(load("loss-tiles.j2k"), 1), 1)).toBe(1);
  });

  it("can have 16 bits", () => {
    const image = decodeJpeg2000(load("deep.j2k"), 1);

    expect(image.bits).toBe(16);
    expect(image.samples).toBeInstanceOf(Uint16Array);
    expect(differenceOf(image, 1, 8)).toBe(0);
    expect(image.samples[100] & 255).toBe((image.samples[100] >> 8) ^ 0x5a);
  });

  it("can have a single column", () => {
    const image = decodeJpeg2000(load("thin.j2k"), 1);

    expect([image.width, image.height]).toEqual([1, 9]);
    expect(differenceOf(image, 1)).toBe(0);
  });
});

describe("Colors of JPEG 2000 images", () => {
  const [x, y] = [17, 20];
  const [first, second, third, fourth] = partsAt(x, y);

  it("are gray, or red, green and blue", () => {
    expect(wrongIn(load("bypass.j2k"), ([gray]) => [gray])).toBe(0);
    expect(wrongIn(load("styles.jp2"), parts => parts.slice(0, 3))).toBe(0);
    expect(wrongIn(load("precincts-cprl.j2k"), parts => parts.slice(0, 3))).toBe(0);
    expect(
      ["bypass.j2k", "styles.jp2", "video.j2k"].map(name => decodeJpeg2000(load(name)).colors),
    ).toEqual(["gray", "rgb", "rgb"]);
  });

  it("can be four inks", () => {
    expect(wrongIn(load("inks.j2k"), parts => parts)).toBe(0);
    expect(decodeJpeg2000(load("inks.j2k")).colors).toBe("cmyk");
  });

  it("are red, green and blue with an opacity if they were mixed", () => {
    const file = load("inks.j2k");

    // OpenJPEG does not write such files, but others do. Here the first three are something else now
    file[file.findIndex((byte, i) => byte === 0xff && file[i + 1] === 0x52) + 8] = 1;
    expect(decodeJpeg2000(file).colors).toBe("rgb");
    expect(colorAt(file, x, y)).toHaveLength(4);
    expect(colorAt(file, x, y)[3]).toBe(fourth);
  });

  it("can be the brightness and two colors with fewer pixels", () => {
    const rightOf = ([light]: number[], left: number, top: number) => {
      const [blue, red] = [1, 2].map(part => sampleAt(left & ~1, top & ~1, part) - 128);

      return [
        light + 1.402 * red,
        light - 0.344136 * blue - 0.714136 * red,
        light + 1.772 * blue,
      ].map(value => Math.min(Math.max(Math.round(value), 0), 255));
    };

    expect(wrongIn(load("video.j2k"), rightOf)).toBe(0);
    expect(wrongIn(load("video-offset.j2k"), rightOf)).toBe(0);
    // PDF files say that such images are red, green and blue, and all programs know what is meant
    expect(pixelOf(decodeJpeg2000(load("video.j2k"), 3), x, y)).toEqual(rightOf([first], x, y));
    // Only the brightness, if they say that it is gray
    expect(pixelOf(decodeJpeg2000(load("video.j2k"), 1), x, y)).toEqual([first]);
  });

  it("can have an opacity", () => {
    const colors: Array<[number, number, number]> = [
      [0, 0, 1],
      [1, 0, 2],
      [2, 0, 3],
    ];
    const file = jp2(load("inks.j2k"), RGB, definitions(...colors, [3, 1, 0]));
    const mixed = jp2(load("inks.j2k"), RGB, definitions(...colors, [3, 2, 0]));

    expect(wrongIn(file, parts => parts)).toBe(0);
    // Many programs do not say what the fourth one is
    expect(wrongIn(jp2(load("inks.j2k"), RGB), parts => parts)).toBe(0);
    // Here the colors are already darker by it, which the document says as well
    expect(wrongIn(mixed, parts => parts)).toBe(0);
    expect(decodeJpeg2000(file, 3).opacity![y * WIDTH + x]).toBe(fourth);
    expect(decodeJpeg2000(load("styles.jp2"), 3).opacity).toBeUndefined();
  });

  it("can be in another order", () => {
    const file = jp2(
      load("styles.jp2").slice(85),
      RGB,
      definitions([0, 0, 3], [1, 0, 2], [2, 0, 1]),
    );

    expect(colorAt(file, x, y)).toEqual([third, second, first]);
  });

  it("can be those of a palette", () => {
    const palette = (bits: number): number[] =>
      box("pclr", [
        ...u16(256),
        ...[3, bits - 1, bits - 1, bits - 1],
        ...Array.from({ length: 256 }, (_, i) => [i, 255 - i, 7]).flat(),
      ]);
    const mapping = box("cmap", [0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 2]);
    const file = jp2(load("bypass.j2k"), RGB, palette(8), mapping);

    expect(colorAt(file, x, y)).toEqual([255 - first, first, 7]);
    // It was almost black: the file says that the colors have 4 bits, but they have 8
    expect(colorAt(jp2(load("bypass.j2k"), RGB, palette(4)), x, y)).toEqual([
      ...[first, 255 - first, 7],
    ]);
    // The document can have it instead
    expect(differenceOf(decodeJpeg2000(file, 1), 1)).toBe(0);
    expect(decodeJpeg2000(file, 3).samples[(y * WIDTH + x) * 3 + 2]).toBe(7);
  });

  it("can be those of a palette with 16 bits, next to a component without one", () => {
    const palette = box("pclr", [
      ...u16(256),
      ...[1, 15],
      ...Array.from({ length: 256 }, (_, i) => u16(i * 257)).flat(),
    ]);
    // The palette, two components as they are, and one that is not there
    const mapping = box("cmap", [0, 0, 1, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 9, 0, 0]);
    const image = decodeJpeg2000(jp2(load("inks.j2k"), RGB, palette, mapping), 3);

    expect(image.bits).toBe(16);
    expect(differenceOf(image, 3, 8)).toBe(0);
    expect(image.samples[100] & 255).toBe(image.samples[100] >> 8);
  });

  it("are those of the file if the document asks for more", () => {
    const { colors, samples } = decodeJpeg2000(load("bypass.j2k"), 3);

    expect(colors).toBe("gray");
    expect(samples).toHaveLength(WIDTH * HEIGHT);
  });

  it("are as many as the image has, whatever the file says", () => {
    expect(colorAt(jp2(load("bypass.j2k"), RGB), x, y)).toEqual([first]);
    expect(colorAt(jp2(load("styles.jp2").slice(85), GRAY), x, y)).toEqual([first]);
  });

  it("cannot be only an opacity", () => {
    const file = jp2(load("bypass.j2k"), GRAY, definitions([0, 1, 0]));

    expect(() => decodeJpeg2000(file)).toThrow("no colors");
    // The document knows better
    expect(differenceOf(decodeJpeg2000(file, 1), 1)).toBe(0);
  });
});
