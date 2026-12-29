import { bytesOf, readPngFile } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { type DecodedSamples, PdfDict, PdfDocument, PdfName, PdfStream } from "kradat";
import { readFileSync } from "node:fs";

import { HEIGHT, sampleAt, WIDTH } from "../fixtures/picture";
import { jpeg2000 } from "./index";

const decoder = jpeg2000().imageDecoder!;
const load = (name: string): Uint8Array =>
  Uint8Array.from(readFileSync(`packages/plugin-jpeg2000/fixtures/${name}`));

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
function differenceOf({ width, samples }: DecodedSamples, components: number, shift = 0): number {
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

/** In how many places the color of a file is not the right one */
function wrongIn(file: Uint8Array, rightOf: (parts: number[], x: number, y: number) => number[]) {
  const { width, height, rgba } = decoder.decode(file);
  let count = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const right = rightOf(partsAt(x, y), x, y);

      count += right.every((part, i) => part === rgba[at + i]) ? 0 : 1;
    }
  }

  return count;
}

/** The color that a file has in one place */
function colorAt(file: Uint8Array, x: number, y: number): number[] {
  const { width, rgba } = decoder.decode(file);

  return [...rgba.subarray((y * width + x) * 4, (y * width + x + 1) * 4)];
}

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
      const image = decoder.decodeSamples!(load(name), components)!;

      expect([image.width, image.height, image.bits]).toEqual([WIDTH, HEIGHT, 8]);
      expect(image.samples).toHaveLength(WIDTH * HEIGHT * components);
      expect(differenceOf(image, components)).toBe(0);
    });
  }

  it("are almost the same if something is lost", () => {
    expect(differenceOf(decoder.decodeSamples!(load("loss.jp2"), 3)!, 3)).toBe(2);
    expect(differenceOf(decoder.decodeSamples!(load("loss-tiles.j2k"), 1)!, 1)).toBe(1);
  });

  it("can have 16 bits", () => {
    const image = decoder.decodeSamples!(load("deep.j2k"), 1)!;

    expect(image.bits).toBe(16);
    expect(image.samples).toBeInstanceOf(Uint16Array);
    expect(differenceOf(image, 1, 8)).toBe(0);
    expect(image.samples[100] & 255).toBe((image.samples[100] >> 8) ^ 0x5a);
    // Colors have only 8
    expect(colorAt(load("deep.j2k"), 30, 20)[0]).toBe(
      Math.round(image.samples[20 * WIDTH + 30] / 257),
    );
  });

  it("can have a single column", () => {
    const image = decoder.decodeSamples!(load("thin.j2k"), 1)!;

    expect([image.width, image.height]).toEqual([1, 9]);
    expect(differenceOf(image, 1)).toBe(0);
  });

  it("are known by their first bytes", () => {
    expect(decoder.canDecode(load("loss.jp2"))).toBe(true);
    expect(decoder.canDecode(load("deep.j2k"))).toBe(true);
    expect(decoder.canDecode(bytesOf("\x89PNG\r\n"))).toBe(false);
    expect(decoder.canDecode(new Uint8Array())).toBe(false);
  });
});

