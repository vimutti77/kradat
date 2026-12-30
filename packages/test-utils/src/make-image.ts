/** Makes small image files, so that a test shows exactly which pixels they have. */

import { crc32 } from "node:zlib";

const text = (value: string): number[] => Array.from(value, char => char.charCodeAt(0));
const u16 = (value: number): number[] => [value >> 8, value & 0xff];
const u32 = (value: number): number[] => [...u16(value >>> 16), ...u16(value & 0xffff)];

export interface PngSource {
  width: number;
  height: number;
  bits: number;
  /** 0 gray, 2 RGB, 3 palette, 4 gray with opacity, 6 RGB with opacity */
  type: number;
  interlaced?: boolean;
  /** Rows with the number of their predictor in front, compressed */
  data: Uint8Array;
  /** Other chunks, by type */
  chunks?: Record<string, number[]>;
}

export function makePng(source: PngSource): Uint8Array {
  const { width, height, bits, type, interlaced, data, chunks = {} } = source;
  const chunk = (name: string, bytes: number[]) => {
    const content = [...text(name), ...bytes];

    return [...u32(bytes.length), ...content, ...u32(crc32(Uint8Array.from(content)))];
  };

  return Uint8Array.from([
    ...[0x89, ...text("PNG\r\n"), 0x1a, 0x0a],
    ...chunk("IHDR", [...u32(width), ...u32(height), bits, type, 0, 0, interlaced ? 1 : 0]),
    ...Object.entries(chunks).flatMap(([name, bytes]) => chunk(name, bytes)),
    ...chunk("IDAT", [...data]),
    ...chunk("IEND", []),
  ]);
}

export interface JpegSource {
  width: number;
  height: number;
  components: number;
  bits?: number;
  /** Segments before the size, by the second byte of their marker */
  segments?: Array<[marker: number, data: number[]]>;
}

/** The header of a JPEG file, without any pixels. */
export function makeJpeg({
  width,
  height,
  components,
  bits = 8,
  segments = [],
}: JpegSource): Uint8Array<ArrayBuffer> {
  const segment = (marker: number, data: number[]) => [
    0xff,
    marker,
    ...u16(data.length + 2),
    ...data,
  ];

  return Uint8Array.from([
    ...[0xff, 0xd8],
    ...segments.flatMap(([marker, data]) => segment(marker, data)),
    ...segment(0xc0, [
      ...[bits, ...u16(height), ...u16(width), components],
      ...Array.from({ length: components }, (_, i) => [i + 1, 0x11, 0]).flat(),
    ]),
    ...[0xff, 0xd9],
  ]);
}

/** The Exif data of a camera that was held in one of 8 ways */
export const exifOf = (orientation: number): number[] => [
  ...text("Exif\0\0"),
  // Little endian, with the first directory behind this header
  ...[0x49, 0x49, 42, 0, 8, 0, 0, 0],
  ...[1, 0],
  ...[0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0],
  ...[0, 0, 0, 0],
];

/** The Exif data of a camera that says how many pixels it has for a length: 2 for an inch, 3 for a cm */
export const exifOfResolution = (x: number, y: number, unit: number): number[] => [
  ...text("Exif\0\0"),
  // Big endian this time
  ...[0x4d, 0x4d, 0, 42, ...u32(8)],
  ...u16(3),
  // A number like these is one divided by another, behind the directory
  ...[...u16(0x011a), ...u16(5), ...u32(1), ...u32(50)],
  ...[...u16(0x011b), ...u16(5), ...u32(1), ...u32(58)],
  ...[...u16(0x0128), ...u16(3), ...u32(1), ...u16(unit), 0, 0],
  ...u32(0),
  ...[x * 10, 10, y * 10, 10].flatMap(u32),
];

/**
 * An ICC profile with nothing but what tells its kind: `RGB `, `GRAY` or `CMYK`.
 *
 * @param entries The data of each entry, one behind the other
 */
export function makeProfile(space: string, entries?: Record<string, readonly number[]>): number[] {
  const all = Object.entries(entries ?? {});
  const list: number[] = [];
  const data: number[] = [];

  for (const [name, bytes] of all) {
    const at = 132 + all.length * 12 + data.length;

    list.push(
      ...text(name),
      ...[at, bytes.length].flatMap(value => [0, 0, value >> 8, value & 255]),
    );
    data.push(...bytes);
  }

  return [
    ...[0, 0, 0, 128, 0, 0, 0, 0, 4, 0, 0, 0],
    ...text("mntr"),
    ...text(space),
    ...text("XYZ "),
    ...Array.from({ length: 12 }, () => 0),
    ...text("acsp"),
    ...Array.from({ length: 88 }, () => 0),
    ...(entries ? [0, 0, 0, all.length, ...list, ...data] : []),
  ];
}
