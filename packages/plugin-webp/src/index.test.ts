import { bytesOf, noise, readPngFile } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";
import {
  addPage,
  createPdf,
  type DecodedImage,
  drawImage,
  extractImages,
  loadPdf,
  type PageImage,
  type PdfPlugin,
  saveImage,
  savePdf,
} from "kradat";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { LOSSLESS, LOSSY } from "../fixtures/files";
import { opacityAt, PICTURES, pixelsOf } from "../fixtures/picture";
import { webp, type WebpOptions } from "./index";

// `bun run test:node` moves the tests to another folder
const load = (name: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(readFileSync(join(process.cwd(), "packages/plugin-webp/fixtures", name)));

const plugin = await webp();
const exact = await webp({ lossless: true });

const decode = (file: Uint8Array, by: PdfPlugin = plugin): DecodedImage =>
  by.imageDecoder!.decode(file);

const u32 = (value: number): number[] => [0, 8, 16, 24].map(shift => (value >> shift) & 255);
const u24 = (value: number): number[] => u32(value).slice(0, 3);

type Chunk = [name: string, data: Iterable<number>];

const chunksOf = (chunks: readonly Chunk[]): number[] =>
  chunks.flatMap(([name, data]) => {
    const bytes = [...data];

    return [...bytesOf(name), ...u32(bytes.length), ...bytes, ...(bytes.length % 2 ? [0] : [])];
  });

/** A WebP file with these chunks */
function riff(...chunks: Chunk[]): Uint8Array<ArrayBuffer> {
  const bytes = [...bytesOf("WEBP"), ...chunksOf(chunks)];

  return Uint8Array.from([...bytesOf("RIFF"), ...u32(bytes.length), ...bytes]);
}

/** The header that files have if there is more in them than a picture */
const extended = (width: number, height: number): Chunk => [
  "VP8X",
  [0, 0, 0, 0, ...u24(width - 1), ...u24(height - 1)],
];

/** The data of a chunk in one of our files */
function chunkOf(file: Uint8Array, name: string): Uint8Array {
  const view = new DataView(file.buffer, file.byteOffset);

  for (let at = 12; at < file.length;) {
    const size = view.getUint32(at + 4, true);

    if (String.fromCharCode(...file.subarray(at, at + 4)) === name) {
      return file.subarray(at + 8, at + 8 + size);
    }

    at += 8 + size + (size & 1);
  }

  throw new Error(`There is no ${name}`);
}

/** How much the values differ at most */
function differenceOf(one: ArrayLike<number> | undefined, other: ArrayLike<number>): number {
  let most = one?.length === other.length ? 0 : Infinity;

  for (let i = 0; i < other.length; i++) {
    most = Math.max(most, Math.abs((one?.[i] ?? Infinity) - other[i]));
  }

  return most;
}

/** An image that was drawn, as it is in the document */
async function drawnBy(file: Uint8Array, options?: WebpOptions) {
  const pdf = createPdf({ plugins: [await webp(options)] });

  drawImage(addPage(pdf), { image: file, x: 0, y: 0 });

  return extractImages(loadPdf(savePdf(pdf)).pages[0])[0];
}

/** Its pixels, as long as it is no JPEG file that can stay as it is */
const pixelsIn = (image: PageImage) => readPngFile(saveImage(image)!.data);

describe("lossless images", () => {
  for (const [name, [picture]] of Object.entries(LOSSLESS)) {
    it(`have all pixels: ${name}`, () => {
      const { width, height } = PICTURES[picture];
      const image = decode(load(name));

      expect(image).toMatchObject({ width, height });
      expect(differenceOf(image.rgba, pixelsOf(PICTURES[picture]))).toBe(0);
    });
  }
});

describe("lossy images", () => {
  for (const [name, [picture]] of Object.entries(LOSSY)) {
    it(`have the pixels that the decoder of Google gives: ${name}`, () => {
      const { width, height } = PICTURES[picture];
      const image = decode(load(name), exact);

      expect(image).toMatchObject({ width, height });
      // It rounds colors between two pixels in another way
      expect(differenceOf(image.rgba, decode(load(`right/${name}`)).rgba!)).toBeLessThan(3);
    });
  }
});

describe("photos in a document", () => {
  const file = load("lossy.webp");
  const { width, height } = PICTURES.scene;

  it("are JPEG files with the quality that the options say", async () => {
    const sizes: number[] = [];
    const steps: number[] = [];

    for (const quality of [1, 50, 80, 100]) {
      const { jpeg } = decode(file, await webp({ quality }));

      expect([...jpeg!.subarray(0, 4), ...jpeg!.subarray(-2)]).toEqual([
        ...[0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9],
      ]);
      sizes.push(jpeg!.length);
      // The first number of the first table, which is 16 for quality 50
      steps.push(jpeg![25]);
    }

    expect(sizes).toEqual(sizes.toSorted((a, b) => a - b));
    expect(steps).toEqual([255, 16, 6, 1]);
    expect(decode(file).jpeg).toEqual(decode(file, await webp({ quality: 80 })).jpeg);
  });

  it("are in the document as they are", async () => {
    const image = await drawnBy(file);

    expect(image).toMatchObject({ width, height });
    expect(saveImage(image, { keepOriginal: true })).toMatchObject({
      type: "image/jpeg",
      data: decode(file).jpeg,
    });
  });

  it("look like the WebP image, and keep all of its transparency", async () => {
    const transparent = load("lossy-opacity.webp");
    const right = decode(transparent, exact).rgba!;
    const wrong: number[] = [];

    for (const options of [{ quality: 100 }, {}]) {
      const png = pixelsIn(await drawnBy(transparent, options));
      const pixels = png.rows.flat();
      let sum = 0;

      expect(png).toMatchObject({ width, height, type: 6 });

      for (let i = 0; i < pixels.length; i++) {
        if (i % 4 === 3) {
          const pixel = i >> 2;

          expect(pixels[i]).toBe(opacityAt(pixel % width, Math.floor(pixel / width)));
        } else {
          sum += Math.abs(pixels[i] - right[i]);
        }
      }

      wrong.push(sum / (width * height * 3));
    }

    expect(wrong[0]).toBeLessThan(2);
    expect(wrong[1]).toBeLessThan(8);
  });

  it("keep all pixels if the options say so", async () => {
    const image = await drawnBy(file, { lossless: true });
    const right = decode(file, exact).rgba!;

    expect(saveImage(image, { keepOriginal: true })?.type).toBe("image/png");
    expect(pixelsIn(image).rows.flat()).toEqual([...right].filter((_, i) => i % 4 < 3));
  });

  it("have no transparency if everything can be seen", async () => {
    const opacity = [0, ...new Array<number>(width * height).fill(255)];
    const visible = riff(
      extended(width, height),
      ["ALPH", opacity],
      ["VP8 ", chunkOf(file, "VP8 ")],
    );
    const image = decode(visible);
    const maskOf = async (webpFile: Uint8Array) =>
      saveImage(await drawnBy(webpFile), { keepOriginal: true })?.mask;

    expect(image.jpeg && image.alpha).toHaveLength(width * height);
    expect(await maskOf(visible)).toBeUndefined();
    expect(await maskOf(load("lossy-opacity.webp"))).toBeDefined();
  });
});

describe("transparency of photos", () => {
  const { width, height } = PICTURES.scene;
  const values = Array.from({ length: width * height }, (_, i) =>
    opacityAt(i % width, Math.floor(i / width)),
  );
  const at = (x: number, y: number) => values[y * width + x];
  const guesses: Array<(x: number, y: number) => number> = [
    () => 0,
    (x, y) => (x > 0 ? at(x - 1, y) : y > 0 ? at(x, y - 1) : 0),
    (x, y) => (y > 0 ? at(x, y - 1) : x > 0 ? at(x - 1, y) : 0),
    (x, y) =>
      x > 0 && y > 0
        ? Math.max(0, Math.min(255, at(x - 1, y) + at(x, y - 1) - at(x - 1, y - 1)))
        : x > 0
          ? at(x - 1, y)
          : y > 0
            ? at(x, y - 1)
            : 0,
  ];

  for (const [filter, guess] of guesses.entries()) {
    it(`is right with the filter ${filter}`, () => {
      const data = values.map(
        (value, i) => (value - guess(i % width, Math.floor(i / width))) & 255,
      );
      const image = decode(
        riff(
          extended(width, height),
          ["ALPH", [filter << 2, ...data]],
          ["VP8 ", chunkOf(load("lossy.webp"), "VP8 ")],
        ),
      );

      expect([...(image.jpeg ? (image.alpha ?? []) : [])]).toEqual(values);
    });
  }
});

describe("what files say about an image", () => {
  const lossless = chunkOf(load("lossless.webp"), "VP8L");
  const { width, height } = PICTURES.scene;
  const exif = (order: "II" | "MM", orientation: number): number[] => {
    const little = [
      ...[0x49, 0x49, 42, 0, 8, 0, 0, 0, 2, 0],
      // Another entry comes first
      ...[0x0f, 0x01, 2, 0, 1, 0, 0, 0, 0, 0, 0, 0],
      ...[0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0],
      ...[0, 0, 0, 0],
    ];
    const big = [
      ...[0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 2],
      ...[0x01, 0x0f, 0, 2, 0, 0, 0, 1, 0, 0, 0, 0],
      ...[0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0],
      ...[0, 0, 0, 0],
    ];

    return order === "II" ? little : big;
  };
  const orientationOf = (data: number[]) =>
    decode(riff(extended(width, height), ["VP8L", lossless], ["EXIF", data])).orientation;

  it("is how to turn it", async () => {
    expect(orientationOf(exif("II", 6))).toBe(6);
    expect(orientationOf(exif("MM", 8))).toBe(8);
    expect(orientationOf([...bytesOf("Exif\0\0"), ...exif("MM", 3)])).toBe(3);

    const file = riff(extended(width, height), ["VP8L", lossless], ["EXIF", exif("II", 6)]);
    const pdf = createPdf({ plugins: [plugin] });

    // A quarter turn, so what was its width is its height
    expect(drawImage(addPage(pdf), { image: file, x: 0, y: 0 })).toMatchObject({
      width: height,
      height: width,
    });
  });

  it("does not matter if it is damaged", () => {
    for (const data of [[], [1, 2, 3], exif("II", 9), exif("II", 6).slice(0, 25), noise(60)]) {
      expect(orientationOf([...data])).toBeUndefined();
    }
  });

  it("is its color profile", () => {
    const profile = noise(301);
    const file = (name: string, data: Uint8Array) =>
      riff(extended(width, height), ["ICCP", profile], [name, data]);

    expect(decode(file("VP8L", lossless)).colorProfile).toEqual(profile);
    expect(decode(file("VP8 ", chunkOf(load("lossy.webp"), "VP8 "))).colorProfile).toEqual(profile);
    expect(decode(load("lossy.webp")).colorProfile).toBeUndefined();
  });
});

describe("animations", () => {
  const { width, height } = PICTURES.scene;
  const right = pixelsOf(PICTURES.scene);
  /** An image of an animation. Its place is always even */
  const frame = (x: number, y: number, ...chunks: Chunk[]): Chunk => [
    "ANMF",
    [...[x / 2, y / 2, width - 1, height - 1, 100].flatMap(u24), 0, ...chunksOf(chunks)],
  ];
  const animation = (canvasWidth: number, canvasHeight: number, ...frames: Chunk[]) =>
    riff(extended(canvasWidth, canvasHeight), ["ANIM", [0, 0, 0, 0, 0, 0]], ...frames);
  const first: Chunk = ["VP8L", chunkOf(load("lossless.webp"), "VP8L")];
  const second: Chunk = ["VP8L", chunkOf(load("lossless-opacity.webp"), "VP8L")];
  const photo: Chunk = ["VP8 ", chunkOf(load("lossy.webp"), "VP8 ")];

  it("show their first image", () => {
    const image = decode(animation(width, height, frame(0, 0, first), frame(0, 0, second)));

    expect(image).toMatchObject({ width, height });
    expect(differenceOf(image.rgba, right)).toBe(0);
    expect(decode(animation(width, height, frame(0, 0, photo))).jpeg).toEqual(
      decode(load("lossy.webp")).jpeg,
    );
  });

  it("have it at its place if it is only a part of them", () => {
    for (const [chunk, pixels] of [
      [first, right],
      [photo, decode(load("lossy.webp"), exact).rgba!],
    ] as const) {
      // The last columns and rows are outside
      const [canvasWidth, canvasHeight, x, y] = [50, 40, 10, 6];
      const image = decode(animation(canvasWidth, canvasHeight, frame(x, y, chunk)));
      const expected = Array.from({ length: canvasWidth * canvasHeight }, (_, i) => {
        const [column, row] = [(i % canvasWidth) - x, Math.floor(i / canvasWidth) - y];
        const from = (row * width + column) * 4;

        return column < 0 || row < 0 ? [0, 0, 0, 0] : [...pixels.subarray(from, from + 4)];
      });

      expect(image).toMatchObject({ width: canvasWidth, height: canvasHeight });
      expect(differenceOf(image.rgba, expected.flat())).toBe(0);
    }
  });
});

describe("damaged files", () => {
  const { width, height } = PICTURES.scene;
  /** How many rows are right before the first wrong one */
  const rightRows = (image: DecodedImage, right: Uint8Array): number => {
    const wrong = image.rgba!.findIndex((value, i) => value !== right[i]);

    return Math.floor((wrong < 0 ? right.length : wrong) / (width * 4));
  };

  it("show what there is if their end is missing", () => {
    const lossless = load("lossless.webp");
    const part = decode(lossless.subarray(0, lossless.length * 0.8));
    const rows = rightRows(part, pixelsOf(PICTURES.scene));

    expect(rows).toBeGreaterThan(height * 0.4);
    expect(rows).toBeLessThan(height);
    // Nothing can be seen of the others
    expect(new Set(part.rgba!.subarray((rows + 1) * width * 4))).toEqual(new Set([0]));

    const lossy = load("lossy.webp");
    const photo = decode(lossy.subarray(0, lossy.length * 0.8), exact);

    // The filter also changes the last rows before the first block that is wrong
    expect(rightRows(photo, decode(lossy, exact).rgba!)).toBeGreaterThan(11);
    expect(photo).toMatchObject({ width, height });
  });

  it("are whole if only their last bits are missing", () => {
    // The last row was left out, and transparency without its last bits was an error, although
    // browsers show both
    for (const [name, picture] of [
      ["lossless-large", PICTURES.large],
      ["colors-200", PICTURES.colors200],
    ] as const) {
      const cut = riff(["VP8L", chunkOf(load(`${name}.webp`), "VP8L").slice(0, -1)]);
      const rgba = decode(cut).rgba!;

      // The last pixel can have another color, because that is what the bits were for
      expect(differenceOf(rgba.subarray(0, -4), pixelsOf(picture).subarray(0, -4))).toBe(0);
      expect(rgba.at(-1)).toBe(255);
    }

    const file = load("lossy-opacity.webp");
    const opacity = chunkOf(file, "ALPH");
    const withOpacity = (data: Uint8Array) =>
      decode(riff(extended(width, height), ["ALPH", data], ["VP8 ", chunkOf(file, "VP8 ")]), exact);

    expect(withOpacity(opacity.slice(0, -1)).rgba).toEqual(decode(file, exact).rgba);
    expect(() => withOpacity(opacity.slice(0, -20))).toThrow("is damaged");
  });

  it("are whole if the size of the image in them is wrong", () => {
    // The pixels ended where the size said, but browsers read them up to the end of the file
    for (const name of ["lossless", "lossy"]) {
      const file = load(`${name}.webp`);
      const right = decode(file, exact).rgba;

      new DataView(file.buffer, file.byteOffset).setUint32(16, 200, true);
      expect(decode(file, exact).rgba).toEqual(right);
    }
  });

  it("are an error if there is no image in them", () => {
    const errorOf = (file: Uint8Array) => () => decode(file);

    expect(errorOf(riff())).toThrow("The file contains no image");
    expect(errorOf(riff(["VP8 ", []]))).toThrow("The data of the image is damaged");
    expect(errorOf(riff(["VP8L", []]))).toThrow("The data of the image is damaged");
    expect(errorOf(load("lossless.webp").subarray(0, 40))).toThrow("is damaged");
    expect(errorOf(load("lossy.webp").subarray(0, 60))).toThrow("is damaged");

    const page = addPage(createPdf({ plugins: [plugin] }));

    expect(() => drawImage(page, { image: riff(), x: 0, y: 0 })).toThrow(
      "The plugin webp cannot read an image: The file contains no image",
    );
  });

  it("never stop the decoder", () => {
    const files = ["lossless", "lossless-large", "colors-200", "lossy-sharp", "lossy-opacity"].map(
      name => load(`${name}.webp`),
    );
    const random = noise(4 * 1000, 3);
    let read = 0;

    for (let i = 0; i < random.length; i += 4) {
      const file = files[(i / 4) % files.length].slice();
      // Most of what can go wrong is at the start
      const range = i % 8 === 0 ? Math.min(100, file.length - 20) : file.length - 20;

      file[20 + ((random[i] * 256 + random[i + 1]) % range)] = random[i + 2];

      try {
        const image = decode(file, i % 16 < 8 ? plugin : exact);

        expect(image.width * image.height).toBeGreaterThan(0);
        read++;
      } catch (error) {
        expect(error).not.toBeInstanceOf(WebAssembly.RuntimeError);
        expect(String(error)).toMatch(/is damaged|no image|not enough memory/);
      }
    }

    // Both happen
    expect(read).toBeGreaterThan(100);
    expect(read).toBeLessThan(990);
    expect(differenceOf(decode(load("lossless.webp")).rgba, pixelsOf(PICTURES.scene))).toBe(0);
  });
});

describe("webp", () => {
  it("only reads its own format", () => {
    const canDecode = (file: Uint8Array) => plugin.imageDecoder!.canDecode(file);

    expect(canDecode(load("lossy.webp"))).toBe(true);
    // Sound and video can be in such files as well
    expect(canDecode(Uint8Array.from(bytesOf("RIFF\0\0\0\0WAVEfmt ")))).toBe(false);
    expect(canDecode(new Uint8Array())).toBe(false);
  });

  it("reads small images after a very large one", () => {
    // One color without any data for its pixels: 5000 × 4000, and five codes with a single symbol
    const size = (4999 | (3999 << 14)) >>> 0;
    const codes = [
      0b000,
      0b101 | (200 << 3),
      0b101 | (10 << 3),
      0b101 | (30 << 3),
      0b101 | (255 << 3),
    ];
    let bits = 0n;
    let count = 0n;

    for (const [value, length] of [
      ...codes.map((code, i) => [code, i === 0 ? 3 : 11]),
      [0b0001, 4],
    ]) {
      bits |= BigInt(value) << count;
      count += BigInt(length);
    }

    const data = Array.from({ length: 8 }, (_, i) => Number((bits >> BigInt(i * 8)) & 255n));
    const { rgba, ...rest } = decode(riff(["VP8L", [0x2f, ...u32(size), ...data]]));

    expect(rest).toMatchObject({ width: 5000, height: 4000 });
    expect([...rgba!.subarray(0, 4), ...rgba!.subarray(-4)]).toEqual([
      ...[10, 200, 30, 255, 10, 200, 30, 255],
    ]);
    expect(differenceOf(decode(load("lossless-dot.webp")).rgba, [10, 200, 30, 255])).toBe(0);
  });

  it("says what is wrong with an option", async () => {
    const errorOf = (options: unknown) =>
      webp(options as WebpOptions).then(
        () => "none",
        (error: Error) => error.message,
      );

    for (const quality of [0, 101, 0.8, Number.NaN, "80", null]) {
      expect(await errorOf({ quality })).toContain(
        "The option quality has to be a whole number from 1 to 100, and cannot be",
      );
    }

    expect(await errorOf({ lossless: "false" })).toBe(
      'The option lossless has to be true or false, and cannot be "false"',
    );
    expect(await errorOf({ lossless: true, quality: 90 })).toContain(
      "The options lossless and quality cannot be used together",
    );
    expect(await errorOf({ lossless: false, quality: 90 })).toBe("none");
    expect(await errorOf(undefined)).toBe("none");
  });

  // `bun scripts/wasm/build.ts` was forgotten otherwise
  it("is made from the source that is there", () => {
    const folder = join(process.cwd(), "scripts/wasm/webp");
    const hash = createHash("sha256");

    for (const name of readdirSync(folder).sort()) {
      hash.update(readFileSync(join(folder, name), "utf8").replaceAll("\r\n", "\n"));
    }

    const made = readFileSync(
      join(process.cwd(), "packages/plugin-webp/src/webp.generated.ts"),
      "utf8",
    );

    expect(made).toContain(`SHA-256 of the source: ${hash.digest("hex")}`);
  });
});
