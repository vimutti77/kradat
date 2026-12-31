import {
  bytesOf,
  exifOf,
  exifOfResolution,
  makeJpeg,
  makePng,
  makeProfile,
  type PngSource,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { PluginSet } from "../plugins/plugins";
import { decodeStream } from "../syntax/filters";
import { ObjectStore } from "../syntax/store";
import { deref, PdfDict, PdfStream, type PdfValue } from "../syntax/values";
import { deflate } from "../syntax/zlib";
import { DocumentImages, imageFrom, loadImage } from "./image";

const png = (source: Omit<PngSource, "data"> & { rows: number[][] }): Uint8Array =>
  makePng({ ...source, data: deflate(Uint8Array.from(source.rows.flat())) });

function streamOf(value: PdfValue | undefined): PdfStream {
  const stream = deref(value);

  return stream instanceof PdfStream ? stream : new PdfStream(new PdfDict(), new Uint8Array(0));
}

/** What a document gets for an image */
function embed(file: Uint8Array, plugins?: PluginSet) {
  const images = new DocumentImages(ObjectStore.create());
  const stream = streamOf(images.get(imageFrom(file, plugins)));
  const mask = stream.dict.has("SMask") ? streamOf(stream.dict.raw("SMask")) : undefined;

  return {
    dict: stream.dict,
    size: stream.data.length,
    pixels: [...decodeStream(stream).data],
    mask: mask && [...mask.data],
  };
}

describe("PNG files", () => {
  it("go in without a change where that is possible", () => {
    const file = png({
      width: 2,
      height: 2,
      bits: 8,
      type: 2,
      // The second row is written as the difference to the first one
      rows: [
        [0, 1, 2, 3, 4, 5, 6],
        [2, 1, 1, 1, 1, 1, 1],
      ],
    });
    const { dict, pixels, mask } = embed(file);

    expect(pixels).toEqual([1, 2, 3, 4, 5, 6, 2, 3, 4, 5, 6, 7]);
    expect(dict.name("ColorSpace")).toBe("DeviceRGB");
    expect(dict.number("Width")).toBe(2);
    expect(dict.dict("DecodeParms")?.number("Predictor")).toBe(15);
    expect(mask).toBeUndefined();
  });

  it("tell their pixels per inch", () => {
    const u32 = (value: number) =>
      [value >>> 24, value >> 16, value >> 8, value].map(v => v & 0xff);
    const dpi = (x: number, y = x, unit = 1, type = 2) =>
      loadImage(
        png({
          ...{ width: 1, height: 1, bits: 8, type, rows: [[0, 1, 2, 3, 128]] },
          chunks: { pHYs: [...u32(x), ...u32(y), unit] },
        }),
      ).dpi;

    // For a meter, which has no whole number for these
    expect([2835, 3780, 11_811, 8000].map(value => dpi(value))).toEqual([72, 96, 300, 203.2]);
    // Also with opacity
    expect(dpi(11_811, 11_811, 1, 6)).toBe(300);
    expect(dpi(1, 2)).toBeUndefined();
    expect(dpi(1, 1, 0)).toBeUndefined();
    expect(
      loadImage(png({ width: 1, height: 1, bits: 8, type: 0, rows: [[0, 1]] })).dpi,
    ).toBeUndefined();
  });

  it("have their opacity in an image of its own", () => {
    const { pixels, mask } = embed(
      png({ width: 2, height: 1, bits: 8, type: 6, rows: [[0, 10, 20, 30, 128, 40, 50, 60, 255]] }),
    );

    expect(pixels).toEqual([10, 20, 30, 40, 50, 60]);
    expect(mask).toEqual([128, 255]);
  });

  it("have no mask if everything is opaque", () => {
    const { pixels, mask } = embed(
      png({
        width: 1,
        height: 2,
        bits: 16,
        type: 4,
        rows: [
          [0, 1, 2, 255, 255],
          [0, 3, 4, 255, 255],
        ],
      }),
    );

    expect(pixels).toEqual([1, 2, 3, 4]);
    expect(mask).toBeUndefined();
  });

  // Each row had the predictor that made its numbers small. Screenshots got a third larger by that,
  // because the same letter was no longer the same bytes everywhere
  it("are compressed with predictors only if that makes them smaller", () => {
    const width = 320;
    let state = 1;
    const random = () => (state = (state * 48271) % 0x7fffffff) / 0x7fffffff;
    // On a light gray, because white is as good as 0 for finding the smallest numbers
    const letters = Array.from({ length: 26 }, () =>
      Array.from({ length: 96 }, () => (random() < 0.6 ? 230 : Math.floor(random() * 230))),
    );
    const text = Array.from({ length: 800 }, () => letters[Math.floor(random() * 26)]);
    const screenshot = (x: number, y: number) =>
      text[Math.floor(y / 12) * 40 + (x >> 3)][(y % 12) * 8 + (x & 7)];
    const photo = (x: number, y: number) =>
      Math.floor(128 + 90 * Math.sin(x / 40) * Math.cos(y / 30) + 4 * random());

    // The first ones are tried as a whole, and of the others only some rows
    for (const height of [48, 240]) {
      const compare = (gray: (x: number, y: number) => number): number => {
        const colors = Array.from({ length: height }, (_, y) =>
          Array.from({ length: width }, (_, x) => gray(x, y)),
        );
        const { size, pixels } = embed(
          png({
            ...{ width, height, bits: 8, type: 4 },
            rows: colors.map(row => [0, ...row.flatMap(value => [value, 255])]),
          }),
        );

        expect(pixels).toEqual(colors.flat());

        return size / deflate(Uint8Array.from(colors.flat())).length;
      };

      expect(compare(screenshot)).toBeLessThan(1.02);
      expect(compare(photo)).toBeLessThan(0.75);
    }
  });

  it("have palettes, with an opacity for each color", () => {
    const { dict, pixels, mask } = embed(
      png({
        width: 3,
        height: 1,
        bits: 4,
        type: 3,
        chunks: { PLTE: [255, 0, 0, 0, 255, 0, 0, 0, 255], tRNS: [0, 100] },
        rows: [[0, 0x01, 0x20]],
      }),
    );

    expect(dict.array("ColorSpace")?.[2]).toBe(2);
    expect(pixels).toEqual([0x01, 0x20]);
    // The last color is not in the list, so it is opaque
    expect(mask).toEqual([0, 100, 255]);
  });

  it("can have one color that is invisible", () => {
    const { dict } = embed(
      png({
        width: 1,
        height: 1,
        bits: 8,
        type: 2,
        chunks: { tRNS: [0, 1, 0, 2, 0, 3] },
        rows: [[0, 9, 9, 9]],
      }),
    );

    expect(dict.numbers("Mask")).toEqual([1, 1, 2, 2, 3, 3]);
  });

  it("can be interlaced", () => {
    // 3 × 3 pixels: the first one, then the corner, the last row, and what is left
    const { pixels } = embed(
      png({
        width: 3,
        height: 3,
        bits: 8,
        type: 0,
        interlaced: true,
        rows: [
          // Pass 1: (0,0). Passes 2, 3: none
          [0, 1],
          // Pass 4: (2,0)
          [0, 3],
          // Pass 5: row 2, every other column
          [0, 7, 9],
          // Pass 6: rows 0 and 2, column 1
          [0, 2],
          [0, 8],
          // Pass 7: row 1
          [0, 4, 5, 6],
        ],
      }),
    );

    expect(pixels).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("are black where the file ends too early", () => {
    const { pixels, mask } = embed(
      png({
        ...{ width: 2, height: 3, bits: 8, type: 4 },
        rows: [
          [0, 10, 255, 20, 255],
          [2, 1, 0],
        ],
      }),
    );

    expect(pixels).toEqual([10, 20, 11, 0, 0, 0]);
    expect(mask).toEqual([255, 255, 255, 0, 0, 0]);

    // The first color of the palette
    const withPalette = embed(
      png({
        ...{ width: 2, height: 3, bits: 8, type: 3 },
        chunks: { PLTE: [0, 0, 0, 9, 9, 9], tRNS: [50] },
        rows: [
          [0, 1, 1],
          [0, 1],
        ],
      }),
    );

    expect(withPalette.pixels).toEqual([1, 1, 1, 0, 0, 0]);
    expect(withPalette.mask).toEqual([255, 255, 255, 50, 50, 50]);
  });

  // They went into the PDF as they were, and nobody heard of it. The data was damaged, which Acrobat can refuse
  it("are written anew if the end of the file is missing", () => {
    const rows = [
      [0, 1, 2],
      [0, 3, 4],
      [0, 5, 6],
    ];
    const file = (count: number) => {
      const whole = png({
        ...{ width: 2, height: 3, bits: 8, type: 0 },
        rows: rows.slice(0, count),
      });

      // Without the last chunk
      return whole.subarray(0, whole.length - 12);
    };
    const [cut, whole] = [file(2), file(3)];

    expect(embed(cut).pixels).toEqual([1, 2, 3, 4, 0, 0]);
    expect(loadImage(cut).image.missing).toBe("cut");
    // The end of the file is there, but not all rows. The message said that the end was missing
    const short = png({ width: 1, height: 3, bits: 8, type: 4, rows: rows.slice(0, 2) });

    expect(loadImage(short).image.missing).toBe("damaged");
    // All pixels are there
    expect(embed(whole).pixels).toEqual([1, 2, 3, 4, 5, 6]);
    expect(loadImage(whole).image.missing).toBeUndefined();
  });

  it("keep their color profile, once for all images", () => {
    const profile = Uint8Array.from(makeProfile("RGB "));
    const file = (value: number, space = profile) =>
      png({
        width: 1,
        height: 1,
        bits: 8,
        type: 2,
        chunks: { iCCP: [0x41, 0, 0, ...deflate(space)] },
        rows: [[0, value, 0, 0]],
      });
    const images = new DocumentImages(ObjectStore.create());
    const spaceOf = (image: Uint8Array) =>
      streamOf(images.get(loadImage(image))).dict.get("ColorSpace");
    const space = spaceOf(file(1)) as PdfValue[];

    expect(streamOf(space[1]).dict.number("N")).toBe(3);
    expect((spaceOf(file(2)) as PdfValue[])[1]).toBe(space[1]);
    // It is for other colors than the image has
    expect(String(spaceOf(file(3, Uint8Array.from(makeProfile("CMYK")))))).toBe("/DeviceRGB");
  });

  it("say what is wrong with them", () => {
    const source = { width: 1, height: 1, bits: 8, type: 0, rows: [[0, 0]] };

    expect(() => embed(png({ ...source, width: 0 }))).toThrow("size");
    expect(() => embed(png({ ...source, bits: 3 }))).toThrow("color type 0 with 3 bits");
    expect(() => embed(png({ ...source, type: 3 }))).toThrow("palette");
    expect(() => embed(makePng({ ...source, data: new Uint8Array(0) }))).toThrow("no pixels");
    // The file ends in the middle of its size
    expect(() => embed(png(source).subarray(0, 21))).toThrow("size");
    // It took all memory. Pictures without opacity go in as they are
    expect(() => embed(png({ ...source, type: 4, width: 90_000, height: 90_000 }))).toThrow(
      "fewer pixels",
    );
  });
});

describe("JPEG files", () => {
  it("go in as they are", () => {
    const file = makeJpeg({ width: 30, height: 20, components: 3 });
    const image = loadImage(file);
    const stream = streamOf(new DocumentImages(ObjectStore.create()).get(image));

    expect([image.width, image.height]).toEqual([30, 20]);
    expect(stream.data).toBe(file);
    expect(stream.dict.name("Filter")).toBe("DCTDecode");
    expect(stream.dict.name("ColorSpace")).toBe("DeviceRGB");
  });

  it("have ink the other way round if they come from Adobe", () => {
    const cmyk = { width: 1, height: 1, components: 4 };
    const adobe = [...Array.from("Adobe", char => char.charCodeAt(0)), 0, 100, 0, 0, 0, 0, 2];

    expect(embed(makeJpeg(cmyk)).dict.has("Decode")).toBe(false);
    expect(embed(makeJpeg({ ...cmyk, segments: [[0xee, adobe]] })).dict.numbers("Decode")).toEqual([
      1, 0, 1, 0, 1, 0, 1, 0,
    ]);
  });

  it("know how the camera was held", () => {
    const load = (orientation: number) =>
      loadImage(
        makeJpeg({ width: 30, height: 20, components: 3, segments: [[0xe1, exifOf(orientation)]] }),
      );
    /** Where the first pixel is shown, from the top left of the image */
    const corner = (orientation: number) => {
      const { x, y } = load(orientation).toUnit.apply({ x: 0, y: 1 });

      return [x, y];
    };

    expect([1, 2, 3, 4, 5, 6, 7, 8].map(corner)).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ]);
    expect([load(3).width, load(3).height]).toEqual([30, 20]);
    expect([load(6).width, load(6).height]).toEqual([20, 30]);
    // Not one of the eight
    expect(corner(9)).toEqual([0, 0]);
  });

  it("tell their pixels per inch", () => {
    const jfif = (unit: number, x: number, y = x): [number, number[]] => [
      0xe0,
      [...bytesOf("JFIF\0"), 1, 1, unit, x >> 8, x & 0xff, y >> 8, y & 0xff, 0, 0],
    ];
    const exif = (x: number, y = x, unit = 2): [number, number[]] => [
      0xe1,
      exifOfResolution(x, y, unit),
    ];
    const dpi = (...segments: Array<[number, number[]]>) =>
      loadImage(makeJpeg({ width: 30, height: 20, components: 3, segments })).dpi;

    expect(dpi()).toBeUndefined();
    expect(dpi(jfif(1, 300))).toBe(300);
    expect(dpi(jfif(2, 100))).toBe(254);
    expect(dpi(exif(203.2))).toBe(203.2);
    expect(dpi(exif(100, 100, 3))).toBe(254);
    // The program that wrote the file knows it better than the camera, in any order
    expect(dpi(jfif(1, 300), exif(72))).toBe(300);
    expect(dpi(exif(72), jfif(1, 300))).toBe(300);
    // Only the proportions of a pixel
    expect(dpi(jfif(0, 1))).toBeUndefined();
    expect(dpi(jfif(0, 1), exif(72))).toBe(72);
    expect(dpi(exif(72, 72, 1))).toBeUndefined();
    // Another number in each direction, and none
    expect(dpi(jfif(1, 204, 98))).toBeUndefined();
    expect(dpi(jfif(1, 0))).toBeUndefined();
    expect(dpi([0xe1, exifOfResolution(300, 300, 2).slice(0, 60)])).toBeUndefined();
    // Both are in the Exif data
    expect(dpi([0xe1, exifOf(6)])).toBeUndefined();
  });

  it("have a color profile in several parts", () => {
    const profile = makeProfile("GRAY");
    const part = (number: number, data: number[]): [number, number[]] => [
      0xe2,
      [...Array.from("ICC_PROFILE\0", char => char.charCodeAt(0)), number, 2, ...data],
    ];
    const { dict } = embed(
      makeJpeg({
        width: 1,
        height: 1,
        components: 1,
        segments: [part(2, profile.slice(50)), part(1, profile.slice(0, 50))],
      }),
    );

    expect([...streamOf(dict.array("ColorSpace")?.[1]).data]).toEqual(profile);
  });

  it("know if their end is missing", () => {
    const header = makeJpeg({
      ...{ width: 1, height: 1, components: 3 },
      // A small picture in the header has its own end
      segments: [[0xe1, [0xff, 0xd8, 0xff, 0xd9]]],
    });
    const pixels = [0xff, 0xda, 0, 4, 1, 1, 7, 7, 7];
    const file = (...end: number[]) =>
      Uint8Array.from([...header.subarray(0, header.length - 2), ...pixels, ...end]);
    const missing = (...end: number[]) => loadImage(file(...end)).image.missing;

    expect(missing()).toBe("perhaps");
    expect(missing(0xff)).toBe("perhaps");
    expect(missing(0xff, 0xd9)).toBeUndefined();
    // Phones put other data behind it
    expect(missing(0xff, 0xd9, 1, 2, 3)).toBeUndefined();
    expect(() => loadImage(header.subarray(0, header.length - 2))).toThrow("no pixels");
  });

  it("say what is wrong with them", () => {
    expect(() => loadImage(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))).toThrow("damaged");
    expect(() => loadImage(makeJpeg({ width: 1, height: 1, components: 3, bits: 12 }))).toThrow(
      "12 bits",
    );
  });
});

