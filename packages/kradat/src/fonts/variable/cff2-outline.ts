/**
 * Turns outlines of CFF2 fonts into those of CFF fonts, at one place between the looks of the font.
 * https://learn.microsoft.com/typography/opentype/spec/cff2charstr
 */

import { ByteBuffer } from "../../syntax/bytes";
import { u16 } from "../binary";
import { BoundingBox } from "./box";
import { damaged } from "./errors";
import type { WorkLimit } from "./work-limit";

/** Those of two bytes have 0x0c00 added. */
export const Op = {
  HStem: 1,
  VStem: 3,
  VMoveTo: 4,
  RLineTo: 5,
  HLineTo: 6,
  VLineTo: 7,
  RRCurveTo: 8,
  CallSubr: 10,
  Escape: 12,
  /** Only in the older format */
  EndChar: 14,
  /** Only in CFF2, as the next one */
  VariationIndex: 15,
  Blend: 16,
  HStemHm: 18,
  HintMask: 19,
  CntrMask: 20,
  RMoveTo: 21,
  HMoveTo: 22,
  VStemHm: 23,
  RCurveLine: 24,
  RLineCurve: 25,
  VVCurveTo: 26,
  HHCurveTo: 27,
  ShortInt: 28,
  CallGlobalSubr: 29,
  VHCurveTo: 30,
  HVCurveTo: 31,
  HFlex: 0x0c22,
  Flex: 0x0c23,
  HFlex1: 0x0c24,
  Flex1: 0x0c25,
} as const;

export interface OutlineSource {
  /** Subroutines of the whole font, and those of the group that the glyph belongs to */
  global: readonly Uint8Array[];
  local: readonly Uint8Array[];
  /** Which part of the variations the outline uses, if it does not say so itself */
  index: number;
  /** How much each change of a part counts */
  weightsOf: (index: number) => readonly number[];
  limit: WorkLimit;
  /** Gets all points of the outline */
  box: BoundingBox;
}

/** The limit of the format is 10. Damaged fonts can call themselves */
const MAX_DEPTH = 10;
/** How many bytes of an outline are read, with those of its subroutines. The format has 65,535 at most */
const MAX_LENGTH = 1024 * 1024;
/** How many numbers an operator can have in the older format. In CFF2 there are ten times as many */
const MAX_NUMBERS = 48;

/** Numbers of subroutines are stored less this, so that more of them fit into one byte */
const bias = (count: number): number => (count < 1240 ? 107 : count < 33900 ? 1131 : 32768);

/**
 * Add the changes to numbers of CFF2. The stack has the numbers, the changes of each of them, and how
 * many numbers there are.
 */
export function blend(stack: number[], weights: readonly number[]): void {
  const count = stack.pop() ?? 0;
  const start = stack.length - count * (weights.length + 1);

  if (start < 0 || count < 0) {
    // The font is damaged
    return;
  }

  for (let i = 0; i < count; i++) {
    for (const [change, weight] of weights.entries()) {
      stack[start + i] += stack[start + count + i * weights.length + change] * weight;
    }
  }

  stack.length = start + count;
}

/** @param width The older format has the width of a glyph in its outline */
export function convertOutline(
  charstring: Uint8Array,
  width: number,
  source: OutlineSource,
): Uint8Array {
  const { global, local, weightsOf, limit } = source;
  const out = new OutlineWriter(width, source.box);
  const stack: number[] = [];
  let weights = weightsOf(source.index);
  let left = MAX_LENGTH;

  const run = (code: Uint8Array, depth: number): void => {
    limit.spend(code.length + 1);
    left -= code.length + 1;

    if (left < 0) {
      throw damaged("an outline is too long");
    }

    for (let at = 0; at < code.length;) {
      const op = code[at++];
      const next = code[at] ?? 0;

      if (op === Op.ShortInt) {
        stack.push(((next << 24) | ((code[at + 1] ?? 0) << 16)) >> 16);
        at += 2;
      } else if (op === 255) {
        // 16 bits before and after the point
        const bits = (next << 24) | (code[at + 1] << 16) | (code[at + 2] << 8) | code[at + 3];

        stack.push(bits / 0x10000);
        at += 4;
      } else if (op >= 251) {
        stack.push(-(op - 251) * 256 - next - 108);
        at++;
      } else if (op >= 247) {
        stack.push((op - 247) * 256 + next + 108);
        at++;
      } else if (op >= 32) {
        stack.push(op - 139);
      } else if (op === Op.CallSubr || op === Op.CallGlobalSubr) {
        const list = op === Op.CallSubr ? local : global;
        const subr = list[(stack.pop() ?? 0) + bias(list.length)];

        if (subr && depth < MAX_DEPTH) {
          run(subr, depth + 1);
        }
      } else if (op === Op.VariationIndex) {
        weights = weightsOf(stack.pop() ?? 0);
      } else if (op === Op.Blend) {
        blend(stack, weights);
      } else if (op === Op.HintMask || op === Op.CntrMask) {
        // Vertical stems right before a mask have no operator of their own
        out.stems(true, stack.splice(0));

        const size = (out.stemCount + 7) >> 3;

        out.mask(op, code.subarray(at, at + size));
        at += size;
      } else {
        draw(out, op === Op.Escape ? 0x0c00 + (code[at++] ?? 0) : op, stack.splice(0));
      }
    }
  };

  run(charstring, 0);

  return out.finish();
}

