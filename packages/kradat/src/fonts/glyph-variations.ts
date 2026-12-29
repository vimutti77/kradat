/**
 * TrueType outlines at a place between the looks of a variable font.
 * https://learn.microsoft.com/typography/opentype/spec/gvar
 */

import { ByteBuffer } from "../syntax/bytes";
import { Binary, u16 } from "./binary";
import { type Component, componentsOf, HAS_METRICS, HAS_WORDS, IS_OFFSET } from "./truetype-subset";
import { readChanges, type TupleChange } from "./tuple-variations";
import type { Location } from "./variations";

/** Flags of the points of an outline */
const ON_CURVE = 0x01;
const SHORT_X = 0x02;
const SHORT_Y = 0x04;
const REPEAT = 0x08;
/** For a short step, whether it is positive. For others, whether there is none */
const SAME_X = 0x10;
const SAME_Y = 0x20;
const OVERLAP = 0x40;

export interface VariedGlyph {
  data: Uint8Array;
  /** Where the glyph starts and ends, which moves like its points */
  left: number;
  right: number;
}

/** Points of a glyph, with those behind them that say where it starts and ends */
interface Points {
  x: Float64Array;
  y: Float64Array;
  /** The last point of each outline */
  ends: number[];
}

/** What a glyph needs from the font */
export interface GlyphSource {
  gvar: Binary;
  location: Location;
  glyph: number;
  /** The usual look */
  data: Uint8Array;
  advance: number;
  leftBearing: number;
  /** Another glyph at the same place. Undefined if too many of them are inside of each other */
  part: (glyph: number) => VariedGlyph | undefined;
}

/** Points that say where a glyph starts and ends, in both directions of writing */
const PHANTOMS = 4;

export function varyGlyph(source: GlyphSource): VariedGlyph {
  const data = new Binary(source.data);
  const outlines = data.i16(0);

  return outlines < 0
    ? varyComposite(source, data)
    : outlines > 0
      ? varySimple(source, data, outlines)
      : varyEmpty(source);
}

/** Such as a space: only its width changes */
function varyEmpty(source: GlyphSource): VariedGlyph {
  const points = { x: new Float64Array(PHANTOMS), y: new Float64Array(PHANTOMS), ends: [] };

  points.x[1] = source.advance;
  movePoints(source, points);

  return { data: new Uint8Array(0), left: points.x[0], right: points.x[1] };
}

function varySimple(source: GlyphSource, data: Binary, outlines: number): VariedGlyph {
  const { points, flags, hints } = readOutlines(data, outlines);
  const { x, y, ends } = points;
  const start = data.i16(2) - source.leftBearing;
  const count = flags.length;

  x[count] = start;
  x[count + 1] = start + source.advance;
  movePoints(source, points);

  const out = new ByteBuffer(data.length + 64);
  const steps = [new ByteBuffer(count * 2), new ByteBuffer(count * 2)];
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  const last = [0, 0];
  let repeats = 0;
  let before = -1;

  out.append(new Uint8Array(10));
  out.append(Uint8Array.from(ends.flatMap(u16)));
  out.append(Uint8Array.from(u16(hints.length)));
  out.append(hints);

  for (let point = 0; point < count; point++) {
    let flag = flags[point] & (ON_CURVE | OVERLAP);

    for (const [axis, values] of [x, y].entries()) {
      const value = Math.round(values[point]);
      const step = value - last[axis];
      const [short, same] = axis ? [SHORT_Y, SAME_Y] : [SHORT_X, SAME_X];

      box[axis] = Math.min(box[axis], value);
      box[axis + 2] = Math.max(box[axis + 2], value);
      last[axis] = value;

      if (step === 0) {
        flag |= same;
      } else if (Math.abs(step) < 256) {
        flag |= step > 0 ? short | same : short;
        steps[axis].push(Math.abs(step));
      } else {
        steps[axis].append(Uint8Array.from(u16(step)));
      }
    }

    if (flag === before && repeats < 255) {
      repeats++;
    } else {
      finishFlag(out, before, repeats);
      before = flag;
      repeats = 0;
    }
  }

  finishFlag(out, before, repeats);
  out.append(steps[0].finish());
  out.append(steps[1].finish());

  const bytes = out.finish().slice();

  bytes.set([outlines, ...box].flatMap(u16));

  return { data: bytes, left: x[count], right: x[count + 1] };
}

