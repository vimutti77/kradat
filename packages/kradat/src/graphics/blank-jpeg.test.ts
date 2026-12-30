import { bytesOf, fromBase64, JPEG_PICTURES } from "@kradat/test-utils";
import { describe, expect, it } from "bun:test";

import { PdfError } from "../syntax/errors";
import { blankJpeg } from "./blank-jpeg";

/** One color everywhere, and with a gray part that is half as wide as a block */
const FLAT =
  "/9j/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBk" +
  "eFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2Nj" +
  "Y2NjY2NjY2P/wAARCAAQACADAREAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAA" +
  "AAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKQA" +
  "AAAAAAH/2Q==";
const FLAT_CUT =
  "/9j/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBk" +
  "eFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2Nj" +
  "Y2NjY2NjY2P/wAARCAAQACADAREAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAYEAEAAwEAAAAAAAAA" +
  "AAAAAAAABUOCwf/EABQBAQAAAAAAAAAAAAAAAAAAAAD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEA" +
  "PwClD3Z6CkAAAAAAD//Z";

const nothing = () => [];
const rightHalf = () => [[0.5, 1]] as const;
const cut = (file: string, rows: Parameters<typeof blankJpeg>[1]) => [
  ...blankJpeg(fromBase64(file), rows),
];

describe("Blank parts of JPEG files", () => {
  for (const [name, [whole, gray]] of Object.entries(JPEG_PICTURES)) {
    it(`takes a part out, and leaves the rest as it is (${name})`, () => {
      expect(cut(whole, rightHalf)).toEqual(cut(gray, nothing));
      expect(cut(whole, nothing)).not.toEqual(cut(gray, nothing));
    });
  }

  it("reads files that become sharper bit by bit like all others", () => {
    expect(cut(JPEG_PICTURES.progressive420[0], nothing)).toEqual(
      cut(JPEG_PICTURES.baseline420[0], nothing),
    );
    expect(cut(JPEG_PICTURES.progressive444[0], nothing)).toEqual(
      cut(JPEG_PICTURES.baseline444[0], nothing),
    );
  });

  it("takes parts of blocks out", () => {
    // The upper left block, up to its middle
    expect(cut(FLAT, top => (top < 0.5 ? [[0, 4 / 32]] : []))).toEqual(cut(FLAT_CUT, nothing));
  });

  it("writes files that it can read again", () => {
    const [whole] = JPEG_PICTURES.progressive420;
    const once = blankJpeg(fromBase64(whole), rightHalf);

    expect([...blankJpeg(once, rightHalf)]).toEqual([...once]);
  });

  it("leaves out what can have the picture once more, or tells about it", () => {
    const [whole] = JPEG_PICTURES.baseline444;
    const text = "Exif\0\0Secret";
    const [start, rest] = [fromBase64(whole).slice(0, 2), fromBase64(whole).slice(2)];
    const segment = (marker: number) => [...[0xff, marker, 0, text.length + 2], ...bytesOf(text)];
    const file = Uint8Array.from([...start, ...segment(0xe1), ...segment(0xfe), ...rest]);

    expect([...blankJpeg(file, nothing)]).toEqual(cut(whole, nothing));
  });

  it("does not read what is not a picture", () => {
    expect(() => blankJpeg(Uint8Array.from([1, 2, 3]), rightHalf)).toThrow(PdfError);
    expect(() => blankJpeg(fromBase64(FLAT).slice(0, 60), rightHalf)).toThrow(PdfError);
  });
});