/** All operators that take everything from the stack. Damaged outlines can have too few numbers */
function draw(out: OutlineWriter, op: number, n: number[]): void {
  const number = (index: number): number => n[index] ?? 0;
  const lines = (start: number, end: number) => {
    for (let i = start; i + 2 <= end; i += 2) {
      out.line(n[i], n[i + 1]);
    }
  };
  const curves = (start: number, end: number) => {
    for (let i = start; i + 6 <= end; i += 6) {
      out.curve(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5]);
    }
  };
  /** Curves that begin and end in a direction of the page */
  const straight = (start: number, isFlat: (curve: number) => [begin: boolean, end: boolean]) => {
    for (let i = start, curve = 0; i + 4 <= n.length; i += 4, curve++) {
      const [begin, end] = isFlat(curve);
      // What the first or the last one has besides
      const more = n.length - i === 5 ? n[i + 4] : 0;
      const first = i === start && start ? n[0] : 0;

      out.curve(
        ...(begin ? ([n[i], first] as const) : ([first, n[i]] as const)),
        n[i + 1],
        n[i + 2],
        ...(end ? ([n[i + 3], more] as const) : ([more, n[i + 3]] as const)),
      );
    }
  };

  switch (op) {
    case Op.HStem:
    case Op.HStemHm:
      out.stems(false, n);
      break;
    case Op.VStem:
    case Op.VStemHm:
      out.stems(true, n);
      break;
    case Op.RMoveTo:
      out.move(number(0), number(1));
      break;
    case Op.HMoveTo:
      out.move(number(0), 0);
      break;
    case Op.VMoveTo:
      out.move(0, number(0));
      break;
    case Op.RLineTo:
      lines(0, n.length);
      break;
    case Op.HLineTo:
    case Op.VLineTo:
      for (const [i, step] of n.entries()) {
        const isFlat = (i % 2 === 0) === (op === Op.HLineTo);

        out.line(isFlat ? step : 0, isFlat ? 0 : step);
      }

      break;
    case Op.RRCurveTo:
      curves(0, n.length);
      break;
    case Op.RCurveLine:
      curves(0, n.length - 2);
      lines(Math.max(n.length - 2, 0), n.length);
      break;
    case Op.RLineCurve:
      lines(0, n.length - 6);
      curves(Math.max(n.length - 6, 0), n.length);
      break;
    case Op.HHCurveTo:
      straight(n.length % 4 === 1 ? 1 : 0, () => [true, true]);
      break;
    case Op.VVCurveTo:
      straight(n.length % 4 === 1 ? 1 : 0, () => [false, false]);
      break;
    case Op.HVCurveTo:
      straight(0, curve => [curve % 2 === 0, curve % 2 === 1]);
      break;
    case Op.VHCurveTo:
      straight(0, curve => [curve % 2 === 1, curve % 2 === 0]);
      break;
    case Op.HFlex:
      out.curve(number(0), 0, number(1), number(2), number(3), 0);
      out.curve(number(4), 0, number(5), -number(2), number(6), 0);
      break;
    case Op.Flex:
      curves(0, 12);
      break;
    case Op.HFlex1:
      out.curve(number(0), number(1), number(2), number(3), number(4), 0);
      out.curve(
        ...([number(5), 0, number(6), number(7), number(8)] as const),
        -(number(1) + number(3) + number(7)),
      );
      break;
    case Op.Flex1: {
      const [x, y] = [0, 1].map(axis =>
        [0, 2, 4, 6, 8].reduce((sum, i) => sum + number(i + axis), 0),
      );
      const isFlat = Math.abs(x) > Math.abs(y);

      curves(0, 6);
      out.curve(
        ...([number(6), number(7), number(8), number(9)] as const),
        ...(isFlat ? ([number(10), -y] as const) : ([-x, number(10)] as const)),
      );
      break;
    }
  }
}

/** Steps of a line, or of a curve from its start to both handles and its end */
type Segment = readonly number[];

/** Whether a step goes to the side (0) or up and down (1). Undefined for all others */
const directionOf = (x: number, y: number): 0 | 1 | undefined =>
  y === 0 ? 0 : x === 0 ? 1 : undefined;

/**
 * Writes an outline with whole numbers. Every point is rounded where it is, and not the steps between
 * them, because these would move the points at the end further and further away.
 */
class OutlineWriter {
  /** How many stems there are. Masks have a bit for each */
  stemCount = 0;

  private readonly out = new ByteBuffer(256);
  private readonly segments: Segment[] = [];
  private x = 0;
  private y = 0;

  /** @param width Goes in front of the first operator. Undefined once that is written */
  constructor(
    private width: number | undefined,
    private readonly box: BoundingBox,
  ) {}

