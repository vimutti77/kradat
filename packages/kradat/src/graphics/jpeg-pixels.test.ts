import { bytesOf, fromBase64, JPEG_PICTURES, makeJpeg } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { PdfError } from "../syntax/errors";
import { isLightAndColor } from "./jpeg";
import { type Component, writeBlocks } from "./jpeg-blocks";
import { decodeJpeg, negativeJpeg } from "./jpeg-pixels";

/** The red, green and blue of some pixels of the pictures, as FFmpeg 8.1 reads them */
const COLORS: Record<string, Array<[x: number, y: number, ...rgb: number[]]>> = {
  444: [
    [0, 0, 128, 224, 56],
    [10, 5, 213, 63, 111],
    [20, 3, 60, 40, 165],
    [31, 15, 116, 192, 208],
    [5, 12, 209, 43, 83],
    [16, 8, 127, 55, 137],
  ],
  // The colors have half as many samples as the light, in each direction
  420: [
    [0, 0, 131, 222, 56],
    [10, 5, 207, 66, 111],
    [20, 3, 60, 42, 152],
    [31, 15, 94, 205, 198],
    [5, 12, 197, 50, 78],
    [16, 8, 120, 57, 144],
  ],
};

const pictures = Object.entries(JPEG_PICTURES).map(
  ([name, [whole]]) => [name, fromBase64(whole)] as const,
);

/** A picture of 8 by 8 pixels in one color */
const flatJpeg = (...color: number[]): Uint8Array =>
  writeBlocks({
    frame: {
      ...{ width: 8, height: 8, isProgressive: false, maxAcross: 1, maxDown: 1 },
      components: color.map((value, i): Component => ({
        ...{ id: i + 1, across: 1, down: 1, table: 0, wide: 1, high: 1, stride: 1 },
        numbers: Int16Array.from({ length: 64 }, (_, at) => (at === 0 ? (value - 128) * 8 : 0)),
      })),
    },
    tables: [new Uint16Array(64).fill(1)],
    kept: [],
  });

describe("Pixels of JPEG files", () => {
  for (const [name, file] of pictures) {
    it(`are the same as in other programs (${name})`, () => {
      const { data, isWhole } = decodeJpeg(file, true);

      expect(data).toHaveLength(32 * 16 * 3);
      expect(isWhole).toBe(true);

      for (const [x, y, ...color] of COLORS[name.slice(-3)]) {
        const at = (y * 32 + x) * 3;

        expect([...data.subarray(at, at + 3)]).toEqual(color);
      }
    });

    it(`tell if a part is missing (${name})`, () => {
      // Files that become sharper bit by bit can also end between two of these parts
      for (const share of [0.9, 0.97]) {
        const { data, isWhole } = decodeJpeg(file.slice(0, Math.floor(file.length * share)), true);

        expect([data.length, isWhole]).toEqual([32 * 16 * 3, false]);
      }

      // Nothing of the picture is in the marker at the end
      expect(decodeJpeg(file.slice(0, -2), true).isWhole).toBe(true);
    });
  }

  it("can be gray, red, green and blue, or inks", () => {
    const pixel = (isLight: boolean, ...color: number[]) => [
      ...decodeJpeg(flatJpeg(...color), isLight).data.subarray(0, color.length),
    ];

    expect(pixel(false, 200)).toEqual([200]);
    expect(pixel(false, 10, 20, 30)).toEqual([10, 20, 30]);
    expect(pixel(false, 10, 20, 30, 40)).toEqual([10, 20, 30, 40]);
    // Red, which ITU-T T.871 stores like that
    expect(pixel(true, 76, 85, 255)).toEqual([254, 0, 0]);
    // The inks are what is left of that, and black stays as it is
    expect(pixel(true, 76, 85, 255, 40)).toEqual([1, 255, 255, 40]);
  });

  it("are not there without a picture", () => {
    const header = makeJpeg({ width: 2, height: 2, components: 3 });

    expect(() => decodeJpeg(header, true)).toThrow(PdfError);
    expect(() => decodeJpeg(Uint8Array.of(1, 2, 3), true)).toThrow(PdfError);
  });
});

describe("Negatives of JPEG files", () => {
  for (const [name, file] of pictures) {
    it(`have each color the other way round (${name})`, () => {
      const { data } = decodeJpeg(file, true);
      const negative = negativeJpeg(file);
      const inverted = decodeJpeg(negative.data, true).data;

      expect(negative.isWhole).toBe(true);
      expect(data.every((value, i) => Math.abs(255 - value - inverted[i]) <= 1)).toBe(true);
    });
  }

  it("keep what tells about the picture", () => {
    const [, file] = pictures[0];
    const note = [0xff, 0xe1, 0, 8, ...bytesOf("Exif\0\0")];
    const noted = Uint8Array.from([...file.slice(0, 2), ...note, ...file.slice(2)]);

    expect([...negativeJpeg(noted).data.subarray(2, 12)]).toEqual(note);
  });
});

describe("Whether JPEG files have light and colors", () => {
  const file = (components: number, transform?: number) =>
    makeJpeg({
      ...{ width: 2, height: 2, components },
      segments:
        transform === undefined
          ? []
          : [[0xee, [...bytesOf("Adobe"), 0, 100, 0, 0, 0, 0, transform]]],
    });

  it("is what the file says, then the document, and then what is usual", () => {
    expect([1, 3, 4].map(count => isLightAndColor(file(count)))).toEqual([false, true, false]);
    expect([1, 3, 4].map(count => isLightAndColor(file(count), 1))).toEqual([false, true, true]);
    expect([1, 3, 4].map(count => isLightAndColor(file(count), 0))).toEqual([false, false, false]);
    expect([0, 1, 2].map(transform => isLightAndColor(file(4, transform), 1))).toEqual([
      false,
      true,
      true,
    ]);
    expect(isLightAndColor(file(3, 0), 1)).toBe(false);
  });

  it("can be in the names of the components", () => {
    const named = file(3);

    // The first one is 10 bytes behind the marker
    ["R", "G", "B"].forEach((letter, i) => {
      named[2 + 10 + i * 3] = letter.charCodeAt(0);
    });

    expect(isLightAndColor(named)).toBe(false);
  });
});
