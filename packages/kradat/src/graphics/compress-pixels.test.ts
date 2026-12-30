import { describe, expect, it } from "bun:test";

import { undoPngPredictor } from "../syntax/filters";
import { inflate } from "../syntax/zlib";
import { compressPixels, rowSize } from "./compress-pixels";

/** The same "random" numbers in every run */
function randomNumbers(): (below: number) => number {
  let state = 1;

  return below => {
    state = (state * 48271) % 0x7fffffff;

    return state % below;
  };
}

/** The predictor for each row, by trying all of them one after the other */
function bestPredictors(pixels: Uint8Array, size: number, pixelSize: number): number[] {
  return Array.from({ length: pixels.length / size }, (_, y) => {
    const at = (x: number, row: number): number => (x < 0 || row < 0 ? 0 : pixels[row * size + x]);
    const sums = [
      (x: number) => at(x, y),
      (x: number) => at(x, y) - at(x - pixelSize, y),
      (x: number) => at(x, y) - at(x, y - 1),
    ].map(predict =>
      Array.from({ length: size }, (_, x) => (predict(x) + 256) % 256)
        .map(byte => Math.min(byte, 256 - byte))
        .reduce((sum, distance) => sum + distance, 0),
    );

    return sums.indexOf(Math.min(...sums));
  });
}

describe("compressing pixels", () => {
  it("takes the predictor for each row that leaves the smallest numbers", () => {
    const random = randomNumbers();
    const [width, height] = [40, 30];

    for (const pixelSize of [1, 3, 6]) {
      const size = width * pixelSize;
      // Rows that are like the one above, rows whose pixels are like the one before, and dark ones
      const pixels = new Uint8Array(size * height);

      for (let i = 0; i < pixels.length; i++) {
        const kind = Math.floor(i / size) % 3;
        const near = kind === 0 ? pixels[i - size] : kind === 1 ? pixels[i - pixelSize] : 0;

        // With steps over 0, and to both sides of it
        pixels[i] = (near ?? 0) + random(kind === 2 ? 4 : 9) - 4 + (i % size < pixelSize ? 99 : 0);
      }

      const rows = inflate(compressPixels(pixels, width, height, pixelSize * 8));
      const used = Array.from({ length: height }, (_, y) => rows[y * (size + 1)]);

      expect(used).toEqual(bestPredictors(pixels, size, pixelSize));
      expect(new Set(used).size).toBe(3);
      expect(undoPngPredictor(rows, size, pixelSize)).toEqual(pixels);
    }
  });

  it("keeps the pixels of every size and depth", () => {
    const random = randomNumbers();

    for (const bits of [1, 2, 4, 8, 16, 24, 32, 48, 64]) {
      // The last one is so high that only some rows are tried
      for (const [width, height] of [
        ...[1, 2, 17].flatMap(width => [1, 2, 19].map(height => [width, height])),
        [9, 200],
      ]) {
        const size = rowSize(width, bits);
        const pixels = Uint8Array.from({ length: size * height }, (_, i) => i + random(5));
        const rows = inflate(compressPixels(pixels, width, height, bits));

        expect(undoPngPredictor(rows, size, Math.max(1, bits >> 3))).toEqual(pixels);
      }
    }
  });
});