describe("PdfImage", () => {
  // They never had predictors, so that a photo took up to twice as many bytes as in a PNG file
  it("compresses what plugins decode as well as a PNG file", () => {
    const [width, height] = [200, 200];
    const pixels = Array.from({ length: width * height }, (_, i) => {
      const [x, y] = [i % width, Math.floor(i / width)];

      return [x + y, (x * y) >> 8, 255 - x, 200].map(value => value & 255);
    });
    const plugins = new PluginSet([
      {
        name: "decoder",
        imageDecoder: {
          canDecode: ([first]) => first === 7,
          decode: () => ({ width, height, rgba: Uint8Array.from(pixels.flat()) }),
        },
      },
    ]);
    const fromPlugin = embed(Uint8Array.of(7), plugins);
    const fromPng = embed(
      png({
        ...{ width, height, bits: 8, type: 6 },
        rows: Array.from({ length: height }, (_, y) => [
          0,
          ...pixels.slice(y * width, (y + 1) * width).flat(),
        ]),
      }),
    );

    expect(fromPlugin.pixels).toEqual(pixels.flatMap(([r, g, b]) => [r, g, b]));
    expect(fromPlugin.mask).toEqual(fromPng.mask);
    expect(fromPlugin.size).toBe(fromPng.size);
  });

  it("asks plugins for other formats", () => {
    const plugins = new PluginSet([
      {
        name: "test",
        imageDecoder: {
          canDecode: file => file[0] === 7,
          decode: () => ({ width: 1, height: 2, rgba: Uint8Array.of(1, 2, 3, 0, 4, 5, 6, 255) }),
        },
      },
    ]);
    const { pixels, mask } = embed(Uint8Array.of(7), plugins);

    expect(pixels).toEqual([1, 2, 3, 4, 5, 6]);
    expect(mask).toEqual([0, 255]);
    expect(() => imageFrom(Uint8Array.of(8), plugins)).toThrow("no plugin can read it");
  });

  it("contains the JPEG file that a plugin returns, with its transparency apart", () => {
    const jpeg = makeJpeg({ width: 2, height: 1, components: 3, segments: [[0xe1, exifOf(3)]] });
    const profile = Uint8Array.from(makeProfile("RGB "));
    const from = (more: object) =>
      new PluginSet([
        {
          name: "decoder",
          imageDecoder: {
            canDecode: ([first]) => first === 7,
            decode: () => ({ width: 2, height: 1, jpeg, ...more }),
          },
        },
      ]);
    const imageOf = (more: object) => imageFrom(Uint8Array.of(7), from(more));
    const { dict, size, mask } = embed(
      Uint8Array.of(7),
      from({ alpha: Uint8Array.of(255, 9), colorProfile: profile }),
    );

    expect(dict.name("Filter")).toBe("DCTDecode");
    expect(size).toBe(jpeg.length);
    expect(mask).toEqual([255, 9]);
    expect([...streamOf(dict.array("ColorSpace")?.[1]).data]).toEqual([...profile]);
    // Nothing of it is transparent
    expect(embed(Uint8Array.of(7), from({ alpha: Uint8Array.of(255, 255) })).mask).toBeUndefined();
    // What the plugin says counts more than what the JPEG file says
    expect(imageOf({}).image.orientation).toBe(3);
    expect(imageOf({ orientation: 6 })).toMatchObject({ width: 1, height: 2 });
    expect(() => imageOf({ width: 3 })).toThrow(
      "The plugin decoder returned a JPEG file of 2 × 1 pixels for an image of 3 × 1 pixels",
    );
  });

  // The second document got the image of the first one, although its plugin had other options
  it("is another one for each plugin that decodes it", () => {
    const file = Uint8Array.of(7);
    const plugin = (value: number) => ({
      name: "decoder",
      imageDecoder: {
        canDecode: () => true,
        decode: () => ({ width: 1, height: 1, rgba: new Uint8Array(4).fill(value) }),
      },
    });
    const [one, other] = [plugin(1), plugin(2)];

    expect(embed(file, new PluginSet([one])).pixels).toEqual([1, 1, 1]);
    expect(embed(file, new PluginSet([other])).pixels).toEqual([2, 2, 2]);
    // Several documents can have the same plugin
    expect(imageFrom(file, new PluginSet([one]))).toBe(imageFrom(file, new PluginSet([one])));
    expect(() => loadImage(file)).toThrow("This is not an image in the format JPEG or PNG");
  });

  it("is the same one for the same bytes", () => {
    const file = makeJpeg({ width: 1, height: 1, components: 1 });
    const images = new DocumentImages(ObjectStore.create());

    expect(loadImage(file)).toBe(loadImage(file));

    // This one was put into the document again each time
    const buffer = new Uint8Array(file).buffer;

    expect(loadImage(buffer)).toBe(loadImage(buffer));
    expect(images.get(loadImage(file))).toBe(images.get(loadImage(file)));
  });
});
