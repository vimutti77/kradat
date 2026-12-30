import {
  ArithmeticEncoder,
  bytesOf,
  encodeGeneric,
  encodeRefinement,
  jbig2,
  makeJpeg,
  makeProfile,
  readPngFile,
} from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { HEIGHT, sampleAt, WIDTH } from "../../fixtures/jpeg2000/picture";
import { ascii } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { type DictEntries, PdfDict, PdfName, PdfStream, PdfString } from "../syntax/values";
import { type ImageFile, imageFile, type ImageFileOptions, type ReportImage } from "./image-file";
import { readJpeg } from "./jpeg";
import { type Component, writeBlocks } from "./jpeg-blocks";
import { decodeJpeg } from "./jpeg-pixels";
import { readPng } from "./png";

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
const fileOf = (
  data: Iterable<number>,
  entries?: DictEntries,
  options?: ImageFileOptions,
): ImageFile =>
  imageFile(
    imageOf([...data], entries),
    undefined,
    error => {
      throw error;
    },
    undefined,
    options,
  )!;

/** The file of an image, and what is said about it */
function toldOf(data: Iterable<number>, entries: DictEntries, options?: ImageFileOptions) {
  const told: Array<[message: string, isWarning: boolean]> = [];
  const file = imageFile(
    imageOf([...data], entries),
    undefined,
    ({ message }, outcome, isWarning = false) => told.push([message + outcome, isWarning]),
    undefined,
    options,
  );

  return { file, told };
}

/** What is in the PNG file of an image */
const pngOf = (data: number[], entries?: DictEntries) => readPngFile(fileOf(data, entries).data);

/** What Adobe's programs write into JPEG files, with how the colors are stored */
const adobe = (transform: number): number[] => [
  ...[0xff, 0xee, 0, 14],
  ...[...bytesOf("Adobe"), 0, 100, 0, 0, 0, 0, transform],
];

/**
 * A JPEG file of 16 by 8 pixels, with a color on its left side and another one on its right side. They
 * are stored as they are, without light apart from color.
 */
const jpegOf = (left: number[], right: number[], kept = adobe(0)): Uint8Array =>
  writeBlocks({
    frame: {
      ...{ width: 16, height: 8, isProgressive: false, maxAcross: 1, maxDown: 1 },
      components: left.map((_, i): Component => {
        const numbers = new Int16Array(128);

        [left, right].forEach((color, block) => (numbers[block * 64] = (color[i] - 128) * 8));

        return {
          ...{ id: i + 1, across: 1, down: 1, table: 0, wide: 2, high: 1, stride: 2 },
          numbers,
        };
      }),
    },
    tables: [new Uint16Array(64).fill(1)],
    kept: [Uint8Array.from(kept)],
  });

/** The colors on both sides of such a file, as programs read it */
function sidesOf({ type, data }: ImageFile): number[][] {
  if (type === "image/png") {
    const { width, rows, chunks } = readPngFile(data);
    const parts = rows[0].length / width;
    const sides = [rows[0].slice(0, parts), rows[0].slice(-parts)];

    return chunks.PLTE
      ? sides.map(([color]) => chunks.PLTE.slice(color * 3, color * 3 + 3))
      : sides;
  }

  const { data: pixels } = decodeJpeg(data, false);
  const parts = pixels.length / 128;

  return [[...pixels.slice(0, parts)], [...pixels.slice(-parts)]];
}