function finishFlag(out: ByteBuffer, flag: number, repeats: number): void {
  if (flag >= 0) {
    out.push(repeats ? flag | REPEAT : flag);

    if (repeats) {
      out.push(repeats);
    }
  }
}

/** A glyph that is made of others: they move as a whole */
function varyComposite(source: GlyphSource, data: Binary): VariedGlyph {
  const parts = componentsOf(data);
  const count = parts.length;
  const points = {
    x: new Float64Array(count + PHANTOMS),
    y: new Float64Array(count + PHANTOMS),
    ends: [],
  };
  const start = data.i16(2) - source.leftBearing;

  for (const [i, part] of parts.entries()) {
    points.x[i] = part.x;
    points.y[i] = part.y;
  }

  points.x[count] = start;
  points.x[count + 1] = start + source.advance;
  movePoints(source, points);

  const out = new ByteBuffer(data.length + count * 2);
  let end = 10;

  out.append(new Uint8Array(10));

  for (const [i, part] of parts.entries()) {
    if (part.flags & IS_OFFSET) {
      part.x = Math.round(points.x[i]);
      part.y = Math.round(points.y[i]);
      out.append(
        Uint8Array.from([part.flags | HAS_WORDS, part.glyph, part.x, part.y].flatMap(u16)),
      );
      out.append(data.bytes.subarray(part.matrixAt, part.end));
    } else {
      // It is where a point of it meets another one
      out.append(data.bytes.subarray(end, part.end));
    }

    ({ end } = part);
  }

  // Hints
  out.append(data.bytes.subarray(end));

  const bytes = out.finish().slice();
  const glyphs = parts.map(({ glyph }) => source.part(glyph));
  const box = boxOfParts(parts, glyphs);
  const owner = glyphs[parts.findLastIndex(({ flags }) => flags & HAS_METRICS)];

  bytes.set(data.bytes.subarray(0, 10));

  if (box) {
    bytes.set(box.flatMap(u16), 2);
  }

  return {
    data: bytes,
    left: owner?.left ?? points.x[count],
    right: owner?.right ?? points.x[count + 1],
  };
}

/** The box around all parts, or undefined if only drawing them tells where they are. */
function boxOfParts(
  parts: readonly Component[],
  glyphs: ReadonlyArray<VariedGlyph | undefined>,
): number[] | undefined {
  const all = [Infinity, Infinity, -Infinity, -Infinity];

  for (const [i, { flags, x, y, matrix }] of parts.entries()) {
    const data = new Binary(glyphs[i]?.data ?? new Uint8Array(0));
    const box = data.length ? [2, 4, 6, 8].map(at => data.i16(at)) : undefined;

    if (!(flags & IS_OFFSET)) {
      return undefined;
    }

    for (const cornerX of box ? [box[0], box[2]] : []) {
      for (const cornerY of [box![1], box![3]]) {
        const cornerAt = [
          matrix[0] * cornerX + matrix[2] * cornerY + x,
          matrix[1] * cornerX + matrix[3] * cornerY + y,
        ];

        for (const [axis, value] of cornerAt.entries()) {
          all[axis] = Math.min(all[axis], Math.floor(value));
          all[axis + 2] = Math.max(all[axis + 2], Math.ceil(value));
        }
      }
    }
  }

  return all[0] <= all[2] ? all : [0, 0, 0, 0];
}

/** Move the points by all changes that count here. */
function movePoints({ gvar, glyph, location }: GlyphSource, points: Points): void {
  const { x, y } = points;
  const moved = [new Float64Array(x.length), new Float64Array(x.length)];

  for (const change of changesOf(gvar, glyph, location, x.length)) {
    const { weight, indices, deltas } = change;

    for (const [axis, values] of [x, y].entries()) {
      const all = indices ? spread(change, deltas[axis], values, points.ends) : deltas[axis];

      for (let i = 0; i < all.length; i++) {
        moved[axis][i] += all[i] * weight;
      }
    }
  }

  for (let i = 0; i < x.length; i++) {
    x[i] += moved[0][i];
    y[i] += moved[1][i];
  }
}

