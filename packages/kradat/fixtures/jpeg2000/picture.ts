/** The picture that all fixtures show, so that tests know what has to come out. */

export const WIDTH = 45;
export const HEIGHT = 37;

/** Goes up and down between 0 and 255 */
const wave = (at: number): number => Math.min(Math.abs((at % 128) - 64) * 4, 255);

/** One number of the picture: slow changes, sharp edges, and a corner without any order */
export function sampleAt(x: number, y: number, component: number): number {
  if (x < 9 && y < 9) {
    return (x * 151 + y * 97 + x * y * 53 + component * 71) & 255;
  }

  if ((x >> 3) % 3 === 2 && (y >> 3) % 2 === 1) {
    return component === 1 ? 0 : 255;
  }

  return wave(x * (component + 1) + y * 3 + component * 40);
}

/** All of them, pixel by pixel */
export const pictureOf = (width: number, height: number, components: number): Uint8Array =>
  Uint8Array.from({ length: width * height * components }, (_, i) => {
    const pixel = Math.floor(i / components);

    return sampleAt(pixel % width, Math.floor(pixel / width), i % components);
  });
