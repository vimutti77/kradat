/**
 * Takes parts out of a JPEG file (ITU-T T.81). The rest of the picture is not made anew, so it stays as
 * sharp as it is: only the codes for its blocks are written again.
 */

import { ByteBuffer } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";
import type { Rows } from "./region";

interface Component {
  id: number;
  /** How many blocks it has in each unit of the picture (A.2.3) */
  across: number;
  down: number;
  /** The number of the table for its quantization */
  table: number;
  /** Blocks that its samples need, and those that the units of the whole picture have */
  wide: number;
  high: number;
  stride: number;
  /** The numbers of all blocks, in zigzag order */
  numbers: Int16Array;
}

interface Frame {
  width: number;
  height: number;
  isProgressive: boolean;
  components: Component[];
  maxAcross: number;
  maxDown: number;
}

/** Codes by the next 16 bits: how long the code is, and in the lower byte what it stands for */
type Codes = Uint16Array;

/** What one scan of the file says (B.2.3) */
interface Scan {
  parts: Array<{ component: Component; dc?: Codes; ac?: Codes }>;
  first: number;
  last: number;
  high: number;
  low: number;
}

const BLOCK = 64;
/** Two bytes for each of these is as much as other pictures can have */
const MAX_NUMBERS = 1 << 28;

const MAX_NUMBER = 1023;

/** Where each number of a block belongs: the place in rows of 8 by the place in the file (figure A.6) */
const ZIGZAG = Uint8Array.from({ length: BLOCK }, (_, i) => i).sort((a, b) => {
  const [first, second] = [(a >> 3) + (a & 7), (b >> 3) + (b & 7)];

  // Up in every other diagonal, and down in those between them
  return first - second || (first % 2 === 0 ? b - a : a - b);
});

/** The waves that a block is made of, for each of its 8 numbers and places (A.3.3) */
const WAVES = Float64Array.from({ length: BLOCK }, (_, i) => {
  const [wave, place] = [i >> 3, i & 7];

  return (wave === 0 ? Math.SQRT1_2 : 1) * 0.5 * Math.cos(((2 * place + 1) * wave * Math.PI) / 16);
});

export function blankJpeg(file: Uint8Array, rows: Rows): Uint8Array {
  const { frame, tables, kept } = readFile(file);

  for (const component of frame.components) {
    blankComponent(component, frame, tables[component.table], rows);
  }

  return writeFile(frame, tables, kept);
}

const startsWith = (data: Uint8Array, text: string): boolean =>
  String.fromCharCode(...data.subarray(0, text.length)) === text;

const damaged = (): PdfError =>
  new PdfError("invalid-file", "A picture of the PDF file is a damaged JPEG file");

/** Read the numbers of all blocks. */
function readFile(file: Uint8Array): {
  frame: Frame;
  tables: Uint16Array[];
  kept: Uint8Array[];
} {
  const tables: Uint16Array[] = [];
  const dc: Codes[] = [];
  const ac: Codes[] = [];
  /** Parts that say what the colors are. All others can have a small copy of the picture, or tell about it */
  const kept: Uint8Array[] = [];
  let frame: Frame | undefined;
  let interval = 0;

  for (let at = 0; at + 4 <= file.length;) {
    const marker = file[at + 1];

    // Data that belongs to nothing, fill bytes, and markers without data
    if (
      file[at] !== 0xff ||
      marker === 0 ||
      marker === 1 ||
      marker === 0xff ||
      (marker >= 0xd0 && marker <= 0xd8)
    ) {
      at++;
      continue;
    }

    if (marker === 0xd9) {
      break;
    }

    const end = at + 2 + ((file[at + 2] << 8) | file[at + 3]);
    const data = file.subarray(at + 4, end);

    if (marker === 0xdb) {
      readTables(data, tables);
    } else if (marker === 0xc4) {
      readCodes(data, dc, ac);
    } else if (marker === 0xdd) {
      interval = (data[0] << 8) | data[1];
    } else if (startsWith(data, "ICC_PROFILE\0") || startsWith(data, "Adobe")) {
      kept.push(file.subarray(at, end));
    } else if (startsWith(data, "JFIF\0")) {
      // Without the small picture that can be at its end
      kept.push(Uint8Array.of(0xff, marker, 0, 16, ...data.subarray(0, 12), 0, 0));
    } else if (marker >= 0xc0 && marker <= 0xc2) {
      frame ??= readFrame(data, marker === 0xc2);
    } else if (marker > 0xc2 && marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc) {
      throw new PdfError("unsupported", "A JPEG file of a rare kind cannot be changed");
    } else if (marker === 0xda) {
      if (!frame) {
        throw damaged();
      }

      const scan = readScan(data, frame, dc, ac);

      at = scan ? new ScanReader(file, end, frame, scan).read(interval) : end;
      continue;
    }

    at = Math.max(end, at + 2);
  }

  if (!frame) {
    throw damaged();
  }

  // Damaged files can have larger numbers, for which there are no codes (table F.2)
  for (const { numbers } of frame.components) {
    for (let i = 0; i < numbers.length; i++) {
      if (numbers[i] > MAX_NUMBER || numbers[i] < -MAX_NUMBER) {
        numbers[i] = Math.sign(numbers[i]) * MAX_NUMBER;
      }
    }
  }

  return { frame, tables, kept };
}

