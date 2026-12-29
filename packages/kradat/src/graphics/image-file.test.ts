import { bytesOf, makeJpeg, makeProfile, readPngFile } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { HEIGHT, sampleAt, WIDTH } from "../../fixtures/jpeg2000/picture";
import { PdfError } from "../syntax/errors";
import { type DictEntries, PdfDict, PdfName, PdfStream, PdfString } from "../syntax/values";
import { type ImageFile, imageFile, type ImageFileOptions } from "./image-file";

const name = (text: string): PdfName => PdfName.of(text);

/** An image of 2 by 2 pixels in gray, if nothing else is said */
const imageOf = (data: number[], entries: DictEntries = {}): PdfStream =>
  new PdfStream(
    new PdfDict({
      Width: 2,
      Height: 2,
      BitsPerComponent: 8,
      ColorSpace: name("DeviceGray"),
      ...entries,
    }),
    Uint8Array.from(data),
  );

/** The file of an image that has nothing to complain about */
const fileOf = (data: Iterable<number>, entries?: DictEntries): ImageFile =>
  imageFile(imageOf([...data], entries), undefined, error => {
    throw error;
  })!;

/** What is in the PNG file of an image */
const pngOf = (data: number[], entries?: DictEntries) => readPngFile(fileOf(data, entries).data);

const JPEG = makeJpeg({ width: 2, height: 2, components: 3 });
const RGB = { ColorSpace: name("DeviceRGB") };
const DCT = { Filter: name("DCTDecode") };

/** The code of the error that an image gives */
function errorOf(entries: DictEntries, data = [1, 2, 3, 4]): string | undefined {
  try {
    fileOf(data, entries);
  } catch (error) {
    return error instanceof PdfError ? error.code : String(error);
  }

  return undefined;
}

