/** Puts the outlines of a TrueType font together again. WOFF2 has each kind of number in a list of its own (5.1). */

import { ByteReader, ByteWriter } from "./bytes";
import { damaged } from "./errors";

/** The tables `glyf` and `loca` */
export interface Outlines {
  glyphs: Uint8Array;
  /** Where each glyph starts, and where the last one ends */
  places: Uint8Array;
}

/** What is said about each point in a font (https://learn.microsoft.com/typography/opentype/spec/glyf) */
const ON_CURVE = 0x01;
const SHORT_X = 0x02;
const SHORT_Y = 0x04;
const REPEAT = 0x08;
/** With a short step, whether it is positive. Otherwise, whether there is none */
const SAME_X = 0x10;
const SAME_Y = 0x20;
const OVERLAP = 0x40;

/** The same for glyphs that are made of others */
const WORDS = 0x0001;
const SCALE = 0x0008;
const MORE = 0x0020;
const TWO_SCALES = 0x0040;
const MATRIX = 0x0080;
const INSTRUCTIONS = 0x0100;

/** For glyphs that are made of others, instead of the number of lines around them */
const COMPOSITE = -1;

/** A place that takes two bytes is half of what it means */
const MAX_SHORT_PLACE = 0x1fffe;
const MAX_POINTS = 0xffff;

type Box = readonly [left: number, bottom: number, right: number, top: number];

/** The lists, in the order in which they are in the table */
interface Lists {
  contours: ByteReader;
  points: ByteReader;
  flags: ByteReader;
  steps: ByteReader;
  composites: ByteReader;
  boxes: ByteReader;
  instructions: ByteReader;
}

/** Put a table with outlines together. */
export function readOutlines(table: Uint8Array): Outlines {
  const reader = new ByteReader(table);

  reader.u16();

  const hasOverlaps = (reader.u16() & 1) !== 0;
  const count = reader.u16();
  const isLong = reader.u16() !== 0;
  const sizes = Array.from({ length: 7 }, () => reader.u32());
  const [contours, points, flags, steps, composites, boxes, instructions] = sizes.map(size =>
    reader.part(size),
  );
  const lists = { contours, points, flags, steps, composites, boxes, instructions };
  const hasBox = readBits(boxes, Math.ceil(count / 32) * 4);
  const overlaps = hasOverlaps ? readBits(reader, Math.ceil(count / 8)) : () => false;
  const [, pointsSize, flagsSize, , compositesSize, , instructionsSize] = sizes;
  // The most that all of it can take: what each glyph has, the ends of lines, points, and the rest as it is
  const glyphs = new ByteWriter(
    new ArrayBuffer(
      count * 16 + pointsSize * 2 + flagsSize * 5 + compositesSize + instructionsSize,
    ),
  );
  const places = new ByteWriter(new ArrayBuffer((count + 1) * (isLong ? 4 : 2)));
  const pointList = new PointList();
  const addPlace = (): void => {
    if (isLong) {
      places.u32(glyphs.length);
    } else if (glyphs.length <= MAX_SHORT_PLACE) {
      places.u16(glyphs.length / 2);
    } else {
      throw damaged("has more outlines than it says");
    }
  };

  for (let glyph = 0; glyph < count; glyph++) {
    const contourCount = contours.i16();
    const box = hasBox(glyph) ? readBox(boxes) : undefined;

    addPlace();

    if (contourCount === 0) {
      continue;
    }

    glyphs.u16(contourCount);

    if (contourCount > 0) {
      const ends = pointList.read(lists, contourCount);

      writeBox(glyphs, box ?? pointList.box);
      ends.forEach(end => glyphs.u16(end));
      writeInstructions(glyphs, lists);
      pointList.write(glyphs, overlaps(glyph));
    } else {
      // Its box takes knowing the other ones, so it always has to be there
      if (contourCount !== COMPOSITE || !box) {
        throw damaged();
      }

      writeBox(glyphs, box);

      if (copyParts(composites, glyphs)) {
        writeInstructions(glyphs, lists);
      }
    }

    glyphs.align(isLong ? 4 : 2);
  }

  addPlace();

  return { glyphs: glyphs.data.subarray(0, glyphs.length), places: places.data };
}

/** Says for each glyph if its bit is set. The first one is the highest */
function readBits(reader: ByteReader, size: number): (glyph: number) => boolean {
  const bits = reader.bytes(size);

  return glyph => (bits[glyph >> 3] & (0x80 >> (glyph & 7))) !== 0;
}

const readBox = (reader: ByteReader): Box => [
  reader.i16(),
  reader.i16(),
  reader.i16(),
  reader.i16(),
];

const writeBox = (glyphs: ByteWriter, box: Box): void => box.forEach(value => glyphs.u16(value));

function writeInstructions(glyphs: ByteWriter, { steps, instructions }: Lists): void {
  const length = steps.short();

  glyphs.u16(length);
  glyphs.bytes(instructions.bytes(length));
}