/** Tables for the quantization (B.2.4.1) */
function readTables(data: Uint8Array, tables: Uint16Array[]): void {
  for (let at = 0; at < data.length;) {
    const [size, number] = [data[at] >> 4 ? 2 : 1, data[at] & 3];
    const table = new Uint16Array(BLOCK).fill(1);

    at++;

    for (let i = 0; i < BLOCK && at + size <= data.length; i++, at += size) {
      table[i] = size === 2 ? (data[at] << 8) | data[at + 1] : data[at];
    }

    tables[number] = table;
  }
}

/** Tables with the codes (B.2.4.2 and C.2) */
function readCodes(data: Uint8Array, dc: Codes[], ac: Codes[]): void {
  for (let at = 0; at + 17 <= data.length;) {
    const target = data[at] >> 4 ? ac : dc;
    const codes = new Uint16Array(1 << 16);
    const counts = data.subarray(at + 1, at + 17);
    let symbol = at + 17;
    let next = 0;

    for (const [i, count] of counts.entries()) {
      const share = 1 << (15 - i);

      for (let left = count; left > 0; left--, symbol++, next += share) {
        codes.fill(((i + 1) << 8) | data[symbol], next, next + share);
      }
    }

    target[data[at] & 3] = codes;
    at = symbol;
  }
}

function readFrame(data: Uint8Array, isProgressive: boolean): Frame {
  const [bits, highHeight, lowHeight, highWidth, lowWidth, count] = data;
  const [width, height] = [(highWidth << 8) | lowWidth, (highHeight << 8) | lowHeight];

  if (bits !== 8) {
    throw new PdfError(
      "unsupported",
      `A JPEG file with ${bits} bits for a sample cannot be changed`,
    );
  }

  if (!width || !height || !count || data.length < 6 + count * 3) {
    throw damaged();
  }

  const parts = Array.from({ length: count }, (_, i) => data.subarray(6 + i * 3, 9 + i * 3)).map(
    ([id, sizes, table]) => ({ id, across: sizes >> 4, down: sizes & 15, table: table & 3 }),
  );

  if (parts.some(({ across, down }) => across < 1 || across > 4 || down < 1 || down > 4)) {
    throw damaged();
  }

  const maxAcross = Math.max(...parts.map(({ across }) => across));
  const maxDown = Math.max(...parts.map(({ down }) => down));
  const unitsWide = Math.ceil(width / (8 * maxAcross));
  const unitsHigh = Math.ceil(height / (8 * maxDown));
  const sizeOf = ({ across, down }: { across: number; down: number }) =>
    unitsWide * across * unitsHigh * down * BLOCK;

  if (parts.reduce((sum, part) => sum + sizeOf(part), 0) > MAX_NUMBERS) {
    throw new PdfError("too-large", `A picture has ${width} × ${height} pixels`);
  }

  return {
    width,
    height,
    isProgressive,
    maxAcross,
    maxDown,
    components: parts.map(part => ({
      ...part,
      wide: Math.ceil((width * part.across) / maxAcross / 8),
      high: Math.ceil((height * part.down) / maxDown / 8),
      stride: unitsWide * part.across,
      numbers: new Int16Array(sizeOf(part)),
    })),
  };
}

