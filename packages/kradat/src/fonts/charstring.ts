/**
 * Outlines of glyphs in CFF fonts (Adobe Technical Note 5177, "Type 2 charstrings").
 */

import { ByteBuffer } from "../syntax/bytes";
import { PdfError } from "../syntax/errors";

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
  Return: 11,
  Escape: 12,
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

export interface Subroutines {
  global: readonly Uint8Array[];
  local: readonly Uint8Array[];
}

export interface FlatCharstring {
  /** The outline without calls of subroutines */
  data: Uint8Array;
  /** The difference to the nominal width, or undefined if the glyph has the default width */
  width?: number;
}

/** The limit of the format is 10. Damaged fonts can call themselves */
const MAX_DEPTH = 32;
/** The limit of the format is 65,535 */
const MAX_LENGTH = 1024 * 1024;

/** Numbers of subroutines are stored less this, so that more of them fit into one byte */
export const bias = (count: number): number => (count < 1240 ? 107 : count < 33900 ? 1131 : 32768);

/**
 * Put the subroutines of an outline in place of their calls.
 *
 * A font with few of its glyphs then needs no subroutines at all. Leaving out only those
 * that nothing calls gives fonts of the same size and takes more work.
 */
export function flattenCharstring(charstring: Uint8Array, subrs: Subroutines): FlatCharstring {
  const out = new ByteBuffer(charstring.length * 2, MAX_LENGTH);
  const stack: number[] = [];
  /** Where the number on top of the stack starts in `out` */
  let numberAt = -1;
  let stems = 0;
  let width: number | undefined;
  let widthKnown = false;
  let left = MAX_LENGTH;

  /** The first operator that takes everything from the stack can have the width before it */
  const clear = (hasWidth: boolean) => {
    if (!widthKnown) {
      width = hasWidth ? stack[0] : undefined;
      widthKnown = true;
    }

    stack.length = 0;
  };

  /** Gives true when the glyph is complete. */
  const run = (code: Uint8Array, depth: number): boolean => {
    let at = 0;

    // Subroutines that write nothing can still call each other for years
    left -= code.length + 1;

    if (left < 0) {
      throw new PdfError("invalid-file", "The font file is damaged: an outline is too long");
    }

    while (at < code.length) {
      const start = at;
      const op = code[at++];

      if (op >= 32 || op === Op.ShortInt) {
        const next = code[at] ?? 0;

        if (op === Op.ShortInt) {
          stack.push(((next << 24) | ((code[at + 1] ?? 0) << 16)) >> 16);
          at += 2;
        } else if (op < 247) {
          stack.push(op - 139);
        } else if (op < 251) {
          stack.push((op - 247) * 256 + next + 108);
          at++;
        } else if (op < 255) {
          stack.push(-(op - 251) * 256 - next - 108);
          at++;
        } else {
          // 16 bits before and after the point
          const bits = (next << 24) | (code[at + 1] << 16) | (code[at + 2] << 8) | code[at + 3];

          stack.push(bits / 0x10000);
          at += 4;
        }

        numberAt = out.length;
        out.append(code.subarray(start, at));
        continue;
      }

      if (op === Op.Return) {
        return false;
      }

      if (op === Op.CallSubr || op === Op.CallGlobalSubr) {
        const list = op === Op.CallSubr ? subrs.local : subrs.global;
        const subr = list[(stack.pop() ?? 0) + bias(list.length)];

        if (numberAt < 0) {
          throw new PdfError("unsupported", "The font calculates which subroutine to call");
        }

        out.length = numberAt;
        numberAt = -1;

        if (subr && depth < MAX_DEPTH && run(subr, depth + 1)) {
          return true;
        }

        continue;
      }

      numberAt = -1;

      switch (op) {
        case Op.HStem:
        case Op.VStem:
        case Op.HStemHm:
        case Op.VStemHm:
          stems += stack.length >> 1;
          clear(stack.length % 2 === 1);
          break;
        case Op.HintMask:
        case Op.CntrMask:
          // Vertical stems right before a mask have no operator of their own
          stems += stack.length >> 1;
          clear(stack.length % 2 === 1);
          at += (stems + 7) >> 3;
          break;
        case Op.RMoveTo:
          clear(stack.length > 2);
          break;
        case Op.HMoveTo:
        case Op.VMoveTo:
          clear(stack.length > 1);
          break;
        case Op.EndChar:
          // With four numbers it puts an accent on a letter
          clear(stack.length === 1 || stack.length === 5);
          break;
        case Op.Escape:
          calculate(stack, code[at++] ?? 0);
          break;
        default:
          clear(false);
      }

      out.append(code.subarray(start, at));

      if (op === Op.EndChar) {
        return true;
      }
    }

    return false;
  };

  if (!run(charstring, 0)) {
    out.push(Op.EndChar);
  }

  return { data: out.finish().slice(), width };
}

/** The operators of two bytes: arithmetic, and curves which take everything from the stack */
function calculate(stack: number[], op: number): void {
  const pop = () => stack.pop() ?? 0;

  switch (op) {
    case 9:
      stack.push(Math.abs(pop()));
      break;
    case 10:
      stack.push(pop() + pop());
      break;
    case 11:
      stack.push(-pop() + pop());
      break;
    case 12: {
      const divisor = pop();

      stack.push(pop() / (divisor || 1));
      break;
    }
    case 14:
      stack.push(-pop());
      break;
    case 18:
      pop();
      break;
    case 24:
      stack.push(pop() * pop());
      break;
    case 27:
      stack.push(stack.at(-1) ?? 0);
      break;
    case 28:
      stack.push(pop(), pop());
      break;
    case 34:
    case 35:
    case 36:
    case 37:
      stack.length = 0;
      break;
  }
}
