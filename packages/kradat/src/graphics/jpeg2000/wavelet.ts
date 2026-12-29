/** Puts an image together from one of half its size and what is missing in it (annex F). */

/** Numbers of an image, whole ones if nothing is lost */
export type Numbers = Int32Array | Float32Array;

/** A part of the image, by its place in the whole one */
export interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const ALPHA = -1.586134342059924;
const BETA = -0.052980118572961;
const GAMMA = 0.882911075530934;
const DELTA = 0.443506852043971;
const K = 1.230174104914001;

/**
 * Undo a wavelet, first in the rows and then in the columns. Every second number is of the smaller
 * image: those at even places of the whole image. The others say how it is different.
 */
export function joinWavelet(
  numbers: Numbers,
  { left, top, right, bottom }: Area,
  isReversible: boolean,
): void {
  const [width, height] = [right - left, bottom - top];

  if (isReversible) {
    joinRows(numbers, width, height, left & 1);
    joinColumns(numbers, width, height, top & 1);
  } else {
    joinRowsWithLoss(numbers, width, height, left & 1);
    joinColumnsWithLoss(numbers, width, height, top & 1);
  }
}

/** The place of a number behind the ends: they are mirrors. */
function mirror(at: number, length: number): number {
  const last = length - 1;

  return at < 0 ? -at : at > last ? 2 * last - at : at;
}

/** @param first 1 if the first number is one that says how it is different */
function joinRows(numbers: Numbers, width: number, height: number, first: number): void {
  if (width === 1) {
    if (first) {
      for (let y = 0; y < height; y++) {
        numbers[y] >>= 1;
      }
    }

    return;
  }

  for (let y = 0; y < height; y++) {
    const row = numbers.subarray(y * width, (y + 1) * width);

    for (let x = first; x < width; x += 2) {
      const before = row[x === 0 ? 1 : x - 1];
      const after = row[x === width - 1 ? x - 1 : x + 1];

      row[x] -= (before + after + 2) >> 2;
    }

    for (let x = 1 - first; x < width; x += 2) {
      const before = row[x === 0 ? 1 : x - 1];
      const after = row[x === width - 1 ? x - 1 : x + 1];

      row[x] += (before + after) >> 1;
    }
  }
}

function joinColumns(numbers: Numbers, width: number, height: number, first: number): void {
  const rowAt = (y: number): Numbers => {
    const row = mirror(y, height);

    return numbers.subarray(row * width, (row + 1) * width);
  };

  if (height === 1) {
    if (first) {
      for (let x = 0; x < width; x++) {
        numbers[x] >>= 1;
      }
    }

    return;
  }

  for (let y = first; y < height; y += 2) {
    const [before, row, after] = [rowAt(y - 1), rowAt(y), rowAt(y + 1)];

    for (let x = 0; x < width; x++) {
      row[x] -= (before[x] + after[x] + 2) >> 2;
    }
  }

  for (let y = 1 - first; y < height; y += 2) {
    const [before, row, after] = [rowAt(y - 1), rowAt(y), rowAt(y + 1)];

    for (let x = 0; x < width; x++) {
      row[x] += (before[x] + after[x]) >> 1;
    }
  }
}

/** Which numbers each step changes, by those next to them, and how much */
const STEPS = [
  [0, DELTA],
  [1, GAMMA],
  [0, BETA],
  [1, ALPHA],
] as const;

function joinRowsWithLoss(numbers: Numbers, width: number, height: number, first: number): void {
  if (width === 1) {
    if (first) {
      for (let y = 0; y < height; y++) {
        numbers[y] /= 2;
      }
    }

    return;
  }

  for (let y = 0; y < height; y++) {
    const row = numbers.subarray(y * width, (y + 1) * width);

    for (let x = 0; x < width; x++) {
      row[x] *= (x & 1) === first ? K : 1 / K;
    }

    for (const [kind, factor] of STEPS) {
      for (let x = first ^ kind; x < width; x += 2) {
        const before = row[x === 0 ? 1 : x - 1];
        const after = row[x === width - 1 ? x - 1 : x + 1];

        row[x] -= factor * (before + after);
      }
    }
  }
}

function joinColumnsWithLoss(numbers: Numbers, width: number, height: number, first: number): void {
  const rowAt = (y: number): Numbers => {
    const row = mirror(y, height);

    return numbers.subarray(row * width, (row + 1) * width);
  };

  if (height === 1) {
    if (first) {
      for (let x = 0; x < width; x++) {
        numbers[x] /= 2;
      }
    }

    return;
  }

  for (let y = 0; y < height; y++) {
    const row = rowAt(y);
    const factor = (y & 1) === first ? K : 1 / K;

    for (let x = 0; x < width; x++) {
      row[x] *= factor;
    }
  }

  for (const [kind, factor] of STEPS) {
    for (let y = first ^ kind; y < height; y += 2) {
      const [before, row, after] = [rowAt(y - 1), rowAt(y), rowAt(y + 1)];

      for (let x = 0; x < width; x++) {
        row[x] -= factor * (before[x] + after[x]);
      }
    }
  }
}