  stems(isVertical: boolean, steps: readonly number[]): void {
    const count = steps.length >> 1;
    const edges: number[] = [];
    let at = 0;

    for (const step of steps) {
      at += step;
      edges.push(Math.round(at));
    }

    // Each operator starts from 0 again. One place is for the width
    for (let start = 0; start < count * 2; start += MAX_NUMBERS - 2) {
      const part = edges.slice(start, Math.min(start + MAX_NUMBERS - 2, count * 2));

      this.write(
        part.map((edge, i) => edge - (part[i - 1] ?? 0)),
        isVertical ? Op.VStemHm : Op.HStemHm,
      );
    }

    this.stemCount += count;
  }

  mask(op: number, bits: Uint8Array): void {
    if (this.stemCount) {
      this.flush();
      this.write([], op);
      this.out.append(bits);
    }
  }

  move(x: number, y: number): void {
    const [stepX, stepY] = this.stepsOf(x, y);

    this.flush();

    if (stepY === 0) {
      this.write([stepX], Op.HMoveTo);
    } else if (stepX === 0) {
      this.write([stepY], Op.VMoveTo);
    } else {
      this.write([stepX, stepY], Op.RMoveTo);
    }
  }

  line(x: number, y: number): void {
    this.segments.push(this.stepsOf(x, y));
  }

  curve(...steps: [number, number, number, number, number, number]): void {
    this.segments.push(this.stepsOf(...steps));
  }

  finish(): Uint8Array {
    this.flush();
    this.write([], Op.EndChar);

    return this.out.finish().slice();
  }

  /** The steps between the points when these are rounded. */
  private stepsOf(...steps: number[]): number[] {
    return steps.map((step, i) => {
      const axis = i % 2 ? "y" : "x";
      const before = Math.round(this[axis]);

      this[axis] += step;

      if (axis === "y") {
        this.box.add(this.x, this.y);
      }

      return Math.round(this[axis]) - before;
    });
  }

  private flush(): void {
    const { segments } = this;

    for (let i = 0; i < segments.length;) {
      i = segments[i].length === 2 ? this.writeLines(i) : this.writeCurves(i);
    }

    segments.length = 0;
  }

  /** Write as many lines as one operator can have. Gives the number of the next segment. */
  private writeLines(start: number): number {
    const { segments } = this;
    const kindOf = (segment: Segment | undefined) =>
      segment?.length === 2 ? (directionOf(segment[0], segment[1]) ?? 2) : undefined;
    const kind = kindOf(segments[start])!;
    const numbers: number[] = [];
    let i = start;

    if (kind === 2) {
      for (; numbers.length < MAX_NUMBERS && kindOf(segments[i]) === 2; i++) {
        numbers.push(...segments[i]);
      }

      this.write(numbers, Op.RLineTo);
    } else {
      // To the side, and up or down, one after the other
      for (; numbers.length < MAX_NUMBERS && kindOf(segments[i]) === (kind + i - start) % 2; i++) {
        numbers.push(segments[i][(kind + i - start) % 2]);
      }

      this.write(numbers, kind === 0 ? Op.HLineTo : Op.VLineTo);
    }

    return i;
  }

  private writeCurves(start: number): number {
    const { segments } = this;
    /** How it begins and ends: 0 and 1 as for lines. 2 if one of them is another direction */
    const kindOf = (segment: Segment | undefined): readonly [number, number] | undefined => {
      if (segment?.length !== 6) {
        return undefined;
      }

      const begin = directionOf(segment[0], segment[1]);
      const end = directionOf(segment[4], segment[5]);

      return begin === undefined || end === undefined ? [2, 2] : [begin, end];
    };
    const [begin, end] = kindOf(segments[start])!;
    const numbers: number[] = [];
    let i = start;

    for (; numbers.length < MAX_NUMBERS; i++) {
      const kind = kindOf(segments[i]);
      // Curves that begin in one direction and end in the other take turns
      const isTurned = begin !== end && (i - start) % 2 === 1;

      if (kind?.[0] !== (isTurned ? end : begin) || kind[1] !== (isTurned ? begin : end)) {
        break;
      }

      const curve = segments[i];

      numbers.push(
        ...(begin === 2 ? curve : [curve[kind[0]], curve[2], curve[3], curve[4 + kind[1]]]),
      );
    }

    this.write(
      numbers,
      begin === 2
        ? Op.RRCurveTo
        : begin === end
          ? [Op.HHCurveTo, Op.VVCurveTo][begin]
          : [Op.HVCurveTo, Op.VHCurveTo][begin],
    );

    return i;
  }

  private write(numbers: readonly number[], op: number): void {
    for (const number of this.width === undefined ? numbers : [this.width, ...numbers]) {
      this.writeNumber(number);
    }

    this.width = undefined;
    this.out.push(op);
  }

  private writeNumber(value: number): void {
    const { out } = this;
    const size = Math.abs(value);

    if (size <= 107) {
      out.push(value + 139);
    } else if (size <= 1131) {
      out.push((value > 0 ? 247 : 251) + ((size - 108) >> 8));
      out.push((size - 108) & 0xff);
    } else {
      out.push(Op.ShortInt);
      out.append(Uint8Array.from(u16(value)));
    }
  }
}
