/** Writes PNG files (https://www.w3.org/TR/png/). */

import { ascii, ByteBuffer } from "../syntax/bytes";
import { deflate } from "../syntax/flate";
import { compressPixels } from "./compress-pixels";

export interface PngPixels {
  width: number;
  height: number;
  /** For each component, or for the number of a color */
  bits: number;
  kind: keyof typeof KINDS;
  /** The rows, each of them in whole bytes */
  data: Uint8Array;
  /** Red, green and blue of each color */
  palette?: Uint8Array;
  /** The opacity of the first colors in the palette */
  opacity?: Uint8Array;
  /** What the colors mean exactly: an ICC profile */
  profile?: Uint8Array;
}

const KINDS = {
  gray: { type: 0, components: 1 },
  rgb: { type: 2, components: 3 },
  palette: { type: 3, components: 1 },
  "gray-opacity": { type: 4, components: 2 },
  "rgb-opacity": { type: 6, components: 4 },
};

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function writePng(pixels: PngPixels): Uint8Array {
  const { width, height, bits, kind, data, palette, opacity, profile } = pixels;
  const { type, components } = KINDS[kind];
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  const file = new ByteBuffer(data.length >> 1);

  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([bits, type], 8);

  file.append(Uint8Array.from(SIGNATURE));
  addChunk(file, "IHDR", header);

  if (profile) {
    const chunk = new ByteBuffer(profile.length);

    // A name, and the number of the only compression there is
    chunk.append(ascii("ICC\0\0"));
    chunk.append(deflate(profile));
    addChunk(file, "iCCP", chunk.finish());
  }

  if (palette) {
    addChunk(file, "PLTE", palette);
  }

  if (opacity) {
    addChunk(file, "tRNS", opacity);
  }

  addChunk(file, "IDAT", compressPixels(data, width, height, bits * components));
  addChunk(file, "IEND", new Uint8Array());

  return file.finish();
}

function addChunk(file: ByteBuffer, name: string, data: Uint8Array): void {
  const length = new Uint8Array(4);
  const sum = new Uint8Array(4);

  new DataView(length.buffer).setUint32(0, data.length);
  new DataView(sum.buffer).setUint32(0, checksum(ascii(name), data));

  for (const part of [length, ascii(name), data, sum]) {
    file.append(part);
  }
}

let table: Uint32Array | undefined;

/** The CRC of some bytes, as the PNG standard has it (annex D). */
function checksum(...parts: readonly Uint8Array[]): number {
  table ??= Uint32Array.from({ length: 256 }, (_, byte) => {
    let value = byte;

    for (let bit = 0; bit < 8; bit++) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }

    return value;
  });

  let sum = 0xffffffff;

  for (const part of parts) {
    for (const byte of part) {
      sum = table[(sum ^ byte) & 0xff] ^ (sum >>> 8);
    }
  }

  return ~sum >>> 0;
}