function readScan(
  data: Uint8Array,
  { components, isProgressive }: Frame,
  dc: Codes[],
  ac: Codes[],
): Scan | undefined {
  const [count] = data;
  const [first, last, approximation] = data.subarray(1 + count * 2);
  const parts = Array.from({ length: count }, (_, i) =>
    data.subarray(1 + i * 2, 3 + i * 2),
  ).flatMap(([id, codes]) => {
    const component = components.find(part => part.id === id);

    return component ? { component, dc: dc[codes >> 4], ac: ac[codes & 15] } : [];
  });

  if (parts.length === 0 || approximation === undefined) {
    return undefined;
  }

  return isProgressive
    ? {
        parts,
        first: Math.min(first, 63),
        last: Math.min(last, 63),
        high: approximation >> 4,
        low: approximation & 15,
      }
    : { parts, first: 0, last: 63, high: 0, low: 0 };
}

/** Go through the blocks of a scan, unit by unit (A.2). */
function forEachUnit(
  { width, height, maxAcross, maxDown }: Frame,
  components: readonly Component[],
  each: (unit: number) => void,
  block: (index: number, at: number) => void,
): void {
  if (components.length === 1) {
    // Without the blocks that only fill up the units
    const [{ wide, high, stride }] = components;

    for (let i = 0; i < wide * high; i++) {
      each(i);
      block(0, (Math.floor(i / wide) * stride + (i % wide)) * BLOCK);
    }

    return;
  }

  const unitsWide = Math.ceil(width / (8 * maxAcross));
  const unitsHigh = Math.ceil(height / (8 * maxDown));

  for (let i = 0; i < unitsWide * unitsHigh; i++) {
    const [column, row] = [i % unitsWide, Math.floor(i / unitsWide)];

    each(i);

    for (const [index, { across, down, stride }] of components.entries()) {
      for (let y = 0; y < down; y++) {
        for (let x = 0; x < across; x++) {
          block(index, ((row * down + y) * stride + column * across + x) * BLOCK);
        }
      }
    }
  }
}

/** Reads the codes of a scan (F.2 and G.2). What is not there because of damage stays 0. */
class ScanReader {
  private bits = 0;
  private count = 0;
  /** Whether a marker comes, so that there are no more bits */
  private isAtEnd = false;
  /** How many of the bits are only there because something has to be */
  private added = 0;
  /** How many blocks have nothing more in this scan */
  private emptyBlocks = 0;
  private readonly before: number[];

  constructor(
    private readonly file: Uint8Array,
    private at: number,
    private readonly frame: Frame,
    private readonly scan: Scan,
  ) {
    this.before = scan.parts.map(() => 0);
  }

  /** Read all of it, and say where the next marker is. */
  read(interval: number): number {
    const { frame, scan } = this;

    forEachUnit(
      frame,
      scan.parts.map(({ component }) => component),
      unit => {
        if (interval > 0 && unit > 0 && unit % interval === 0) {
          this.restart();
        }
      },
      (index, at) => {
        if (this.count > this.added || !this.isAtEnd) {
          this.block(index, at);
        }
      },
    );

    while (!this.isAtMarker()) {
      this.at++;
    }

    return this.at;
  }

  private isAtMarker(): boolean {
    const { file, at } = this;

    // Restarts belong to the scan
    return (
      at >= file.length ||
      (file[at] === 0xff &&
        file[at + 1] !== 0 &&
        file[at + 1] !== 0xff &&
        !(file[at + 1] >= 0xd0 && file[at + 1] <= 0xd7))
    );
  }

  private restart(): void {
    const { file } = this;

    while (!this.isAtMarker() && !(file[this.at] === 0xff && (file[this.at + 1] & 0xf8) === 0xd0)) {
      this.at++;
    }

    if (!this.isAtMarker()) {
      this.at += 2;
      this.isAtEnd = false;
    }

    this.bits = 0;
    this.count = 0;
    this.added = 0;
    this.emptyBlocks = 0;
    this.before.fill(0);
  }

  /** Have at least 16 bits. After the end, they are 0. */
  private fill(): void {
    const { file } = this;

    while (this.count <= 16) {
      let byte = 0;

      if (!this.isAtEnd) {
        byte = file[this.at];

        if (this.at >= file.length || (byte === 0xff && file[this.at + 1] !== 0)) {
          this.isAtEnd = true;
          byte = 0;
        } else {
          this.at += byte === 0xff ? 2 : 1;
        }
      }

      this.added += this.isAtEnd ? 8 : 0;

      this.bits = (this.bits << 8) | byte;
      this.count += 8;
    }
  }

