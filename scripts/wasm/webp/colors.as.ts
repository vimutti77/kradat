/** Turns the planes of a lossy picture into red, green and blue. */

import { height, planeU, planeV, planeY, strideColor, strideY, width } from "./lossy.as";
import { allocate, TOO_LARGE } from "./memory.as";

function clamp(value: i32): u8 {
  return <u8>(value < 0 ? 0 : value > 255 ? 255 : value);
}

/**
 * The color of a pixel, from the four pixels of a plane around it. They have twice the size, and the nearest one is
 * for 9 of 16 parts.
 */
function between(near: usize, beside: usize, below: usize, far: usize): i32 {
  return (
    (9 * <i32>load<u8>(near) + 3 * (<i32>load<u8>(beside) + load<u8>(below)) + load<u8>(far) + 8) >>
    4
  );
}

/** Gives where the pixels are, with four bytes each, or TOO_LARGE as an address. */
export function makePixels(): usize {
  const pixels = allocate(<u64>width * height * 4);

  if (pixels === 0) {
    return TOO_LARGE;
  }

  const lastColumn = (width - 1) >> 1;
  const lastRow = (height - 1) >> 1;

  for (let row = 0, to = pixels; row < height; row++) {
    const y = planeY + row * strideY;
    const near = (row >> 1) * strideColor;
    const other = max(0, min(lastRow, (row >> 1) + ((row & 1) === 0 ? -1 : 1))) * strideColor;

    for (let column = 0; column < width; column++, to += 4) {
      const x = column >> 1;
      const beside = max(0, min(lastColumn, x + ((column & 1) === 0 ? -1 : 1)));
      const u =
        between(
          planeU + near + x,
          planeU + near + beside,
          planeU + other + x,
          planeU + other + beside,
        ) - 128;
      const v =
        between(
          planeV + near + x,
          planeV + near + beside,
          planeV + other + x,
          planeV + other + beside,
        ) - 128;
      // BT.601, where Y goes from 16 to 235, and the colors from 16 to 240. As parts of 65536
      const light = 76309 * (<i32>load<u8>(y + column) - 16) + 32768;

      store<u8>(to, clamp((light + 104597 * v) >> 16));
      store<u8>(to + 1, clamp((light - 25675 * u - 53279 * v) >> 16));
      store<u8>(to + 2, clamp((light + 132201 * u) >> 16));
      store<u8>(to + 3, 255);
    }
  }

  return pixels;
}

/** Put the values of a plane into the fourth byte of each pixel. */
export function addOpacity(pixels: usize, opacity: usize): void {
  const total = width * height;

  for (let i = 0; i < total; i++) {
    store<u8>(pixels + (i << 2) + 3, load<u8>(opacity + i));
  }
}
