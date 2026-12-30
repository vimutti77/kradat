/** Writes font files: tables, and where they are (https://learn.microsoft.com/typography/opentype/spec/otff). */

import { ByteWriter } from "./bytes";

export interface FontTables {
  /** Which kind of font it is */
  version: number;
  tables: readonly FontTable[];
}

export interface FontTable {
  tag: string;
  data: Uint8Array;
}

/** "ttcf", for several fonts in a file */
export const COLLECTION = 0x74746366;
const COLLECTION_VERSION = 0x00010000;

/** Where a file has the number that makes the sum of all of it right, in the table "head" */
const SUM_AT = 8;
const RIGHT_SUM = 0xb1b0afba;

const aligned = (size: number): number => Math.ceil(size / 4) * 4;

/** Write a file with a single font. */
export function writeFont(font: FontTables): Uint8Array<ArrayBuffer> {
  const { data, places } = writeTables([font], 0);
  const head = font.tables.find(({ tag }) => tag === "head");

  if (head && head.data.length >= SUM_AT + 4) {
    new DataView(data.buffer).setUint32(places.get(head)! + SUM_AT, RIGHT_SUM - sumOf(data));
  }

  return data;
}

/** Write a file with several fonts. Tables that belong to more than one are there only once. */
export function writeCollection(fonts: readonly FontTables[]): Uint8Array<ArrayBuffer> {
  const { data, directories } = writeTables(fonts, 12 + fonts.length * 4);
  const header = new ByteWriter(data.buffer);

  header.u32(COLLECTION);
  header.u32(COLLECTION_VERSION);
  header.u32(fonts.length);
  directories.forEach(place => header.u32(place));

  return data;
}

interface Written {
  data: Uint8Array<ArrayBuffer>;
  /** Where the list of tables of each font is */
  directories: number[];
  places: Map<FontTable, number>;
}

/** @param start How much room there has to be before the fonts */
function writeTables(fonts: readonly FontTables[], start: number): Written {
  const places = new Map<FontTable, number>();
  const sums = new Map<FontTable, number>();
  const directories: number[] = [];
  let size = start;

  for (const { tables } of fonts) {
    directories.push(size);
    size += 12 + tables.length * 16;
  }

  for (const table of fonts.flatMap(({ tables }) => tables)) {
    if (!places.has(table)) {
      places.set(table, size);
      size += aligned(table.data.length);
    }
  }

  const writer = new ByteWriter(new ArrayBuffer(size));

  for (const [table, place] of places) {
    writer.data.set(table.data, place);

    if (table.tag === "head" && table.data.length >= SUM_AT + 4) {
      // It counts as 0 for the sums
      writer.data.fill(0, place + SUM_AT, place + SUM_AT + 4);
    }

    sums.set(table, sumOf(writer.data.subarray(place, place + aligned(table.data.length))));
  }

  writer.length = start;

  for (const { version, tables } of fonts) {
    // Numbers for programs that search in halves
    const steps = 31 - Math.clz32(Math.max(tables.length, 1));
    const range = 16 << steps;

    writer.u32(version);
    writer.u16(tables.length);
    writer.u16(range);
    writer.u16(steps);
    writer.u16(Math.max(tables.length * 16 - range, 0));

    for (const table of [...tables].sort((a, b) => (a.tag < b.tag ? -1 : 1))) {
      writer.bytes(Uint8Array.from(table.tag, char => char.charCodeAt(0)));
      writer.u32(sums.get(table)!);
      writer.u32(places.get(table)!);
      writer.u32(table.data.length);
    }
  }

  return { data: writer.data, directories, places };
}

/** All numbers of 32 bits together. The length has to be a multiple of 4 */
function sumOf(data: Uint8Array): number {
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  let sum = 0;

  for (let at = 0; at < data.length; at += 4) {
    sum = (sum + view.getUint32(at)) >>> 0;
  }

  return sum;
}
