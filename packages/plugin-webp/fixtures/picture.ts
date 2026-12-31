/** The pictures that the files show, so that tests know what has to come out. */

/** Red, green, blue and opacity of a pixel */
export type Pixel = readonly [red: number, green: number, blue: number, opacity: number];

export interface Picture {
  width: number;
  height: number;
  pixelAt: (x: number, y: number) => Pixel;
}

/** Goes up and down between 0 and 255 */
const wave = (at: number): number => Math.min(Math.abs((at % 128) - 64) * 4, 255);

/** Without any order, but always the same */
const noise = (x: number, y: number, part: number): number =>
  ((Math.imul(x * 7919 + y * 104729 + part * 1299709, 1103515245) >>> 16) ^ (x * y)) & 255;

/** Slow changes, sharp edges, a part without any order, and one with few colors */
function scene(x: number, y: number): Pixel {
  if (x < 24 && y < 24) {
    return [noise(x, y, 0), noise(x, y, 1), noise(x, y, 2), 255];
  }

  if ((x >> 4) % 3 === 2 && (y >> 4) % 2 === 1) {
    return (x + y) % 5 === 0 ? [255, 255, 255, 255] : [200, 30, 40, 255];
  }

  return [wave(x + y), wave(x * 2 + 40), wave(y * 3 + 80), 255];
}

/** So many colors, in small blocks */
const blocks =
  (colors: number) =>
  (x: number, y: number): Pixel => {
    const color = noise(x >> 1, y >> 2, 0) % colors;

    return [(color * 37) & 255, 255 - color, (color * 91) & 255, color === 1 ? 0 : 255];
  };

/** What can be seen of the scene: all of it on the left, and less and less to the right */
export const opacityAt = (x: number, y: number): number =>
  x < 20 ? 255 : (y >> 3) % 4 === 3 ? 0 : Math.max(0, 255 - (x - 20) * 5);

/**
 * The 14 ways to guess a pixel from the ones before it (RFC 9649, 4.1), for one of its parts.
 *
 * @param around This part of the pixels on the left, above, above on the left, and above on the right
 * @param isLeft Whether way 11 takes the pixel on the left, which depends on all parts
 */
function guess(way: number, [l, t, tl, tr]: readonly number[], isLeft: boolean): number {
  const average = (a: number, b: number) => (a + b) >> 1;
  const fit = (value: number) => Math.max(0, Math.min(255, value));

  return [
    0,
    l,
    t,
    tr,
    tl,
    average(average(l, tr), t),
    average(l, tl),
    average(l, t),
    average(tl, t),
    average(t, tr),
    average(average(l, tl), average(t, tr)),
    isLeft ? l : t,
    fit(l + t - tl),
    fit(average(l, t) + Math.trunc((average(l, t) - tl) / 2)),
  ][way];
}

const GUESSED = 64;

/** In each block of 16 × 16 pixels, another one of these ways is nearly right */
function makeGuessed(): Pixel[] {
  const pixels: Pixel[] = [];
  const at = (x: number, y: number): Pixel => pixels[y * GUESSED + x] ?? [90, 120, 150, 255];

  for (let y = 0; y < GUESSED; y++) {
    for (let x = 0; x < GUESSED; x++) {
      const around = [at(x - 1, y), at(x, y - 1), at(x - 1, y - 1), at(x + 1, y - 1)];
      const [left, above] = [0, 1].map(i =>
        [0, 1, 2].reduce((sum, part) => sum + Math.abs(around[1 - i][part] - around[2][part]), 0),
      );
      const way = ((x >> 4) + (y >> 4) * 4) % 14;
      const parts = [0, 1, 2].map(part => {
        const value = guess(
          way,
          around.map(pixel => pixel[part]),
          left < above,
        );

        return (value + (noise(x, y, part) % 7) - (way === 0 ? 0 : 3)) & 255;
      });

      pixels.push([parts[0], parts[1], parts[2], 255]);
    }
  }

  return pixels;
}

const guessed = makeGuessed();

export const PICTURES = {
  scene: { width: 45, height: 37, pixelAt: scene },
  /** With more rows of blocks than there can be parts */
  tall: { width: 40, height: 150, pixelAt: scene },
  /** Large enough for several groups of codes */
  large: { width: 300, height: 200, pixelAt: scene },
  opacity: {
    width: 45,
    height: 37,
    pixelAt: (x, y) => [...(scene(x, y).slice(0, 3) as [number, number, number]), opacityAt(x, y)],
  },
  guessed: { width: GUESSED, height: GUESSED, pixelAt: (x, y) => guessed[y * GUESSED + x] },
  colors2: { width: 45, height: 37, pixelAt: blocks(2) },
  colors4: { width: 45, height: 37, pixelAt: blocks(4) },
  colors16: { width: 45, height: 37, pixelAt: blocks(16) },
  colors200: { width: 45, height: 37, pixelAt: blocks(200) },
  dot: { width: 1, height: 1, pixelAt: () => [10, 200, 30, 255] },
} satisfies Record<string, Picture>;

export type PictureName = keyof typeof PICTURES;

/** All pixels of a picture, row by row */
export const pixelsOf = ({ width, height, pixelAt }: Picture): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(
    Array.from({ length: width * height }, (_, i) => pixelAt(i % width, Math.floor(i / width))).flat(),
  );
