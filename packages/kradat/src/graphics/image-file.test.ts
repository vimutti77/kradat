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

import { ascii } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import { type DictEntries, PdfDict, PdfName, PdfStream, PdfString } from "../syntax/values";
import { type ImageFile, imageFile, type ImageFileOptions, type ReportImage } from "./image-file";
import { readJpeg } from "./jpeg";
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
    expect(fileOf([1, 2], { Filter: name("JPXDecode") }).type).toBe("image/jp2");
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
    const Mask = imageOf(
      Array.from({ length: 1250 * 7000 }, () => 0),
      {
        Width: 10_000,
        Height: 7000,
        BitsPerComponent: 1,
        ImageMask: true,
      },
    );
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
