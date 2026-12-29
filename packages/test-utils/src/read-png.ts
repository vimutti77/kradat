/** Reads PNG files without the code of Kradat, so that a test does not trust what it checks. */

import { crc32, inflateSync } from "node:zlib";

export interface PngContent {
  width: number;
  height: number;
  bits: number;
  /** 0 gray, 2 RGB, 3 palette, 4 gray with opacity, 6 RGB with opacity */
  type: number;
  /** The bytes of each row */
  rows: number[][];
  /** All chunks but those of the pixels, by type */
  chunks: Record<string, number[]>;
}

const COMPONENTS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export function readPngFile(file: Uint8Array): PngContent {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const chunks: Record<string, number[]> = {};
  const pixels: number[] = [];

  for (let at = 8; at < file.length;) {
    const length = view.getUint32(at);
    const name = String.fromCharCode(...file.subarray(at + 4, at + 8));
    const data = file.subarray(at + 8, at + 8 + length);

    if (crc32(file.subarray(at + 4, at + 8 + length)) !== view.getUint32(at + 8 + length)) {
      throw new Error(`The sum of ${name} is wrong`);
    }

    if (name === "IDAT") {
      pixels.push(...data);
    } else {
      chunks[name] = [...data];
    }

    at += length + 12;
  }

  const header = new DataView(Uint8Array.from(chunks.IHDR).buffer);
  const [width, height] = [header.getUint32(0), header.getUint32(4)];
  const [bits, type] = chunks.IHDR.slice(8);
  const step = Math.max(1, (bits * COMPONENTS[type]) >> 3);
  const size = Math.ceil((width * bits * COMPONENTS[type]) / 8);
  const data = inflateSync(Uint8Array.from(pixels));
  const rows: number[][] = [];

  for (let y = 0; y < height; y++) {
    const [filter, ...row] = data.subarray(y * (size + 1), (y + 1) * (size + 1));

    for (let x = 0; x < size; x++) {
      const left = row[x - step] ?? 0;
      const up = rows[y - 1]?.[x] ?? 0;
      const corner = rows[y - 1]?.[x - step] ?? 0;

      row[x] = (row[x] + predict(filter, left, up, corner)) & 0xff;
    }

    rows.push(row);
  }

  return { width, height, bits, type, rows, chunks };
}

/** What a filter expects a byte to be, from those around it */
function predict(filter: number, left: number, up: number, corner: number): number {
  if (filter < 4) {
    return [0, left, up, (left + up) >> 1][filter];
  }

  const [a, b, c] = [left, up, corner].map(value => Math.abs(left + up - corner - value));

  return a <= b && a <= c ? left : b <= c ? up : corner;
}
