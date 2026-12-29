import { bytesOf, makeJpeg, makeProfile, readPngFile } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { type DecodedSamples, PluginSet } from "../plugins/plugins";
import { PdfError } from "../syntax/errors";
import { type DictEntries, PdfDict, PdfName, PdfStream, PdfString } from "../syntax/values";
import { type ImageFile, imageFile } from "./image-file";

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
  imageFile(imageOf([...data], entries), undefined, new PluginSet(), error => {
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
    expect(fileOf([1, 2], { Filter: name("JPXDecode") }).type).toBe("image/jp2");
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
      const file = imageFile(
        imageOf([1, 2, 3, 4], entries),
        undefined,
        new PluginSet(),
        ({ message }, outcome) => told.push(message + outcome),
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
      imageFile(image, undefined, new PluginSet(), error => {
        count++;
        throw error;
      }),
    ).toThrow("JBIG2Decode");
    expect(count).toBe(1);
  });
});

describe("Files of JPEG 2000 images", () => {
  const JPX = { Filter: name("JPXDecode"), BitsPerComponent: undefined };
  const SIZE = { width: 2, height: 1 };

  /** A plugin for images that begin with 9. It gives samples only if they are as many as needed */
  const decoderOf = (samples: number[], more: Partial<DecodedSamples> = {}) =>
    new PluginSet([
      {
        name: "decoder",
        imageDecoder: {
          canDecode: file => file[0] === 9,
          decode: () => ({ ...SIZE, rgba: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8) }),
          decodeSamples: (_, components) =>
            samples.length === components * 2
              ? { ...SIZE, bits: 8, samples: Uint8Array.from(samples), ...more }
              : undefined,
        },
      },
    ]);
  const read = (plugins: PluginSet, entries: DictEntries = {}, data = [9]): ImageFile =>
    imageFile(imageOf(data, { ...JPX, ...entries }), undefined, plugins, error => {
      throw error;
    })!;
  const pngFrom = (...args: Parameters<typeof read>) => readPngFile(read(...args).data);

  it("are PNG files if a plugin reads them", () => {
    const png = pngFrom(decoderOf([10, 20]));

    expect([png.width, png.height, png.bits, png.type]).toEqual([2, 1, 8, 0]);
    expect(png.rows).toEqual([[10, 20]]);
    expect(read(decoderOf([10, 20]), {}, [8]).type).toBe("image/jp2");
    expect(read(new PluginSet()).type).toBe("image/jp2");
  });

  it("have the colors that the document says", () => {
    const table = new PdfString(Uint8Array.of(1, 2, 3, 40, 50, 60));
    const ColorSpace = [name("Indexed"), name("DeviceRGB"), 1, table];
    const { rows, chunks } = pngFrom(decoderOf([1, 0], { bits: 4 }), { ColorSpace });

    expect(rows[0].map(index => chunks.PLTE.slice(index * 3, index * 3 + 3))).toEqual([
      [40, 50, 60],
      [1, 2, 3],
    ]);
    // No ink is white
    expect(
      pngFrom(decoderOf([0, 0, 0, 0, 0, 255, 0, 0]), { ColorSpace: name("DeviceCMYK") }).rows,
    ).toEqual([[255, 255, 255, 236, 0, 140]]);
  });

  it("have the colors of the file if the document says nothing, or something else", () => {
    const rows = [[1, 2, 3, 5, 6, 7]];

    expect(pngFrom(decoderOf([10, 20]), { ColorSpace: undefined }).rows).toEqual(rows);
    expect(pngFrom(decoderOf([10, 20]), { ColorSpace: name("DeviceCMYK") }).rows).toEqual(rows);
    expect(pngFrom(decoderOf([10, 20]), { ColorSpace: undefined, SMaskInData: 1 }).rows).toEqual([
      [1, 2, 3, 4, 5, 6, 7, 8],
    ]);
  });

  it("can have any number of bits", () => {
    const few = pngFrom(decoderOf([1, 3], { bits: 2 }));
    const samples = Uint16Array.of(4095, 2048);
    const many = pngFrom(decoderOf([0, 0], { bits: 12, samples }));

    // The numbers of two grays
    expect(few.rows).toEqual([[1, 3]]);
    expect([few.chunks.PLTE.slice(3, 6), few.chunks.PLTE.slice(9, 12)]).toEqual([
      [85, 85, 85],
      [255, 255, 255],
    ]);
    expect(many.bits).toBe(16);
    expect(many.rows).toEqual([[255, 255, 0x80, 0x08]]);
  });

  it("are not changed by `Decode`", () => {
    expect(pngFrom(decoderOf([10, 20]), { Decode: [1, 0] }).rows).toEqual([[10, 20]]);
  });

  it("can have their opacity in themselves", () => {
    const image = decoderOf([10, 20], { opacity: Uint8Array.of(51, 255) });

    expect(pngFrom(image).rows).toEqual([[10, 20]]);
    expect(pngFrom(image, { SMaskInData: 1 }).rows).toEqual([[10, 51, 20, 255]]);
    // The first color is already darker by its opacity, which is a fifth
    expect(pngFrom(image, { SMaskInData: 2 }).rows).toEqual([[50, 51, 20, 255]]);
  });

  it("can be the opacity of others", () => {
    const SMask = imageOf([9], JPX);
    const plain = { Width: 2, Height: 1 };
    const png = readPngFile(
      imageFile(imageOf([1, 2], { ...plain, SMask }), undefined, decoderOf([10, 20]), error => {
        throw error;
      })!.data,
    );

    expect(png.rows).toEqual([[1, 10, 2, 20]]);
  });

  it("stay as they are if the plugin cannot read them", () => {
    const told: string[] = [];
    const plugins = new PluginSet([
      {
        name: "decoder",
        imageDecoder: {
          canDecode: () => true,
          decode: () => {
            throw new PdfError("invalid-file", "It is damaged");
          },
        },
      },
    ]);
    const file = imageFile(imageOf([9], JPX), undefined, plugins, ({ message }, outcome) =>
      told.push(message + outcome),
    );

    expect(file).toEqual({ data: Uint8Array.of(9), type: "image/jp2", extension: "jp2" });
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/damaged\n.*JPEG 2000/);
  });
});