describe("Colors of JPEG 2000 images", () => {
  const [x, y] = [17, 20];
  const [first, second, third, fourth] = partsAt(x, y);

  it("are gray, or red, green and blue", () => {
    expect(wrongIn(load("bypass.j2k"), ([gray]) => [gray, gray, gray, 255])).toBe(0);
    expect(wrongIn(load("styles.jp2"), parts => [...parts.slice(0, 3), 255])).toBe(0);
    expect(wrongIn(load("precincts-cprl.j2k"), parts => [...parts.slice(0, 3), 255])).toBe(0);
  });

  it("can be four inks", () => {
    const rightOf = ([cyan, magenta, yellow, black]: number[]) => [
      ...[cyan, magenta, yellow].map(ink => Math.max(255 - black - ink, 0)),
      255,
    ];

    expect(wrongIn(load("inks.j2k"), rightOf)).toBe(0);
  });

  it("are red, green and blue with an opacity if they were mixed", () => {
    const file = load("inks.j2k");

    // OpenJPEG does not write such files, but others do. Here the first three are something else now
    file[file.findIndex((byte, i) => byte === 0xff && file[i + 1] === 0x52) + 8] = 1;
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
    const { width, samples } = decoder.decodeSamples!(load("video.j2k"), 3)!;

    expect(wrongIn(load("video.j2k"), rightOf)).toBe(0);
    expect(wrongIn(load("video-offset.j2k"), rightOf)).toBe(0);
    // PDF files say that such images are red, green and blue, and all programs know what is meant
    expect([...samples.subarray((y * width + x) * 3, (y * width + x + 1) * 3)]).toEqual(
      rightOf([first], x, y),
    );
  });

  it("can have an opacity", () => {
    const colors: Array<[number, number, number]> = [
      [0, 0, 1],
      [1, 0, 2],
      [2, 0, 3],
    ];
    const file = jp2(load("inks.j2k"), RGB, definitions(...colors, [3, 1, 0]));
    const mixed = jp2(load("inks.j2k"), RGB, definitions(...colors, [3, 2, 0]));

    const rightOf = ([red, green, blue, opacity]: number[]) => [
      ...[red, green, blue].map(part =>
        opacity > 0 ? Math.min(Math.round((part * 255) / opacity), 255) : part,
      ),
      opacity,
    ];

    expect(wrongIn(file, parts => parts)).toBe(0);
    // Many programs do not say what the fourth one is
    expect(wrongIn(jp2(load("inks.j2k"), RGB), parts => parts)).toBe(0);
    // Here the colors are already darker by it
    expect(wrongIn(mixed, rightOf)).toBe(0);
    expect(decoder.decodeSamples!(file, 3)!.opacity![y * WIDTH + x]).toBe(fourth);
    expect(decoder.decodeSamples!(load("styles.jp2"), 3)!.opacity).toBeUndefined();
  });

  it("can be in another order", () => {
    const file = jp2(
      load("styles.jp2").slice(85),
      RGB,
      definitions([0, 0, 3], [1, 0, 2], [2, 0, 1]),
    );

    expect(colorAt(file, x, y)).toEqual([third, second, first, 255]);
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

    expect(colorAt(file, x, y)).toEqual([255 - first, first, 7, 255]);
    // It was almost black: the file says that the colors have 4 bits, but they have 8
    expect(colorAt(jp2(load("bypass.j2k"), RGB, palette(4)), x, y)).toEqual([
      ...[first, 255 - first, 7],
      255,
    ]);
    expect(differenceOf(decoder.decodeSamples!(file, 1)!, 1)).toBe(0);
    expect(decoder.decodeSamples!(file, 3)!.samples[(y * WIDTH + x) * 3 + 2]).toBe(7);
  });

  it("can be those of a palette with 16 bits, next to a component without one", () => {
    const palette = box("pclr", [
      ...u16(256),
      ...[1, 15],
      ...Array.from({ length: 256 }, (_, i) => u16(i * 257)).flat(),
    ]);
    // The palette, two components as they are, and one that is not there
    const mapping = box("cmap", [0, 0, 1, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 9, 0, 0]);
    const image = decoder.decodeSamples!(jp2(load("inks.j2k"), RGB, palette, mapping), 3)!;

    expect(image.bits).toBe(16);
    expect(differenceOf(image, 3, 8)).toBe(0);
    expect(image.samples[100] & 255).toBe(image.samples[100] >> 8);
  });

  it("can be fewer than a document asks for", () => {
    expect(decoder.decodeSamples!(load("bypass.j2k"), 3)).toBeUndefined();
    expect(colorAt(jp2(load("bypass.j2k"), RGB), x, y)).toEqual([first, first, first, 255]);
    expect(colorAt(jp2(load("styles.jp2").slice(85), GRAY), x, y).slice(0, 3)).toEqual([
      ...[first, first, first],
    ]);
  });
});

describe("JPEG 2000 images in documents", () => {
  it("can be drawn", () => {
    const pdf = PdfDocument.create({ plugins: [jpeg2000()] });

    pdf.addPage().drawImage(load("loss.jp2"), { x: 40, y: 40, width: 90 });

    const [image] = PdfDocument.load(pdf.save()).pages[0].readImages();

    expect(image.box).toEqual({ x: 40, y: 40, width: 90, height: 74 });
    expect(image.toFile()!.type).toBe("image/png");
    expect(() =>
      PdfDocument.create().addPage().drawImage(load("loss.jp2"), { x: 0, y: 0 }),
    ).toThrow();
  });

  it("become PNG files", () => {
    const pdf = PdfDocument.create();
    const page = pdf.addPage();
    const image = new PdfStream(
      new PdfDict({
        Subtype: PdfName.of("Image"),
        Width: WIDTH,
        Height: HEIGHT,
        Filter: PdfName.of("JPXDecode"),
        ColorSpace: PdfName.of("DeviceRGB"),
      }),
      load("styles.jp2"),
    );

    page.dict.set("Resources", new PdfDict({ XObject: new PdfDict({ A: image }) }));
    page.dict.set("Contents", new PdfStream(new PdfDict({}), bytesOf("/A Do")));

    const file = pdf.save();
    const fileOf = (options?: Parameters<typeof PdfDocument.load>[1]) =>
      PdfDocument.load(file, options).pages[0].readImages()[0].toFile()!;
    const png = readPngFile(fileOf({ plugins: [jpeg2000()] }).data);

    expect(fileOf().type).toBe("image/jp2");
    expect([png.width, png.height, png.bits, png.type]).toEqual([WIDTH, HEIGHT, 8, 2]);
    expect(png.rows[20].slice(30, 33)).toEqual(partsAt(10, 20, 3));
  });
});