function changesOf(gvar: Binary, glyph: number, location: Location, size: number): TupleChange[] {
  const isLong = gvar.u16(14) & 1;
  const offset = (index: number) =>
    isLong ? gvar.u32(20 + index * 4) : gvar.u16(20 + index * 2) * 2;
  const [start, end] = [offset(glyph), offset(glyph + 1)];

  if (glyph >= gvar.u16(12) || end <= start || gvar.u16(4) !== location.length) {
    return [];
  }

  return readChanges({
    data: gvar.part(gvar.u32(16) + start, end - start),
    start: 0,
    shared: gvar.part(gvar.u32(8), gvar.u16(6) * location.length * 2),
    location,
    size,
    directions: 2,
  });
}

/** Points without a change of their own go along with those next to them on the same outline. */
function spread(
  { indices }: TupleChange,
  deltas: Float64Array,
  values: Float64Array,
  ends: readonly number[],
): Float64Array {
  const all = new Float64Array(values.length);
  const isGiven = new Uint8Array(values.length);

  for (const [i, index] of indices!.entries()) {
    if (index < all.length) {
      all[index] = deltas[i];
      isGiven[index] = 1;
    }
  }

  let start = 0;

  for (const end of ends) {
    const given: number[] = [];

    for (let i = start; i <= end; i++) {
      if (isGiven[i]) {
        given.push(i);
      }
    }

    for (const [i, from] of given.entries()) {
      const to = given[(i + 1) % given.length];

      // Around the outline, up to the next one that is given
      for (let point = from + 1; ; point++) {
        if (point > end) {
          point = start;
        }

        if (point === to) {
          break;
        }

        all[point] = between(values[point], values[from], values[to], all[from], all[to]);
      }
    }

    start = end + 1;
  }

  return all;
}

/** How a point moves that is between two others, or next to them. */
function between(
  value: number,
  from: number,
  to: number,
  fromDelta: number,
  toDelta: number,
): number {
  if (from === to) {
    return fromDelta === toDelta ? fromDelta : 0;
  }

  const [low, high, lowDelta, highDelta] =
    from < to ? [from, to, fromDelta, toDelta] : [to, from, toDelta, fromDelta];

  return value <= low
    ? lowDelta
    : value >= high
      ? highDelta
      : lowDelta + ((highDelta - lowDelta) * (value - low)) / (high - low);
}

/** The points of a glyph that is not made of others. */
export function readOutlines(
  data: Binary,
  outlines: number,
): { points: Points; flags: Uint8Array; hints: Uint8Array } {
  const ends: number[] = [];

  for (let i = 0; i < outlines; i++) {
    // Always after the one before, also in damaged fonts
    ends.push(Math.max(data.u16(10 + i * 2), ends.at(-1) ?? 0));
  }

  const count = ends[outlines - 1] + 1;
  const hintsAt = 10 + outlines * 2;
  const flagsAt = hintsAt + 2 + data.u16(hintsAt);
  const flags = new Uint8Array(count);
  let at = flagsAt;

  for (let i = 0; i < count;) {
    const flag = data.u8(at++);
    const end = Math.min(i + 1 + (flag & REPEAT ? data.u8(at++) : 0), count);

    flags.fill(flag, i, end);
    i = end;
  }

  const read = (short: number, same: number) => {
    const values = new Float64Array(count + PHANTOMS);
    let value = 0;

    for (let i = 0; i < count; i++) {
      if (flags[i] & short) {
        value += flags[i] & same ? data.u8(at) : -data.u8(at);
        at++;
      } else if (!(flags[i] & same)) {
        value += data.i16(at);
        at += 2;
      }

      values[i] = value;
    }

    return values;
  };
  const x = read(SHORT_X, SAME_X);
  const y = read(SHORT_Y, SAME_Y);

  return { points: { x, y, ends }, flags, hints: data.bytes.subarray(hintsAt + 2, flagsAt) };
}