  private take(count: number): number {
    if (count === 0) {
      return 0;
    }

    if (this.count < count) {
      this.fill();
    }

    this.count -= count;

    return (this.bits >>> this.count) & ((1 << count) - 1);
  }

  /** Read a code, and give what it stands for. */
  private symbol(codes: Codes | undefined): number {
    if (this.count < 16) {
      this.fill();
    }

    const code = codes?.[(this.bits >>> (this.count - 16)) & 0xffff] ?? 0;

    // Without a code like that, the data is damaged. A bit goes away so that this comes to an end
    this.count -= code >> 8 || 1;

    return code & 0xff;
  }

  /** A number with so many bits. Those that begin with 0 are negative (F.2.2.1) */
  private number(size: number): number {
    const value = this.take(size);

    return size > 0 && value < 1 << (size - 1) ? value - (1 << size) + 1 : value;
  }

  private block(index: number, at: number): void {
    const { scan } = this;
    const { component, dc, ac } = scan.parts[index];
    const { numbers } = component;

    if (scan.first === 0) {
      if (scan.high === 0) {
        this.before[index] += this.number(this.symbol(dc) & 15);
        numbers[at] = this.before[index] << scan.low;
      } else if (this.take(1)) {
        numbers[at] |= 1 << scan.low;
      }
    }

    if (scan.last > 0) {
      if (scan.high === 0) {
        this.firstNumbers(numbers, at, ac);
      } else {
        this.moreBits(numbers, at, ac);
      }
    }
  }

  private firstNumbers(numbers: Int16Array, at: number, codes: Codes | undefined): void {
    const { first, last, low } = this.scan;

    if (this.emptyBlocks > 0) {
      this.emptyBlocks--;

      return;
    }

    for (let i = Math.max(first, 1); i <= last; i++) {
      const symbol = this.symbol(codes);
      const [zeros, size] = [symbol >> 4, symbol & 15];

      if (size > 0) {
        i += zeros;

        const value = this.number(size) * (1 << low);

        if (i <= last) {
          numbers[at + i] = value;
        }
      } else if (zeros === 15) {
        i += 15;
      } else {
        // The end of this block, and of some after it
        this.emptyBlocks = (1 << zeros) - 1 + this.take(zeros);

        return;
      }
    }
  }

  /** Make the numbers more exact by a bit, and add those that were 0 until now (G.1.2.3). */
  private moreBits(numbers: Int16Array, at: number, codes: Codes | undefined): void {
    const { first, last, low } = this.scan;
    const bit = 1 << low;
    const refine = (place: number) => {
      if (this.take(1) && (numbers[place] & bit) === 0) {
        numbers[place] += numbers[place] < 0 ? -bit : bit;
      }
    };
    let i = Math.max(first, 1);

    if (this.emptyBlocks === 0) {
      for (; i <= last; i++) {
        const symbol = this.symbol(codes);
        let zeros = symbol >> 4;
        let value = 0;

        if ((symbol & 15) > 0) {
          value = this.take(1) ? bit : -bit;
        } else if (zeros < 15) {
          this.emptyBlocks = (1 << zeros) + this.take(zeros);
          break;
        }

        for (; i <= last; i++) {
          if (numbers[at + i] !== 0) {
            refine(at + i);
          } else if (zeros-- === 0) {
            break;
          }
        }

        if (value !== 0 && i <= last) {
          numbers[at + i] = value;
        }
      }
    }

    if (this.emptyBlocks > 0) {
      for (; i <= last; i++) {
        if (numbers[at + i] !== 0) {
          refine(at + i);
        }
      }

      this.emptyBlocks--;
    }
  }
}

/** Make the parts gray. */
function blankComponent(
  { across, down, stride, numbers }: Component,
  { width, height, maxAcross, maxDown }: Frame,
  table: Uint16Array = new Uint16Array(BLOCK).fill(1),
  rows: Rows,
): void {
  // How many samples the whole picture would have
  const [wide, high] = [(width * across) / maxAcross, (height * down) / maxDown];
  const count = numbers.length / BLOCK / stride;

  for (let row = 0; row < count; row++) {
    const lines = Array.from({ length: 8 }, (_, i) => {
      // Behind its right and lower side, the picture has copies of the last samples
      const top = Math.min(row * 8 + i, Math.ceil(high) - 1);

      return rows(top / high, (top + 1) / high).map(([from, to]) => [
        Math.max(Math.floor(from * wide), 0),
        to * wide > Math.ceil(wide) - 1 ? stride * 8 : Math.ceil(to * wide),
      ]);
    });
    const spans = lines.flat();
    const from = Math.min(...spans.map(([start]) => start)) >> 3;
    const to = Math.max(0, ...spans.map(([, end]) => end));

    for (let column = from; column * 8 < to; column++) {
      const at = (row * stride + column) * BLOCK;
      const isGone = (x: number, y: number) =>
        lines[y].some(([start, end]) => column * 8 + x >= start && column * 8 + x < end);

      blankBlock(numbers.subarray(at, at + BLOCK), table, isGone);
    }
  }
}

