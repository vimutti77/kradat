/** Reads the transparency of a lossy picture, which is a picture of its own (RFC 9649, 2.7.1.2). */

import { readStream, wholeRows } from "./lossless.as";
import { allocate, DAMAGED, TOO_LARGE } from "./memory.as";

/** Gives where the values are, a byte for each pixel, or DAMAGED or TOO_LARGE as an address. */
export function readOpacity(from: usize, size: usize, width: i32, height: i32): usize {
  const total = width * height;

  if (size < 1) {
    return DAMAGED;
  }

  const header = load<u8>(from);
  const filter = (header >> 2) & 3;
  let values: usize = 0;

  if ((header & 3) === 0) {
    if (size - 1 < <usize>total) {
      return DAMAGED;
    }

    values = from + 1;
  } else if ((header & 3) === 1) {
    const pixels = readStream(from + 1, size - 1, width, height);

    if (<i32>pixels === DAMAGED || <i32>pixels === TOO_LARGE) {
      return pixels;
    }

    // Most of the picture could be missing, although all of its colors are there
    if (wholeRows < height) {
      return DAMAGED;
    }

    values = allocate(total);

    if (values === 0) {
      return TOO_LARGE;
    }

    for (let i = 0; i < total; i++) {
      store<u8>(values + i, load<u8>(pixels + (i << 2) + 1));
    }
  } else {
    return DAMAGED;
  }

  if (filter !== 0) {
    undoFilter(values, width, height, filter);
  }

  return values;
}

function undoFilter(values: usize, width: i32, height: i32, filter: i32): void {
  // The first row only has pixels to the left
  for (let column = 1; column < width; column++) {
    store<u8>(values + column, load<u8>(values + column) + load<u8>(values + column - 1));
  }

  for (let row = 1; row < height; row++) {
    const first = values + row * width;

    store<u8>(first, load<u8>(first) + load<u8>(first - width));

    for (let column = 1; column < width; column++) {
      const at = first + column;
      const left = <i32>load<u8>(at - 1);
      const above = <i32>load<u8>(at - width);
      const guess =
        filter === 1
          ? left
          : filter === 2
            ? above
            : max(0, min(255, left + above - <i32>load<u8>(at - width - 1)));

      store<u8>(at, <u8>(load<u8>(at) + guess));
    }
  }
}
