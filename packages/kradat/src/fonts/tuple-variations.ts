/**
 * How the points of glyphs move in variable fonts, and other long lists of numbers.
 * https://learn.microsoft.com/typography/opentype/spec/otvarcommonformats#tuple-variation-store
 */

import { PdfError } from "../syntax/errors";
import { Binary } from "./binary";
import { f2dot14, type Location, weightAt } from "./variations";

/** One of the changes of a list, for the numbers that it is about */
export interface TupleChange {
  /** How much it counts, from 0 to 1 */
  weight: number;
  /** Which numbers change. Undefined for all of them */
  indices: number[] | undefined;
  /** By how much, in the same order. One list for each direction */
  deltas: Float64Array[];
}

export interface TupleSource {
  /** What has the headers and the data */
  data: Binary;
  /** Where the number of changes is in it */
  start: number;
  /** Peaks that several lists share */
  shared: Binary;
  location: Location;
  /** How many numbers the list has */
  size: number;
  /** 2 if each of them goes to the right and up */
  directions: 1 | 2;
}

const HAS_SHARED_POINTS = 0x8000;
const HAS_PEAK = 0x8000;
const HAS_RANGE = 0x4000;
const HAS_POINTS = 0x2000;

/** How many numbers damaged fonts can change in one glyph. Real ones are far from this */
const MAX_CHANGES = 1 << 26;

/** The changes that count at a location. */
export function readChanges(source: TupleSource): TupleChange[] {
  const { data, start, shared, location, size, directions } = source;
  const axes = location.length;
  const count = data.u16(start) & 0x0fff;
  const changes: TupleChange[] = [];
  let header = start + 4;
  let at = data.u16(start + 2);
  let sharedPoints: number[] | undefined;

  if (count * size > MAX_CHANGES) {
    throw new PdfError("invalid-file", "The font file is damaged: a glyph has too many changes");
  }

  if (data.u16(start) & HAS_SHARED_POINTS) {
    ({ points: sharedPoints, end: at } = readPoints(data, at, size));
  }

  for (let i = 0; i < count && header < data.length; i++) {
    const length = data.u16(header);
    const flags = data.u16(header + 2);

    header += 4;

    const peak = flags & HAS_PEAK ? data.part(header) : shared.part((flags & 0x0fff) * axes * 2);

    header += flags & HAS_PEAK ? axes * 2 : 0;

    const range = flags & HAS_RANGE ? data.part(header) : undefined;

    header += range ? axes * 4 : 0;

    const weight = weightOf(peak, range, location);

    if (weight !== 0) {
      const part = data.part(at, length);
      const own = flags & HAS_POINTS ? readPoints(part, 0, size) : undefined;
      const indices = own ? own.points : sharedPoints;
      const reader = new DeltaReader(part, own?.end ?? 0);

      changes.push({
        weight,
        indices,
        deltas: Array.from({ length: directions }, () => reader.read(indices?.length ?? size)),
      });
    }

    at += length;
  }

  return changes;
}

function weightOf(peaks: Binary, range: Binary | undefined, location: Location): number {
  let weight = 1;

  for (let axis = 0; axis < location.length && weight; axis++) {
    const peak = f2dot14(peaks, axis * 2);

    weight *= weightAt(
      location[axis],
      range ? f2dot14(range, axis * 2) : Math.min(peak, 0),
      peak,
      range ? f2dot14(range, (location.length + axis) * 2) : Math.max(peak, 0),
    );
  }

  return weight;
}

/** Numbers of points in order, each as the step from the one before. Undefined means all points. */
function readPoints(
  data: Binary,
  start: number,
  size: number,
): { points: number[] | undefined; end: number } {
  let at = start + 1;
  let count = data.u8(start);

  if (count === 0) {
    return { points: undefined, end: at };
  }

  if (count & 0x80) {
    count = ((count & 0x7f) << 8) | data.u8(at++);
  }

  const points: number[] = [];
  let point = 0;

  while (points.length < count && at < data.length) {
    const control = data.u8(at++);
    const isLong = (control & 0x80) !== 0;

    for (let i = 0; i <= (control & 0x7f) && points.length < count; i++) {
      point += isLong ? data.u16(at) : data.u8(at);
      at += isLong ? 2 : 1;
      points.push(point < size ? point : size);
    }
  }

  return { points, end: at };
}

class DeltaReader {
  constructor(
    private readonly data: Binary,
    private at: number,
  ) {}

  read(count: number): Float64Array {
    const { data } = this;
    const deltas = new Float64Array(count);

    for (let i = 0; i < count && this.at < data.length;) {
      const control = data.u8(this.at++);
      const end = Math.min(i + (control & 0x3f) + 1, count);

      if (control & 0x80) {
        // They stay 0
        i = end;
      } else if (control & 0x40) {
        for (; i < end; i++, this.at += 2) {
          deltas[i] = data.i16(this.at);
        }
      } else {
        for (; i < end; i++) {
          deltas[i] = data.i8(this.at++);
        }
      }
    }

    return deltas;
  }
}