/** Copy the parts of a glyph that is made of others. Says if there are instructions behind them. */
function copyParts(composites: ByteReader, glyphs: ByteWriter): boolean {
  let hasInstructions = false;
  let flags = MORE;

  while ((flags & MORE) !== 0) {
    flags = composites.u16();
    hasInstructions ||= (flags & INSTRUCTIONS) !== 0;
    glyphs.u16(flags);

    // Which glyph it is, where it goes, and its size
    const place = (flags & WORDS) === 0 ? 2 : 4;
    const size =
      (flags & SCALE) !== 0 ? 2 : (flags & TWO_SCALES) !== 0 ? 4 : (flags & MATRIX) !== 0 ? 8 : 0;

    glyphs.bytes(composites.bytes(2 + place + size));
  }

  return hasInstructions;
}

/** The points of a glyph. It is used again for the next one, because fonts have so many. */
class PointList {
  private count = 0;
  private xs = new Int32Array(256);
  private ys = new Int32Array(256);
  private curves = new Uint8Array(256);

  /** What is around all points */
  get box(): Box {
    let [x, y] = [0, 0];
    let [left, bottom, right, top] = [Infinity, Infinity, -Infinity, -Infinity];

    for (let i = 0; i < this.count; i++) {
      x += this.xs[i];
      y += this.ys[i];
      left = Math.min(left, x);
      bottom = Math.min(bottom, y);
      right = Math.max(right, x);
      top = Math.max(top, y);
    }

    return this.count === 0 ? [0, 0, 0, 0] : [left, bottom, right, top];
  }

  /** Read the points of so many lines. Gives the last point of each line. */
  read({ points, flags, steps }: Lists, contourCount: number): number[] {
    const ends: number[] = [];

    this.count = 0;

    for (let i = 0; i < contourCount; i++) {
      this.count += points.short();
      ends.push(this.count - 1);
    }

    if (this.count > MAX_POINTS) {
      throw damaged();
    }

    if (this.count > this.xs.length) {
      this.xs = new Int32Array(this.count);
      this.ys = new Int32Array(this.count);
      this.curves = new Uint8Array(this.count);
    }

    for (const [i, flag] of flags.bytes(this.count).entries()) {
      this.curves[i] = flag < 0x80 ? ON_CURVE : 0;
      this.readStep(i, flag & 0x7f, steps);
    }

    return ends;
  }

  /** Read how far it is from the last point to this one, in one to four bytes (5.2). */
  private readStep(i: number, kind: number, steps: ByteReader): void {
    let [x, y] = [0, 0];

    if (kind < 10) {
      y = steps.u8() + ((kind >> 1) << 8);
    } else if (kind < 20) {
      x = steps.u8() + (((kind - 10) >> 1) << 8);
    } else if (kind < 84) {
      const both = steps.u8();

      x = 1 + ((kind - 20) & 0x30) + (both >> 4);
      y = 1 + (((kind - 20) & 0x0c) << 2) + (both & 0x0f);
    } else if (kind < 120) {
      x = 1 + (Math.floor((kind - 84) / 12) << 8) + steps.u8();
      y = 1 + ((((kind - 84) % 12) >> 2) << 8) + steps.u8();
    } else if (kind < 124) {
      const start = steps.u16();
      const end = steps.u8();

      x = start >> 4;
      y = ((start & 0x0f) << 8) | end;
    } else {
      x = steps.u16();
      y = steps.u16();
    }

    // The lowest bits are the signs. For up or down only, there is just one
    const isUp = kind < 10 ? (kind & 1) !== 0 : (kind & 2) !== 0;

    this.xs[i] = (kind & 1) === 0 ? -x : x;
    this.ys[i] = isUp ? y : -y;
  }

  /** Write them as fonts have them: first what kind of points they are, and then the steps. */
  write(glyphs: ByteWriter, hasOverlap: boolean): void {
    let last = -1;
    let repeated = 0;

    for (let i = 0; i < this.count; i++) {
      const flag =
        this.curves[i] |
        kindOf(this.xs[i], SHORT_X, SAME_X) |
        kindOf(this.ys[i], SHORT_Y, SAME_Y) |
        (hasOverlap && i === 0 ? OVERLAP : 0);

      if (flag === last && repeated < 255) {
        if (repeated === 0) {
          glyphs.data[glyphs.length - 1] |= REPEAT;
          glyphs.length++;
        }

        glyphs.data[glyphs.length - 1] = ++repeated;
      } else {
        glyphs.u8(flag);
        last = flag;
        repeated = 0;
      }
    }

    writeSteps(glyphs, this.xs, this.count);
    writeSteps(glyphs, this.ys, this.count);
  }
}

const kindOf = (step: number, short: number, same: number): number => {
  if (step === 0) {
    return same;
  }

  return Math.abs(step) > 0xff ? 0 : step > 0 ? short | same : short;
};

function writeSteps(glyphs: ByteWriter, steps: Int32Array, count: number): void {
  for (let i = 0; i < count; i++) {
    const step = steps[i];

    if (step === 0) {
      continue;
    }

    if (Math.abs(step) > 0xff) {
      glyphs.u16(step);
    } else {
      glyphs.u8(Math.abs(step));
    }
  }
}
