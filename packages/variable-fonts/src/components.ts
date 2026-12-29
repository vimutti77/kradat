/** Glyphs that are made of others, such as "é" of "e" and an accent. */

import type { Binary } from "kradat/internal";

/** Flags of the parts */
export const HAS_WORDS = 0x0001;
/** Whether the numbers are how far the part is moved. Otherwise, they are points that meet */
export const IS_OFFSET = 0x0002;
const SCALE = 0x0008;
const MORE = 0x0020;
const TWO_SCALES = 0x0040;
const MATRIX = 0x0080;
/** Whether the whole glyph is as wide as this part */
export const HAS_METRICS = 0x0200;

export interface Component {
  flags: number;
  glyph: number;
  x: number;
  y: number;
  /** How much larger it is, and how it is turned: to the right and up, for its two directions */
  matrix: readonly [number, number, number, number];
  matrixAt: number;
  end: number;
}

/** The parts of a composite glyph. No others have any. */
export function componentsOf(data: Binary): Component[] {
  const parts: Component[] = [];

  if (data.i16(0) >= 0) {
    return parts;
  }

  for (let at = 10, more = true; more && at + 4 <= data.length;) {
    const flags = data.u16(at);
    const words = flags & HAS_WORDS;
    const matrixAt = at + 4 + (words ? 4 : 2);
    const scale = (index: number) => data.i16(matrixAt + index * 2) / 0x4000;
    const matrix: Component["matrix"] =
      flags & SCALE
        ? [scale(0), 0, 0, scale(0)]
        : flags & TWO_SCALES
          ? [scale(0), 0, 0, scale(1)]
          : flags & MATRIX
            ? [scale(0), scale(1), scale(2), scale(3)]
            : [1, 0, 0, 1];
    const end = matrixAt + (flags & SCALE ? 2 : flags & TWO_SCALES ? 4 : flags & MATRIX ? 8 : 0);

    parts.push({
      flags,
      glyph: data.u16(at + 2),
      x: words ? data.i16(at + 4) : data.i8(at + 4),
      y: words ? data.i16(at + 6) : data.i8(at + 5),
      matrix,
      matrixAt,
      end,
    });
    at = end;
    more = Boolean(flags & MORE);
  }

  return parts;
}