/** Only a header, which is enough for files that nobody has to read */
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

  // Programs like InDesign move the profile to the PDF file. Without it, the colors were others
  it("have the color profile that the document has for a JPEG file", () => {
    const icc = (data: number[], N: number) => [
      name("ICCBased"),
      new PdfStream(new PdfDict({ N }), Uint8Array.from(data)),
    ];
    const profileOf = (file: ImageFile) => [...(readJpeg(file.data).profile ?? [])];
    const segment = (data: number[]): [number, number[]] => [
      0xe2,
      [...ascii("ICC_PROFILE\0"), 1, 1, ...data],
    ];
    const [rgb, inks] = [makeProfile("RGB "), makeProfile("CMYK")];
    // It takes two parts of a file
    const long = [...inks, ...Array.from({ length: 70_000 }, (_, i) => i % 251)];
    const adobe: [number, number[]] = [0xee, [...ascii("Adobe"), 0, 100, 0, 0, 0, 0, 2]];
    const photo = fileOf(JPEG, { ...DCT, ColorSpace: icc(rgb, 3) });
    const printed = fileOf(
      makeJpeg({ width: 2, height: 2, components: 4, segments: [adobe, segment(inks)] }),
      { ...DCT, ColorSpace: icc(long, 4), Decode: [1, 0, 1, 0, 1, 0, 1, 0] },
    );
    // Kradat would write them the other way round
    const same = makeJpeg({
      ...{ width: 2, height: 2, components: 3 },
      segments: [segment(rgb), adobe],
    });

    expect(profileOf(photo)).toEqual(rgb);
    // The rest of the file is the same
    expect(photo.data.length).toBe(JPEG.length + rgb.length + 18);
    expect(photo.data.slice(-JPEG.length + 2)).toEqual(JPEG.slice(2));

    expect(profileOf(printed)).toEqual(long);
    expect(printed.isInverted).toBeUndefined();
    // What says how to read the inks stays in front
    expect([...printed.data.slice(2, 4)]).toEqual([0xff, 0xee]);

    expect(fileOf(same, { ...DCT, ColorSpace: icc(rgb, 3) }).data).toEqual(same);
    // This one is for other colors, which is an error of the document
    expect(fileOf(JPEG, { ...DCT, ColorSpace: icc(inks, 4) }).data).toEqual(JPEG);
  });

  it("have as much of the color profile as asked for", () => {
    const table = Array.from({ length: 40 }, (_, i) => i);
    const profile = makeProfile("CMYK", { A2B0: table, B2A0: [...table, ...table] });
    const icc = (data: number[], N: number) => [
      name("ICCBased"),
      new PdfStream(new PdfDict({ N }), Uint8Array.from(data)),
    ];
    const image = (data: Iterable<number>, entries: DictEntries) => (options?: ImageFileOptions) =>
      imageFile(
        imageOf([...data], entries),
        undefined,
        error => {
          throw error;
        },
        undefined,
        options,
      )!;
    const lengthOf = (file: ImageFile) => readJpeg(file.data).profile?.length;
    const jpeg = makeJpeg({ width: 2, height: 2, components: 4 });
    const printed = image(jpeg, { ...DCT, ColorSpace: icc(profile, 4) });

    expect(lengthOf(printed())).toBe(profile.length);
    expect(lengthOf(printed({ attachColorProfile: "full" }))).toBe(profile.length);
    expect(lengthOf(printed({ attachColorProfile: "compact" }))).toBe(128 + 4 + 12 + 40);
    expect(printed({ attachColorProfile: false }).data).toEqual(jpeg);

    // One that is in the file itself
    const own = makeJpeg({
      ...{ width: 2, height: 2, components: 4 },
      segments: [[0xe2, [...ascii("ICC_PROFILE\0"), 1, 1, ...profile]]],
    });
    const photo = image(own, { ...DCT, ColorSpace: name("DeviceCMYK") });

    expect(photo().data).toEqual(own);
    expect(lengthOf(photo({ attachColorProfile: "compact" }))).toBe(128 + 4 + 12 + 40);
    expect(photo({ attachColorProfile: false }).data).toEqual(jpeg);

    // The same for PNG files
    const curves = { rTRC: table, gTRC: table, bTRC: table, dmdd: table };
    const screen = image([1, 2, 3, 4, 5, 6], {
      ...{ Width: 2, Height: 1 },
      ColorSpace: icc(makeProfile("RGB ", curves), 3),
    });
    const sizes = (["full", "compact", false] as const).map(
      kind => readPng(screen({ attachColorProfile: kind }).data).profile?.length,
    );

    expect(sizes).toEqual([128 + 4 + 4 * 12 + 4 * 40, 128 + 4 + 3 * 12 + 40, undefined]);

    const stencil = (options?: ImageFileOptions) =>
      imageFile(
        imageOf([0], { Width: 1, Height: 1, ImageMask: true }),
        undefined,
        () => undefined,
        { color: [1, 0, 0], profile: Uint8Array.from(makeProfile("RGB ", curves)) },
        options,
      )!;

    expect(readPng(stencil().data).profile).toHaveLength(340);
    expect(readPng(stencil({ attachColorProfile: "compact" }).data).profile).toHaveLength(208);
  });

  // They were negatives in all programs, and nobody could know
  it("tell with `keepOriginal` if JPEG files are the other way round", () => {
    const isInverted = (data: Uint8Array, entries: DictEntries) =>
      fileOf(data, entries, { keepOriginal: true }).isInverted;
    const Decode = [1, 0, 1, 0, 1, 0, 1, 0];
    const CMYK = { ...DCT, ColorSpace: name("DeviceCMYK") };
    const inks = makeJpeg({ width: 2, height: 2, components: 4 });
    const others = makeJpeg({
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

    expect(isInverted(JPEG, { ...RGB, ...DCT, Decode })).toBe(true);
    expect(isInverted(gray, { ...DCT, Decode: [1, 0] })).toBe(true);
    expect(isInverted(gray, DCT)).toBeUndefined();

    // Programs turn around the inks of Adobe's files by themselves
    expect(isInverted(others, { ...CMYK, Decode })).toBeUndefined();
    expect(isInverted(others, CMYK)).toBe(true);
    expect(isInverted(inks, { ...CMYK, Decode })).toBe(true);
    expect(isInverted(inks, CMYK)).toBeUndefined();

    // They show a single ink as if it was light
    expect(isInverted(gray, { ...DCT, ColorSpace: inkOf(0) })).toBe(true);
    expect(isInverted(gray, { ...DCT, ColorSpace: inkOf(0), Decode })).toBeUndefined();

    // What is damaged tells nothing, but the file is there
    expect(fileOf([1, 2], { ...RGB, ...DCT })).toEqual({
      data: Uint8Array.of(1, 2),
      type: "image/jpeg",
      extension: "jpg",
    });
    expect(isInverted(JPEG, { ...DCT, ColorSpace: name("Unknown"), Decode })).toBe(true);
  });

  // They were negatives, and an app had to turn them around with an image program
  it("are JPEG files with the colors of the page, also if only the document says that", () => {
    const Decode = [1, 0, 1, 0, 1, 0, 1, 0];
    const CMYK = { ...DCT, ColorSpace: name("DeviceCMYK") };
    const [photo, gray] = [jpegOf([250, 20, 30], [0, 128, 200]), jpegOf([10], [250])];
    const [first, second] = [
      [0, 50, 100, 0],
      [0, 0, 0, 255],
    ];
    const shown = (data: Uint8Array, entries: DictEntries) => {
      const file = fileOf(data, entries);

      expect([file.type, file.isInverted]).toEqual(["image/jpeg", undefined]);

      return file;
    };
    /** All that can be seen, if each number can be off by one */
    const isNegativeOf = (file: ImageFile, ...colors: number[][]) =>
      sidesOf(file)
        .flat()
        .every((value, i) => Math.abs(255 - value - colors.flat()[i]) <= 1);

    expect(shown(photo, { ...RGB, ...DCT }).data).toEqual(photo);
    expect(
      isNegativeOf(shown(photo, { ...RGB, ...DCT, Decode }), [250, 20, 30], [0, 128, 200]),
    ).toBe(true);
    expect(isNegativeOf(shown(gray, { ...DCT, Decode: [1, 0] }), [10], [250])).toBe(true);

    // Programs turn around the inks of Adobe's files by themselves
    expect(shown(jpegOf(first, second), { ...CMYK, Decode }).data).toEqual(jpegOf(first, second));
    expect(isNegativeOf(shown(jpegOf(first, second), CMYK), first, second)).toBe(true);
    expect(isNegativeOf(shown(jpegOf(first, second, []), { ...CMYK, Decode }), first, second)).toBe(
      true,
    );
    expect(shown(jpegOf(first, second, []), CMYK).data).toEqual(jpegOf(first, second, []));
  });

  // Programs showed a picture in red ink as a gray negative
  it("are PNG files if a JPEG file cannot have the colors of the page", () => {
    const inkOf = (...C1: number[]) => [
      name("Separation"),
      name("Spot"),
      name("DeviceRGB"),
      new PdfDict({ FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1, N: 1 }),
    ];
    const gray = jpegOf([0], [255]);
    const black = fileOf(gray, { ...DCT, ColorSpace: inkOf(0.1, 0.1, 0.1) });
    const lab = [name("Lab"), new PdfDict({ WhitePoint: [0.95, 1, 1.09] })];
    const sides = (data: Uint8Array, entries: DictEntries) => {
      const file = fileOf(data, { ...DCT, ...entries });

      expect(file.type).toBe("image/png");

      return sidesOf(file);
    };

    expect(sides(gray, { ColorSpace: inkOf(1, 0, 0) })).toEqual([
      [255, 255, 255],
      [255, 0, 0],
    ]);
    // Black ink is not as dark as a screen, but JPEG files are what others do with it
    expect([black.type, sidesOf(black).map(([value]) => value > 128)]).toEqual([
      "image/jpeg",
      [true, false],
    ]);
    // No light at all, and almost no color
    expect(
      sides(jpegOf([255, 128, 128], [0, 128, 128]), { ColorSpace: lab })[1].every(
        value => value < 3,
      ),
    ).toBe(true);
    // Only half as light
    expect(sides(gray, { Decode: [0, 0.5] })).toEqual([
      [0, 0, 0],
      [128, 128, 128],
    ]);
    // Without a word in the file, programs think that it has light and colors
    expect(
      sides(jpegOf([250, 20, 30], [0, 128, 200], []), {
        ...RGB,
        DecodeParms: new PdfDict({ ColorTransform: 0 }),
      }),
    ).toEqual([
      [250, 20, 30],
      [0, 128, 200],
    ]);
  });

  it("have the color profile also if a JPEG file becomes a PNG file", () => {
    const profile = makeProfile("RGB ");
    const own = [0xff, 0xe2, 0, 16 + profile.length, ...ascii("ICC_PROFILE\0"), 1, 1, ...profile];
    const ColorSpace = [
      name("ICCBased"),
      new PdfStream(new PdfDict({ N: 3 }), Uint8Array.from(profile)),
    ];
    const SMask = imageOf([1, 2, 3, 4]);
    const [plain, tagged] = [adobe(0), [...adobe(0), ...own]].map(kept =>
      jpegOf([1, 2, 3], [4, 5, 6], kept),
    );
    const profileOf = (data: Uint8Array, entries: DictEntries, options?: ImageFileOptions) =>
      readPng(fileOf(data, { ...DCT, SMask, ...entries }, options).data).profile;

    expect([...profileOf(plain, { ColorSpace })!]).toEqual(profile);
    expect([...profileOf(tagged, RGB)!]).toEqual(profile);
    expect(profileOf(tagged, RGB, { attachColorProfile: false })).toBeUndefined();
    expect(profileOf(plain, RGB)).toBeUndefined();
  });

  it("tell it of an opacity as well", () => {
    const opacityOf = (entries: DictEntries) =>
      fileOf(
        JPEG,
        { ...RGB, ...DCT, SMask: imageOf([...JPEG], { ...DCT, ...entries }) },
        { keepOriginal: true },
      ).opacity;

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

  // Everything that can be seen was transparent, and the other way round
  it("have the opacity also of a mask that is no stencil", () => {
    const mask = (entries: DictEntries) =>
      imageOf([0b01000000, 0b10000000], { BitsPerComponent: 1, ...entries });

    expect(pngOf([1, 2, 3, 4], { Mask: mask({}) }).rows).toEqual([
      [1, 0, 2, 255],
      [3, 255, 4, 0],
    ]);
    // Without colors, it can only be a stencil that does not say so
    expect(pngOf([1, 2, 3, 4], { Mask: mask({ ColorSpace: undefined }) }).rows).toEqual([
      [1, 255, 2, 0],
      [3, 0, 4, 255],
    ]);
  });

  it("have two files if one of them would have too many pixels", () => {
    // A picture of 2 by 2 pixels with a mask for all of a large plan
    const Mask = imageOf(
      // Some of it cannot be seen
      Array.from({ length: 1250 * 7000 }, (_, i) => i & 1),
      {
        Width: 10_000,
        Height: 7000,
        BitsPerComponent: 1,
        ImageMask: true,
      },
    );
    const { file, told } = toldOf([1, 2, 3, 4], { Mask });

    expect(readPngFile(file!.data).width).toBe(2);
    expect(file!.opacity?.type).toBe("image/png");
    expect(told).toHaveLength(1);
    expect(told[0][0]).toMatch(/10000 × 7000.*`maxPixels`.*\n.*second file/);
    expect(told[0][1]).toBe(true);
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

  // It was a second file, which most programs know nothing about
  it("have the opacity in them also if the document has a JPEG file", () => {
    const photo = jpegOf([250, 20, 30], [0, 128, 200]);
    const half = { Width: 2, Height: 1 };
    const sides = (data: Iterable<number>, entries: DictEntries) => {
      const file = fileOf(data, entries);

      expect([file.type, file.opacity]).toEqual(["image/png", undefined]);

      return sidesOf(file);
    };

    expect(sides(photo, { ...RGB, ...DCT, SMask: imageOf([255, 51], half) })).toEqual([
      [250, 20, 30, 255],
      [0, 128, 200, 51],
    ]);
    // The other way round, and with a stencil
    expect(
      sides(photo, {
        ...{ ...RGB, ...DCT, Decode: [1, 0, 1, 0, 1, 0] },
        Mask: imageOf([0b01000000], { ...half, BitsPerComponent: 1, ImageMask: true }),
      }),
    ).toEqual([
      [5, 235, 225, 255],
      [255, 127, 55, 0],
    ]);
    // A color that means nothing
    expect(sides(photo, { ...RGB, ...DCT, Mask: [0, 9, 0, 255, 0, 255] })).toEqual([
      [250, 20, 30, 255],
      [0, 128, 200, 0],
    ]);
    // And if the opacity is a JPEG file
    expect(sides([7, 9], { ...half, SMask: imageOf([...jpegOf([40], [200])], DCT) })).toEqual([
      [7, 40],
      [9, 200],
    ]);
  });

  it("stay JPEG files if there is no opacity, or it hides nothing", () => {
    const photo = jpegOf([250, 20, 30], [0, 128, 200]);
    const image = { ...RGB, ...DCT };
    const file: ImageFile = { data: photo, type: "image/jpeg", extension: "jpg" };

    expect(fileOf(photo, { ...image, SMask: imageOf([255, 255, 255, 255]) })).toEqual(file);
    expect(fileOf(photo, { ...image, Mask: [9, 9, 9, 9, 9, 9] })).toEqual(file);

    const { told, ...lost } = toldOf(photo, {
      ...image,
      SMask: imageOf([1], { Filter: name("NextDecode") }),
    });

    expect(lost.file).toEqual(file);
    expect(told).toHaveLength(1);
    expect(told[0][0]).toMatch(/NextDecode cannot.*\n.*transparent/);
  });

  it("are the files of the document with `keepOriginal`", () => {
    const photo = jpegOf([250, 20, 30], [0, 128, 200]);
    const mask = jpegOf([40], [200]);
    const kept = (entries: DictEntries) =>
      fileOf(photo, { ...RGB, ...DCT, ...entries }, { keepOriginal: true });
    const profile = new PdfStream(new PdfDict({ N: 3 }), Uint8Array.from(makeProfile("RGB ")));
    const file: ImageFile = { data: photo, type: "image/jpeg", extension: "jpg" };

    expect(kept({ ColorSpace: [name("ICCBased"), profile] })).toEqual(file);
    expect(kept({ Decode: [1, 0, 1, 0, 1, 0] })).toEqual({ ...file, isInverted: true });
    expect(kept({ SMask: imageOf([...mask], DCT) })).toEqual({
      ...file,
      opacity: { ...file, data: mask },
    });
    expect(readPngFile(kept({ SMask: imageOf([1, 2, 3, 4]) }).opacity!.data).rows).toEqual([
      [1, 2],
      [3, 4],
    ]);

    const { opacity, ...rest } = kept({ Mask: [0, 9, 0, 255, 0, 255] });

    expect(rest).toEqual(file);
    expect(sidesOf(opacity!)).toEqual([[255], [0]]);
  });

  it("stay as they are if a JPEG file cannot be read, or has no picture", () => {
    // Only a few programs know this kind
    const rare = jpegOf([250, 20, 30], [0, 128, 200]).map((byte, i, all) =>
      byte === 0xc0 && all[i - 1] === 0xff ? 0xc9 : byte,
    );
    const SMask = imageOf([1, 2, 3, 4]);
    const Decode = [1, 0, 1, 0, 1, 0];
    const twoFiles = toldOf(rare, { ...RGB, ...DCT, SMask });
    const negative = toldOf(rare, { ...RGB, ...DCT, Decode });

    expect([twoFiles.file?.type, twoFiles.file?.opacity?.type]).toEqual([
      "image/jpeg",
      "image/png",
    ]);
    expect(twoFiles.told).toHaveLength(1);
    expect(twoFiles.told[0][0]).toMatch(/rare kind.*\n.*stays as it is.*JPEG file/);
    expect([negative.file?.data, negative.file?.isInverted]).toEqual([rare, true]);
    expect(negative.told).toEqual(twoFiles.told);
    expect(toldOf(JPEG, { ...RGB, ...DCT, SMask }).told[0][0]).toMatch(
      /damaged JPEG file\n.*stays/,
    );
    // Nobody has to read this one
    expect(toldOf(rare, { ...RGB, ...DCT }).told).toEqual([]);
  });

  it("have the rest of a JPEG file that ends too early, with a warning", () => {
    const photo = jpegOf([250, 20, 30], [0, 128, 200]);
    const cut = photo.slice(0, -4);
    const { file, told } = toldOf(cut, { ...RGB, ...DCT, SMask: imageOf([255, 0, 255, 0]) });

    expect(sidesOf(file!)[0]).toEqual([250, 20, 30, 255]);
    expect(told).toEqual([
      ["A picture of the PDF file ends too early\nThe file has the rest of the picture", true],
    ]);
    expect(toldOf(cut, { ...RGB, ...DCT, Decode: [1, 0, 1, 0, 1, 0] }).told).toEqual(told);
  });

  it("respect `maxPixels` if the pixels of a JPEG file are needed", () => {
    const photo = jpegOf([250, 20, 30], [0, 128, 200]);
    const image = { ...RGB, ...DCT };
    const { file, told } = toldOf(
      photo,
      { ...image, SMask: imageOf([1, 2, 3, 4]) },
      { maxPixels: 99 },
    );

    expect([file?.data, file?.opacity?.type]).toEqual([photo, "image/png"]);
    expect(told).toHaveLength(1);
    expect(told[0][0]).toMatch(/16 × 8.*`maxPixels`.*\n.*stays/);
    expect(toldOf(photo, image, { maxPixels: 99 })).toEqual({
      file: { data: photo, type: "image/jpeg", extension: "jpg" },
      told: [],
    });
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

  it("have white rows where those of fax pictures are missing, with a warning", () => {
    const told: string[] = [];
    // Two white and three black pixels, and then nothing changes. There is no second row
    const image = imageOf([0b00101111, 0b01000000], {
      Filter: name("CCITTFaxDecode"),
      DecodeParms: new PdfDict({ K: -1, Columns: 8 }),
      Width: 8,
    });
    const file = imageFile(image, undefined, (error, outcome, isWarning) =>
      told.push(`${isWarning} ${error.message}${outcome}`),
    );

    expect(readPngFile(file!.data).rows).toEqual([[0b11000111], [0xff]]);
    expect(told).toEqual([
      "true Rows of a fax picture are damaged or missing\nThe file has the rest of the picture",
    ]);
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

  it("have as many pixels as the caller allows", () => {
    const told: string[] = [];
    const read = (maxPixels: number, entries?: DictEntries, data = [1, 2, 3, 4]) => {
      told.length = 0;

      return imageFile(
        imageOf(data, entries),
        undefined,
        (error, outcome) => told.push(`${error.code}: ${error.message}${outcome}`),
        undefined,
        { maxPixels },
      );
    };

    expect(read(4)?.type).toBe("image/png");
    expect(told).toEqual([]);
    expect(read(3)).toBeUndefined();
    expect(told[0]).toContain(
      "too-large: A picture has 2 × 2 pixels. A larger `maxPixels` allows it\nThere is no file",
    );
    // As many bytes as usual are too few for this one, so now it is the data that is not enough
    expect(read(Infinity, { Width: 30_000, Height: 30_000 })).toBeUndefined();
    expect(told[0]).toContain("invalid-file: ");
    // Nobody has to read these
    expect(read(1, DCT, [...JPEG])?.type).toBe("image/jpeg");

    for (const wrong of [0, -1, Number.NaN]) {
      expect(read(wrong)?.type).toBe("image/png");
      expect(told).toEqual([
        `invalid-use: \`maxPixels\` cannot be ${wrong}\nPictures can be as large as usual`,
      ]);
    }
  });

  it("are PNG files for scans with JBIG2, also if they share a part with others", () => {
    const rows = ["#.......#", ".#######."];
    const pixels = new ArithmeticEncoder();
    const changes = new ArithmeticEncoder();
    const head = [...jbig2.region(9, 2), 2];

    encodeGeneric(pixels, new Map(), rows, { template: 1, neighbors: [[3, -1]] });
    // The same as in the shared part
    encodeRefinement(changes, new Map(), rows, rows, [0, 0], { template: 1, neighbors: [] });

    const shared = jbig2.segment(1, 36, [], head, [3, 0xff], pixels.finish());
    const scan = {
      ...{ Width: 9, Height: 2, Filter: name("JBIG2Decode") },
      // There is only black and white, whatever else the file says
      BitsPerComponent: 8,
      DecodeParms: new PdfDict({
        JBIG2Globals: new PdfStream(new PdfDict({}), Uint8Array.from(shared)),
      }),
    };
    const data = [
      ...jbig2.page(9, 2),
      ...jbig2.segment(2, 42, [1], jbig2.region(9, 2), 1, changes.finish()),
    ];
    const file = pngOf(data, scan);

    expect(file.bits).toBe(1);
    // What is behind the last pixel of a row does not matter
    expect(file.rows).toEqual([
      [0x7f, 0x7f],
      [0x80, 0xff],
    ]);
    expect(errorOf(scan, [1, 2, 3])).toBe("invalid-file");

    // The end of the shared part is missing. Before, nobody heard of it
    const told: unknown[] = [];
    const cut = {
      ...scan,
      DecodeParms: new PdfDict({
        JBIG2Globals: new PdfStream(new PdfDict({}), Uint8Array.from(shared.slice(0, -1))),
      }),
    };
    const report: ReportImage = (error, outcome, isWarning) =>
      told.push([error.message + outcome, isWarning]);
    const warning = [
      "A JBIG2 picture is damaged: it ends too early\nThe file has the rest of the picture",
      true,
    ];

    expect(imageFile(imageOf(data, cut), undefined, report)?.type).toBe("image/png");
    expect(told).toEqual([warning]);
    // The same for the opacity of others
    expect(
      imageFile(imageOf([1, 2, 3, 4], { SMask: imageOf(data, cut) }), undefined, report),
    ).toBeDefined();
    expect(told).toEqual([warning, warning]);
  });

  it("have what is left of damaged ones", () => {
    const told: Array<[message: string, isWarning: boolean | undefined]> = [];
    const file = imageFile(imageOf([1, 2, 3]), undefined, (error, outcome, isWarning) =>
      told.push([error.message + outcome, isWarning]),
    );

    expect(readPngFile(file!.data).rows).toEqual([
      [1, 2],
      [3, 0],
    ]);
    expect(told).toEqual([
      ["A picture of the PDF file ends too early\nThe file has the rest of the picture", true],
    ]);
    expect(pngOf([1, 2, 3, 4, 5, 6]).rows[1]).toEqual([3, 4]);
    expect(errorOf({}, [])).toBe("invalid-file");
    expect(errorOf({ Width: 0 })).toBe("invalid-file");
    expect(errorOf({ Width: 1.5 })).toBe("invalid-file");
    expect(errorOf({ BitsPerComponent: 7 })).toBe("invalid-file");
    expect(errorOf({ ColorSpace: name("Unknown") })).toBe("invalid-file");
    expect(errorOf({ Filter: name("NextDecode") })).toBe("unsupported");
  });

  it("go on without what cannot be read, if that is no reason to stop", () => {
    const scan = { Filter: name("NextDecode") };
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
    expect(all.told[0]).toMatch(/NextDecode cannot.*\n.*undefined/);
    expect(all.file).toBeUndefined();
    expect(mask.told).toHaveLength(1);
    expect(mask.told[0]).toMatch(/NextDecode cannot.*\n.*transparent/);
    expect(readPngFile(mask.file!.data).rows).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it("tell only once what is a reason to stop", () => {
    let count = 0;
    const image = imageOf([1, 2, 3, 4], { SMask: imageOf([1], { Filter: name("NextDecode") }) });

    expect(() =>
      imageFile(image, undefined, error => {
        count++;
        throw error;
      }),
    ).toThrow("NextDecode");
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

  it("have as much of the color profile as asked for", () => {
    const table = Array.from({ length: 40 }, (_, i) => i);
    const curves = { rTRC: table, gTRC: table, bTRC: table, dmdd: table };
    const profile = Uint8Array.from(makeProfile("RGB ", curves));
    const ColorSpace = [name("ICCBased"), new PdfStream(new PdfDict({ N: 3 }), profile)];
    const file = load("orders.j2k");
    const made = (options?: ImageFileOptions) =>
      imageFile(
        imageOf(file, { ...JPX, ColorSpace }),
        undefined,
        error => {
          throw error;
        },
        undefined,
        options,
      )!;
    const lengthOf = (options?: ImageFileOptions) => readPng(made(options).data).profile?.length;

    expect(pixel(readPngFile(made().data), 3)).toEqual(parts.slice(0, 3));
    expect(lengthOf()).toBe(profile.length);
    expect(lengthOf({ attachColorProfile: "compact" })).toBe(128 + 4 + 3 * 12 + 40);
    expect(lengthOf({ attachColorProfile: false })).toBeUndefined();
    // Nothing is written into the file of the document
    expect([...made({ attachColorProfile: "compact", keepOriginal: true }).data]).toEqual(file);
  });

  it("have the rest if a part is missing, with a warning", () => {
    const file = load("orders.j2k").slice(0, 1250);
    const told: unknown[] = [];
    const made = (entries: DictEntries, data = file, options?: ImageFileOptions) => {
      told.length = 0;

      return imageFile(
        imageOf(data, entries),
        undefined,
        (error, outcome, isWarning) => told.push([error.message + outcome, isWarning]),
        undefined,
        options,
      );
    };
    const warning = [
      "A JPEG 2000 image is damaged: it ends too early\nThe file has the rest of the picture",
      true,
    ];

    expect(made(JPX)?.type).toBe("image/png");
    expect(told).toEqual([warning]);
    // Also as a stencil, and as the opacity of others
    expect(made({ ...JPX, ImageMask: true })?.type).toBe("image/png");
    expect(told).toEqual([warning]);
    expect(made({ SMask: imageOf(file, JPX) }, [1, 2, 3, 4])?.type).toBe("image/png");
    expect(told).toEqual([warning]);
    // Nobody has read this one
    expect(made(JPX, file, { keepOriginal: true })?.type).toBe("image/jp2");
    expect(told).toEqual([]);
  });

  describe("with `keepOriginal`", () => {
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
        options ?? { keepOriginal: true },
      )!;
    const file = load("bypass.j2k");
    const SMask = imageOf(file, JPX);

    it("are as they are in the document, also if Kradat cannot read them", () => {
      expect(kept(file, JPX)).toEqual(stored(file));
      expect(kept([9], JPX)).toEqual(stored([9]));
      expect(kept(file, JPX, { keepOriginal: false }).type).toBe("image/png");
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
      expect(kept(jpegOf([1], [2]), { ...DCT, SMask }, {}).opacity).toBeUndefined();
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