function blankBlock(
  numbers: Int16Array,
  table: Uint16Array,
  isGone: (x: number, y: number) => boolean,
): void {
  const gone = Array.from({ length: BLOCK }, (_, i) => isGone(i & 7, i >> 3));

  if (gone.every(Boolean)) {
    numbers.fill(0);
  }

  if (!gone.some(Boolean) || gone.every(Boolean)) {
    return;
  }

  const waves = new Float64Array(BLOCK);

  ZIGZAG.forEach((place, i) => (waves[place] = numbers[i] * table[i]));

  // Black and white are the ends of what a sample can be, and rounding can go further
  const samples = turn(turn(waves, false), false).map((value, i) =>
    gone[i] ? 0 : Math.min(Math.max(value, -128), 127),
  );
  const changed = turn(turn(samples, true), true);

  ZIGZAG.forEach((place, i) => (numbers[i] = Math.round(changed[place] / table[i])));
}

/** Go from waves to samples along the rows, or back, and exchange rows and columns. */
function turn(from: Float64Array, isBack: boolean): Float64Array {
  const to = new Float64Array(BLOCK);

  for (let row = 0; row < 8; row++) {
    for (let i = 0; i < 8; i++) {
      let sum = 0;

      for (let j = 0; j < 8; j++) {
        sum += from[row * 8 + j] * WAVES[isBack ? i * 8 + j : j * 8 + i];
      }

      to[i * 8 + row] = sum;
    }
  }

  return to;
}

/** What is written: a code of a table, and bits after it */
type Emit = (table: number, symbol: number, size: number, value: number) => void;

function writeFile(
  frame: Frame,
  tables: readonly Uint16Array[],
  kept: readonly Uint8Array[],
): Uint8Array {
  const { width, height, components } = frame;
  const out = new ByteBuffer();
  const segment = (marker: number, ...data: number[]) =>
    out.append(
      Uint8Array.of(0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff, ...data),
    );
  const isExact = tables.some(table => table.some(value => value > 0xff));

  out.append(Uint8Array.of(0xff, 0xd8));
  kept.forEach(part => out.append(part));

  tables.forEach((table, i) => {
    segment(
      0xdb,
      i | (isExact ? 0x10 : 0),
      ...[...table].flatMap(value => (isExact ? [value >> 8, value & 0xff] : [value])),
    );
  });

  // Larger numbers in the tables are only for the extended kind (B.2.4.1)
  segment(
    isExact ? 0xc1 : 0xc0,
    ...[8, height >> 8, height & 0xff, width >> 8, width & 0xff, components.length],
    ...components.flatMap(({ id, across, down, table }) => [id, (across << 4) | down, table]),
  );

  // A unit cannot have more blocks than this (B.2.3)
  const isTogether = components.reduce((sum, { across, down }) => sum + across * down, 0) <= 10;
  const scans = isTogether ? [components] : components.map(component => [component]);

  // The first component is most often how bright it is, and the others are the colors
  const tableOf = (component: Component) => Number(component !== components[0]);
  const writeAll = (scan: readonly Component[], emit: Emit) => {
    const before = scan.map(() => 0);

    forEachUnit(
      frame,
      scan,
      () => {},
      (index, at) => {
        const { numbers } = scan[index];

        writeBlock(numbers, at, before[index], tableOf(scan[index]), emit);
        before[index] = numbers[at];
      },
    );
  };

  for (const scan of scans) {
    const counts = Array.from({ length: 4 }, () => new Uint32Array(256));

    writeAll(scan, (table, symbol) => counts[table][symbol]++);

    const codes = counts.map(shortCodes);

    codes.forEach(({ lengths, symbols }, i) => {
      if (symbols.length > 0) {
        // First those for the mean of a block, and then those for the rest
        segment(0xc4, ((i & 1) << 4) | (i >> 1), ...lengths, ...symbols);
      }
    });

    segment(
      0xda,
      scan.length,
      ...scan.flatMap(component => [component.id, tableOf(component) * 0x11]),
      ...[0, 63, 0],
    );

    const bits = new BitWriter(out);

    writeAll(scan, (table, symbol, size, value) => {
      const { code } = codes[table];

      bits.put(code[symbol] >> 8, code[symbol] & 0xff);
      bits.put(value, size);
    });

    bits.finish();
  }

  out.append(Uint8Array.of(0xff, 0xd9));

  return out.finish();
}