describe("Files of images", () => {
  it("are JPEG files as they are", () => {
    expect(fileOf(JPEG, { ...RGB, ...DCT })).toEqual({
      data: JPEG,
      type: "image/jpeg",
      extension: "jpg",
    });
  });

  // They were negatives in all programs, and nobody could know
  it("tell if JPEG files are the other way round", () => {
    const Decode = [1, 0, 1, 0, 1, 0, 1, 0];
    const CMYK = { ...DCT, ColorSpace: name("DeviceCMYK") };
    const inks = makeJpeg({ width: 2, height: 2, components: 4 });
    const adobe = makeJpeg({
      width: 2,
      height: 2,
      components: 4,
      segments: [[0xee, [...bytesOf("Adobe")]]],
    });
    const gray = makeJpeg({ width: 2, height: 2, components: 1 });
    // From white to black, or to what the third number says
    const inkOf = (...C1: number[]) => [
      name("Separation"),
      name("Spot"),
      name("DeviceGray"),
      new PdfDict({ FunctionType: 2, Domain: [0, 1], C0: [1], C1, N: 1 }),
    ];

    expect(fileOf(JPEG, { ...RGB, ...DCT, Decode }).isInverted).toBe(true);
    expect(fileOf(gray, { ...DCT, Decode: [1, 0] }).isInverted).toBe(true);
    expect(fileOf(gray, DCT).isInverted).toBeUndefined();

    // Programs turn around the inks of Adobe's files by themselves
    expect(fileOf(adobe, { ...CMYK, Decode }).isInverted).toBeUndefined();
    expect(fileOf(adobe, CMYK).isInverted).toBe(true);
    expect(fileOf(inks, { ...CMYK, Decode }).isInverted).toBe(true);
    expect(fileOf(inks, CMYK).isInverted).toBeUndefined();

    // They show a single ink as if it was light
    expect(fileOf(gray, { ...DCT, ColorSpace: inkOf(0) }).isInverted).toBe(true);
    expect(fileOf(gray, { ...DCT, ColorSpace: inkOf(0), Decode }).isInverted).toBeUndefined();

    // What is damaged tells nothing, but the file is there
    expect(fileOf([1, 2], { ...RGB, ...DCT })).toEqual({
      data: Uint8Array.of(1, 2),
      type: "image/jpeg",
      extension: "jpg",
    });
    expect(fileOf(JPEG, { ...DCT, ColorSpace: name("Unknown"), Decode }).isInverted).toBe(true);
  });

  it("tell it of an opacity as well", () => {
    const opacityOf = (entries: DictEntries) =>
      fileOf([1, 2, 3, 4], { SMask: imageOf([...JPEG], { ...DCT, ...entries }) }).opacity;

    expect(opacityOf({})?.isInverted).toBeUndefined();
    expect(opacityOf({ Decode: [1, 0] })?.isInverted).toBe(true);
  });

  it("are PNG files with the same samples", () => {
    expect(pngOf([1, 2, 3, 4])).toEqual({
      width: 2,
      height: 2,
      bits: 8,
      type: 0,
      rows: [
        [1, 2],
        [3, 4],
      ],
      chunks: { IHDR: [0, 0, 0, 2, 0, 0, 0, 2, 8, 0, 0, 0, 0], IEND: [] },
    });

    const { type, rows } = pngOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], RGB);

    expect([type, rows]).toEqual([
      2,
      [
        [1, 2, 3, 4, 5, 6],
        [7, 8, 9, 10, 11, 12],
      ],
    ]);
  });

  it("keep what samples of other sizes have", () => {
    const small = pngOf([0b10000000, 0b01000000], { BitsPerComponent: 1 });
    const large = pngOf([1, 2, 3, 4, 5, 6, 7, 8], { BitsPerComponent: 16 });

    expect([small.bits, small.rows]).toEqual([1, [[0b10000000], [0b01000000]]]);
    expect([large.bits, large.rows[1]]).toEqual([16, [5, 6, 7, 8]]);
    // PNG files have no colors of 4 bits
    expect(
      pngOf([0x01, 0x23, 0x45, 0x67, 0x89, 0xab], { ...RGB, BitsPerComponent: 4 }).rows[0],
    ).toEqual([0x00, 0x11, 0x22, 0x33, 0x44, 0x55]);
  });

  it("can have their samples the other way round", () => {
    expect(pngOf([0, 1, 254, 255], { Decode: [1, 0] }).rows).toEqual([
      [255, 254],
      [1, 0],
    ]);

    // From a half on, which takes a color for each number
    const { type, chunks, rows } = pngOf([0, 1, 254, 255], { Decode: [0.5, 1] });

    expect([type, rows[1]]).toEqual([3, [254, 255]]);
    expect([chunks.PLTE.slice(0, 3), chunks.PLTE.slice(-3)]).toEqual([
      [128, 128, 128],
      [255, 255, 255],
    ]);
  });

  it("have a list of colors", () => {
    const { bits, type, rows, chunks } = pngOf([0b01000000, 0b10000000], {
      BitsPerComponent: 1,
      ColorSpace: [
        name("Indexed"),
        name("DeviceRGB"),
        1,
        new PdfString(Uint8Array.of(1, 2, 3, 4, 5, 6)),
      ],
    });

    expect([bits, type, rows]).toEqual([1, 3, [[0b01000000], [0b10000000]]]);
    expect(chunks.PLTE).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("have the colors of inks as screens show them", () => {
    const { type, rows } = pngOf([0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 255, 0, 0, 255, 0, 0], {
      ColorSpace: name("DeviceCMYK"),
    });

    expect([type, rows]).toEqual([
      2,
      [
        [255, 255, 255, 0, 174, 239],
        [255, 242, 0, 236, 0, 140],
      ],
    ]);
  });

  it("keep the profile of the colors", () => {
    const profile = new PdfStream(new PdfDict({ N: 1 }), Uint8Array.from(makeProfile("GRAY")));

    expect(
      pngOf([1, 2, 3, 4], { ColorSpace: [name("ICCBased"), profile] }).chunks.iCCP,
    ).toBeDefined();
    // The colors become a palette, which cannot have a profile for gray
    expect(
      pngOf([1, 2, 3, 4], { ColorSpace: [name("ICCBased"), profile], Decode: [0.5, 1] }).chunks
        .iCCP,
    ).toBeUndefined();
  });

  it("have an opacity", () => {
    const SMask = imageOf([0, 100, 200, 255]);
    const gray = pngOf([1, 2, 3, 4], { SMask });
    const color = pngOf([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], { ...RGB, SMask });

    expect([gray.type, gray.rows]).toEqual([
      4,
      [
        [1, 0, 2, 100],
        [3, 200, 4, 255],
      ],
    ]);
    expect([color.type, color.rows[1]]).toEqual([6, [7, 8, 9, 200, 10, 11, 12, 255]]);
  });

  it("are as large as their mask, if that has more pixels", () => {
    // 1 is what cannot be seen
    const mask = (entries: DictEntries) =>
      imageOf([0b01000000, 0b11110000], {
        Width: 4,
        BitsPerComponent: 1,
        ImageMask: true,
        ...entries,
      });

    expect(pngOf([1, 2, 3, 4], { Mask: mask({}) }).rows).toEqual([
      [1, 255, 1, 0, 2, 255, 2, 255],
      [3, 0, 3, 0, 4, 0, 4, 0],
    ]);
    expect(pngOf([1, 2, 3, 4], { Mask: mask({ Decode: [1, 0] }) }).rows[0]).toEqual([
      1, 0, 1, 255, 2, 0, 2, 0,
    ]);
  });

  it("have two files if one of them would have too many pixels", () => {
    // A picture of 2 by 2 pixels with a mask for all of a large plan
    const Mask = imageOf([0], {
      Width: 10_000,
      Height: 7000,
      BitsPerComponent: 1,
      ImageMask: true,
    });
    const { data, opacity } = fileOf([1, 2, 3, 4], { Mask });

    expect(readPngFile(data).width).toBe(2);
    expect(opacity?.type).toBe("image/png");
  });

  it("have no pixels of a color that means nothing", () => {
    expect(pngOf([1, 2, 3, 4], { Mask: [2, 3] }).rows).toEqual([
      [1, 255, 2, 0],
      [3, 0, 4, 255],
    ]);
  });

  it("have their colors as they were before they were mixed with another one", () => {
    const SMask = imageOf([255, 128, 0, 51], { Matte: [0] });

    expect(pngOf([10, 10, 10, 10], { SMask }).rows).toEqual([
      [10, 255, 20, 128],
      [10, 0, 50, 51],
    ]);
  });

  it("have the opacity in a file of its own if a JPEG file has to stay as it is", () => {
    const photo = fileOf(JPEG, { ...DCT, SMask: imageOf([1, 2, 3, 4]) });
    const plain = fileOf([1, 2, 3, 4], { SMask: imageOf([...JPEG], DCT) });

    expect(photo.data).toEqual(JPEG);
    expect(readPngFile(photo.opacity?.data ?? JPEG).rows).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect([plain.type, plain.opacity?.type]).toEqual(["image/png", "image/jpeg"]);
  });

  it("are black where a stencil lets ink through", () => {
    const stencil = { ImageMask: true, BitsPerComponent: 1, ColorSpace: null };
    const { rows, chunks } = pngOf([0b01000000, 0b10000000], stencil);

    expect(rows).toEqual([[0b01000000], [0b10000000]]);
    expect([chunks.PLTE, chunks.tRNS]).toEqual([
      [0, 0, 0, 0, 0, 0],
      [255, 0],
    ]);
    expect(pngOf([0, 0], { ...stencil, Decode: [1, 0] }).chunks.tRNS).toEqual([0, 255]);
  });

  it("come from fax pictures, also if their lines are longer", () => {
    const { bits, rows } = pngOf([0b00101111, 0b01100000], {
      Filter: name("CCITTFaxDecode"),
      // Two white and three black pixels, and then nothing changes
      DecodeParms: new PdfDict({ K: -1, Columns: 16 }),
      Width: 8,
      Height: 1,
    });

    expect([bits, rows]).toEqual([1, [[0b11000111]]]);
  });

  // Three bytes took a minute and 10 GB of memory
  it("do not take all memory if their size is wrong", () => {
    const start = performance.now();

    for (const ColorSpace of [name("DeviceGray"), name("DeviceCMYK")]) {
      expect(errorOf({ ColorSpace, Width: 10_000, Height: 10_000 }, [1, 2, 3])).toBe(
        "invalid-file",
      );
      expect(errorOf({ ColorSpace, Width: 1e6, Height: 1e6 }, [1, 2, 3])).toBe("too-large");
    }

    const DecodeParms = new PdfDict({ Columns: 1e9 });

    expect(errorOf({ Filter: name("CCITTFaxDecode"), DecodeParms, Height: 1000 })).toBe(
      "too-large",
    );
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("have what is left of damaged ones", () => {
    expect(pngOf([1, 2, 3]).rows).toEqual([
      [1, 2],
      [3, 0],
    ]);
    expect(pngOf([1, 2, 3, 4, 5, 6]).rows[1]).toEqual([3, 4]);
    expect(errorOf({}, [])).toBe("invalid-file");
    expect(errorOf({ Width: 0 })).toBe("invalid-file");
    expect(errorOf({ Width: 1.5 })).toBe("invalid-file");
    expect(errorOf({ BitsPerComponent: 7 })).toBe("invalid-file");
    expect(errorOf({ ColorSpace: name("Unknown") })).toBe("invalid-file");
    expect(errorOf({ Filter: name("JBIG2Decode") })).toBe("unsupported");
  });

  it("go on without what cannot be read, if that is no reason to stop", () => {
    const scan = { Filter: name("JBIG2Decode") };
    const read = (entries: DictEntries) => {
      const told: string[] = [];
      const file = imageFile(imageOf([1, 2, 3, 4], entries), undefined, ({ message }, outcome) =>
        told.push(message + outcome),
      );

      return { told, file };
    };
    const all = read({ ...scan, SMask: imageOf([1], scan) });
    const mask = read({ SMask: imageOf([1], scan) });

    // Without the image, nobody needs to know about its opacity
    expect(all.told).toHaveLength(1);
    expect(all.told[0]).toMatch(/JBIG2Decode cannot.*\n.*undefined/);
    expect(all.file).toBeUndefined();
    expect(mask.told).toHaveLength(1);
    expect(mask.told[0]).toMatch(/JBIG2Decode cannot.*\n.*transparent/);
    expect(readPngFile(mask.file!.data).rows).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it("tell only once what is a reason to stop", () => {
    let count = 0;
    const image = imageOf([1, 2, 3, 4], { SMask: imageOf([1], { Filter: name("JBIG2Decode") }) });

    expect(() =>
      imageFile(image, undefined, error => {
        count++;
        throw error;
      }),
    ).toThrow("JBIG2Decode");
    expect(count).toBe(1);
  });
});

describe("Files of JPEG 2000 images", () => {
  const X = 17;
  const Y = 20;
  const parts = [0, 1, 2, 3].map(part => sampleAt(X, Y, part));
  // Nothing in the document says how large they are
  const JPX = {
    Filter: name("JPXDecode"),
    BitsPerComponent: undefined,
    ColorSpace: undefined,
    Width: undefined,
    Height: undefined,
  };
  const load = (file: string): number[] => [
    ...readFileSync(`packages/kradat/fixtures/jpeg2000/${file}`),
  ];
  const pngFrom = (file: string, entries: DictEntries = {}) =>
    pngOf(load(file), { ...JPX, ...entries });
  /** The numbers of one pixel in a row */
  const pixel = ({ rows }: ReturnType<typeof readPngFile>, count: number, x = X, y = Y) =>
    rows[y].slice(x * count, (x + 1) * count);

  it("are PNG files", () => {
    const png = pngFrom("styles.jp2");
    const gray = pngFrom("bypass.j2k", { ColorSpace: name("DeviceGray") });

    expect([png.width, png.height, png.bits, png.type]).toEqual([WIDTH, HEIGHT, 8, 2]);
    expect(pixel(png, 3)).toEqual(parts.slice(0, 3));
    expect([gray.width, gray.height, gray.bits, gray.type]).toEqual([WIDTH, HEIGHT, 8, 0]);
    expect(pixel(gray, 1)).toEqual([parts[0]]);
  });

  it("have the colors that the document says", () => {
    const table = new PdfString(Uint8Array.from({ length: 768 }, (_, i) => (i * 7) & 255));
    const ColorSpace = [name("Indexed"), name("DeviceRGB"), 255, table];
    const { rows, chunks } = pngFrom("bypass.j2k", { ColorSpace });

    expect(rows[Y][X]).toBe(parts[0]);
    expect(chunks.PLTE.slice(3, 6)).toEqual([21, 28, 35]);
  });

  it("have the colors of the file if the document says nothing, or something else", () => {
    // The same ones in a document without JPEG 2000
    const inks = pngOf(parts, { Width: 1, Height: 1, ColorSpace: name("DeviceCMYK") });

    expect(pixel(pngFrom("inks.j2k"), 3)).toEqual(pixel(inks, 3, 0, 0));
    expect(pixel(pngFrom("styles.jp2", { ColorSpace: name("DeviceCMYK") }), 3)).toEqual(
      parts.slice(0, 3),
    );
    expect(pixel(pngFrom("styles.jp2", { ColorSpace: name("Unknown") }), 3)).toEqual(
      parts.slice(0, 3),
    );
  });

  it("can have 16 bits", () => {
    const png = pngFrom("deep.j2k");

    expect(png.bits).toBe(16);
    expect(pixel(png, 2)).toEqual([parts[0], parts[0] ^ 0x5a]);
  });

  it("are as bright with any number of bits", () => {
    /** The same file, but it says that the numbers have fewer bits. Most become the largest one */
    const read = (file: string, bits: number) => {
      const data = load(file);

      data[42] = bits - 1;

      return pngOf(data, JPX);
    };
    const [few, many] = [read("bypass.j2k", 4), read("deep.j2k", 12)];

    expect(pixel(few, 1, 16, 8)).toEqual([15]);
    expect(few.chunks.PLTE.slice(45)[0]).toBe(255);
    expect(few.chunks.PLTE.slice(3, 6)).toEqual([17, 17, 17]);
    expect(many.bits).toBe(16);
    expect(pixel(many, 2, 16, 8)).toEqual([255, 255]);
  });

  it("can have a color that nobody sees", () => {
    const [gray] = parts;
    const png = pngFrom("bypass.j2k", { ColorSpace: name("DeviceGray"), Mask: [gray, gray] });

    expect(pixel(png, 2)).toEqual([gray, 0]);
    expect(pixel(png, 2, 16, 8)).toEqual([255, 255]);
  });

  it("are not changed by `Decode`", () => {
    expect(pixel(pngFrom("bypass.j2k", { Decode: [1, 0] }), 1)).toEqual([parts[0]]);
  });

  it("can have their opacity in themselves", () => {
    // Three colors, and a fourth number that nothing is said about
    const file = load("inks.j2k");
    const mixed = file.findIndex((byte, i) => byte === 0xff && file[i + 1] === 0x52) + 8;

    file[mixed] = 1;

    const read = (entries?: DictEntries) => pngOf(file, { ...JPX, ...entries });
    const opaque = pixel(read(), 3);

    expect(read().type).toBe(2);
    expect(read({ SMaskInData: 1 }).type).toBe(6);
    expect(pixel(read({ SMaskInData: 1 }), 4)).toEqual([...opaque, parts[3]]);
    // The colors are already darker by it
    expect(pixel(read({ SMaskInData: 2 }), 4)).toEqual([
      ...opaque.map(part => Math.min(Math.round((part * 255) / parts[3]), 255)),
      parts[3],
    ]);
  });

  it("can be the opacity of others", () => {
    const SMask = imageOf(load("bypass.j2k"), JPX);
    const Mask = imageOf(load("bypass.j2k"), { ...JPX, ImageMask: true });
    const soft = pngOf([7], { Width: 1, Height: 1, SMask });
    const hard = pngOf([7], { Width: 1, Height: 1, Mask });

    expect(pixel(soft, 2)).toEqual([7, parts[0]]);
    // In a stencil, 1 is what cannot be seen
    expect(pixel(hard, 2)).toEqual([7, parts[0] >= 128 ? 0 : 255]);
    expect(pixel(hard, 2, 2, 2)).toEqual([7, sampleAt(2, 2, 0) >= 128 ? 0 : 255]);
  });

  it("can be stencils", () => {
    const png = pngFrom("bypass.j2k", { ImageMask: true });
    const isSet = (x: number, y: number) => (png.rows[y][x >> 3] >> (7 - (x & 7))) & 1;

    expect([png.width, png.height, png.bits]).toEqual([WIDTH, HEIGHT, 1]);
    expect(png.chunks.tRNS).toEqual([255, 0]);
    // They have no opacity besides, whatever the document says
    expect(
      fileOf(load("bypass.j2k"), { ...JPX, ImageMask: true, SMask: imageOf([1]) }).opacity,
    ).toBeUndefined();

    for (let x = 0; x < WIDTH; x++) {
      expect(isSet(x, 5)).toBe(sampleAt(x, 5, 0) >> 7);
    }
  });

  describe("with `keepJpeg2000`", () => {
    const stored = (data: number[]): ImageFile => ({
      data: Uint8Array.from(data),
      type: "image/jp2",
      extension: "jp2",
    });
    const kept = (data: Iterable<number>, entries: DictEntries, options?: ImageFileOptions) =>
      imageFile(
        imageOf([...data], entries),
        undefined,
        error => {
          throw error;
        },
        undefined,
        options ?? { keepJpeg2000: true },
      )!;
    const file = load("bypass.j2k");
    const SMask = imageOf(file, JPX);

    it("are as they are in the document, also if Kradat cannot read them", () => {
      expect(kept(file, JPX)).toEqual(stored(file));
      expect(kept([9], JPX)).toEqual(stored([9]));
      expect(kept(file, JPX, { keepJpeg2000: false }).type).toBe("image/png");
      expect(kept(file, JPX, {}).type).toBe("image/png");
    });

    it("have their opacity in a second file", () => {
      const { opacity, ...rest } = kept(file, { ...JPX, SMask: imageOf([1, 2, 3, 4]) });

      expect(rest).toEqual(stored(file));
      expect(readPngFile(opacity!.data).rows).toEqual([
        [1, 2],
        [3, 4],
      ]);
      expect(kept(file, { ...JPX, SMask }).opacity).toEqual(stored(file));
      expect(kept(JPEG, { ...RGB, ...DCT, SMask }).opacity).toEqual(stored(file));
      expect(kept(JPEG, { ...RGB, ...DCT, SMask }, {}).opacity?.type).toBe("image/png");
    });

    it("are still a part of PNG files", () => {
      const png = kept([7], { Width: 1, Height: 1, SMask });

      expect(png.opacity).toBeUndefined();
      expect(png).toEqual(fileOf([7], { Width: 1, Height: 1, SMask }));
    });

    // As a file of their own, they would be the other way round, and without the color of the page
    it("are PNG files if they are stencils", () => {
      const Mask = imageOf(file, { ...JPX, ImageMask: true });

      expect(kept(file, { ...JPX, ImageMask: true })).toEqual(
        fileOf(file, { ...JPX, ImageMask: true }),
      );
      expect(kept(file, { ...JPX, Mask }).opacity?.type).toBe("image/png");
    });
  });

  it("stay as they are if they cannot be read", () => {
    const told: string[] = [];
    const read = (entries: DictEntries) =>
      imageFile(imageOf([9], entries), undefined, ({ message }, outcome) => {
        told.push(message + outcome);
      })!;
    const file: ImageFile = { data: Uint8Array.of(9), type: "image/jp2", extension: "jp2" };

    expect(read(JPX)).toEqual(file);
    expect(read({ Width: 1, Height: 1, SMask: imageOf([9], JPX) }).opacity).toEqual(file);
    expect(told).toHaveLength(2);
    expect(told[0]).toMatch(/damaged.*\n.*JPEG 2000 file/);
    expect(told[1]).toBe(told[0]);
  });
});