/** Write a block (F.1.2). Tables 0 and 2 are for the mean of a block, 1 and 3 for the rest. */
function writeBlock(
  numbers: Int16Array,
  at: number,
  before: number,
  table: number,
  emit: Emit,
): void {
  const put = (kind: number, zeros: number, value: number) => {
    const size = 32 - Math.clz32(Math.abs(value));

    emit(table * 2 + kind, (zeros << 4) | size, size, value < 0 ? value + (1 << size) - 1 : value);
  };
  let zeros = 0;

  put(0, 0, numbers[at] - before);

  for (let i = 1; i < BLOCK; i++) {
    const value = numbers[at + i];

    if (value === 0) {
      zeros++;
      continue;
    }

    for (; zeros > 15; zeros -= 16) {
      emit(table * 2 + 1, 0xf0, 0, 0);
    }

    put(1, zeros, value);
    zeros = 0;
  }

  if (zeros > 0) {
    emit(table * 2 + 1, 0, 0, 0);
  }
}

/** Find the codes that make the file as small as possible, with at most 16 bits (K.2). */
function shortCodes(counts: Uint32Array): {
  lengths: number[];
  symbols: number[];
  /** By symbol: the code, and in the lower byte how long it is */
  code: Uint32Array;
} {
  const symbols = [...counts.keys()]
    .filter(symbol => counts[symbol] > 0)
    .sort((a, b) => counts[b] - counts[a] || a - b);
  // One more, because no code can have only ones. It is the rarest
  let groups = [...symbols.map(symbol => counts[symbol]), 0.5].map((count, i) => ({
    count,
    members: [i],
  }));
  const depths = groups.map(() => 0);

  while (groups.length > 1) {
    groups.sort((a, b) => b.count - a.count);

    const [first, second] = groups.splice(-2);
    const members = [...first.members, ...second.members];

    members.forEach(member => depths[member]++);
    groups = [...groups, { count: first.count + second.count, members }];
  }

  const lengths = Array.from({ length: Math.max(16, ...depths) + 1 }, () => 0);

  depths.forEach(depth => lengths[depth]++);

  // Two codes that are too long become shorter, and one that is shorter gets longer for that (figure K.3)
  for (let length = lengths.length - 1; length > 16; length--) {
    while (lengths[length] > 0) {
      let shorter = length - 2;

      while (lengths[shorter] === 0) {
        shorter--;
      }

      lengths[length] -= 2;
      lengths[length - 1]++;
      lengths[shorter + 1] += 2;
      lengths[shorter]--;
    }
  }

  const code = new Uint32Array(256);
  const used = lengths.slice(1, 17);

  // Take away the one that was added
  if (symbols.length > 0) {
    used[used.findLastIndex(count => count > 0)]--;
  } else {
    used.fill(0);
  }

  let next = 0;
  let at = 0;

  for (const [i, count] of used.entries()) {
    for (let left = count; left > 0; left--) {
      code[symbols[at++]] = (next++ << 8) | (i + 1);
    }

    next *= 2;
  }

  return { lengths: used, symbols, code };
}

class BitWriter {
  private bits = 0;
  private count = 0;

  constructor(private readonly out: ByteBuffer) {}

  put(value: number, size: number): void {
    this.bits = (this.bits << size) | value;
    this.count += size;

    while (this.count >= 8) {
      this.count -= 8;

      const byte = (this.bits >>> this.count) & 0xff;

      this.out.push(byte);

      if (byte === 0xff) {
        // So that nobody takes it for a marker
        this.out.push(0);
      }
    }
  }

  finish(): void {
    if (this.count > 0) {
      this.put((1 << (8 - this.count)) - 1, 8 - this.count);
    }
  }
}
